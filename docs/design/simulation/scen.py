import sys, json, random
from engine import *

OK=(200,0.2)
def down(a,b,code=503,dur=0.05,after=OK):
    return lambda t,tag,s: (code,dur) if a<=t<b else after
def arrivals(s,n,start,span,tag='good'):
    for i in range(n): s.at(start+span*i/n, s.receive, tag)
def first_ok_after(s,t):
    x=[e['t']+e['dur'] for e in s.sent if e['t']>=t and e['status']!='timeout' and 200<=e['status']<300]
    return round(min(x)-t,1) if x else None
def alldone(s):
    r=s.one("select count(*) n, max(delivered_at) m from deliveries where state<>'delivered'")
    return r['n']
def last_del(s): return s.rel(s.one("select max(delivered_at) m from deliveries")['m'])
def summ(s,back=None):
    o=dict(states=s.states(),incidents=s.incidents(),viol=s.v(),sends=len(s.sent))
    if back is not None:
        o['first_ok_after_return']=first_ok_after(s,back)
        o['last_delivery_after_return']=None if last_del(s) is None else round(last_del(s)-back,1)
    return o

def a(fx,seed=1,n=40,pre=0):
    s=Sim(down(10,1210),fx,seed=seed); s.tag={}
    arrivals(s,n,11,1199); s.run(2400); return summ(s,1210)
def a_flap(fx,seed=1,down_s=1200):
    # app dies with requests in flight: some accepted slowly after others fail
    def beh(t,tag,s):
        if t<10: return OK
        if t<11: return (503,0.05) if tag=='x' else (200,2.0)
        if t<11+down_s: return (503,0.05)
        return OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    s.at(10,s.receive,'x'); s.at(10,s.receive,'slowok'); s.run(10+down_s+1200)
    o=summ(s,11+down_s); o['x_state']=[k for k in s.by_tag() if k[0]=='x']; o['x_sends']=len([e for e in s.sent if e['tag']=='x']); return o
def b(fx,seed=1,n=40,span=86400):
    s=Sim(down(10,86410),fx,seed=seed); s.tag={}
    arrivals(s,n,11,span); s.run(86410+900); return summ(s,86410)

def c(fx,code,traffic,hours=12,seed=1):
    def beh(t,tag,s): return (code,0.1) if tag=='bad' else OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    s.at(5,s.receive,'bad')
    H=hours*3600
    if traffic=='steady': arrivals(s,H//10,7,H)
    if traffic=='hourly':
        for i in range(hours): s.at(3600*i+1800,s.receive,'good')
    s.run(H)
    o=summ(s)
    bad=[e for e in s.sent if e['tag']=='bad']
    o['bad_sends']=len(bad); o['holds']=len(s.holds); o['held_total_s']=round(sum((h[1] or H)-h[0] for h in s.holds))
    nd=[x for x in s.cards if x[1]=='needs_you']; o['needs_you_at']=nd[0][0] if nd else None
    o['incidents']=len(o['incidents']); o['states']={f'{k[0]}:{k[1]}':v for k,v in s.by_tag().items()}
    o['good_max_latency']=None
    r=s.one("select max(extract(epoch from delivered_at-created_at)) m from deliveries d where tries=0 or true and state='delivered'")
    o['max_latency_delivered']=float(r['m']) if r['m'] is not None else None
    return o

def d(fx,seed=1):
    s=Sim(down(0,3600,401),fx,seed=seed); s.tag={}
    arrivals(s,40,1,3000); s.run(5400); o=summ(s,3600)
    o['first_card']=next((x for x in s.cards if x[1]=='refused'),None); return o

def e(fx,down_s,n,hours=6,seed=1,span=None):
    st={'until':0}
    def beh(t,tag,s):
        if t<st['until']: return (503,0.05)
        st['until']=t+down_s; return (200,0.02)
    # first request fails so the loop starts in a failing phase
    st['until']=5
    s=Sim(beh,fx,seed=seed); s.tag={}
    arrivals(s,n,1,span or 2)
    s.run(hours*3600); o=summ(s)
    o['needs_you']=len([x for x in s.cards if x[1]=='needs_you']); o['first_needs_you']=next((x[0] for x in s.cards if x[1]=='needs_you'),None)
    o['incidents']=len(o['incidents']); o['holds']=len(s.holds); return o

def f_open(fx,n=50,ra=60,seed=1):
    st={'until':None}
    def beh(t,tag,s):
        if st['until'] is None and t>=0: st['until']=ra
        if t<st['until']: return (429,0.05,st['until']-t if False else ra)
        return OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    for i in range(n): s.receive()
    s.run(400); o=summ(s)
    o['requests_inside_first_retry_after']=len([x for x in s.sent if x['t']<ra]); o['status429']=len([x for x in s.sent if x['status']==429]); return o
def f_hold(fx,seed=1):
    def beh(t,tag,s):
        if t<10: return (503,0.05)
        if t<40: return (429,0.05,300)
        return OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    for i in range(10): s.receive()
    s.at(100,s.receive); s.run(700); o=summ(s)
    x=[e for e in s.sent if e['status']==429]
    o['429_at']=[e['t'] for e in x]; o['requests_during_retry_after']=len([e for e in s.sent if x and x[0]['t']<e['t']<x[0]['t']+300]); o['all_done_at']=last_del(s); return o

def g_open(fx,seed=1):
    s=Sim(lambda t,tag,s:(200,4.0),fx,seed=seed); s.tag={}
    s.kill_next=lambda g: True
    s.at(1,s.receive); s.run(200); o=summ(s); o['sends_t']=[(e['t'],e['kind']) for e in s.sent]; return o
def g_probe(fx,seed=1,tryn=False):
    s=Sim(down(0,100,dur=4.0),fx,seed=seed); s.tag={}
    for i in range(10): s.receive()
    s.kill_next=lambda g: g['kind']=='probe'
    s.at(500,s.receive); s.run(3600); o=summ(s,100); o['held_at_end']=s.one("select held,next_probe_at from apps")
    o['held_at_end']={k:str(v) for k,v in o['held_at_end'].items()}; o['last_send']=s.sent[-1]['t']
    s.try_now(); s.run(3700); o['after_try_now']=s.states(); return o

def h_hold(fx,seed=1):
    # one needs_you item, then a hold; press send-again (all) twice, and while a probe is in flight
    def beh(t,tag,s):
        if tag=='bad' and t<200: return (422,0.1)
        if 300<=t<900: return (503,8.0)
        return OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    s.at(1,s.receive,'bad')
    for i in range(20): s.at(2+i*3,s.receive,'good')
    for i in range(5): s.at(300+i,s.receive,'good')
    s.run(299); pre=s.states()
    out={'before':pre}
    s.run(332)  # first probe in flight
    probes=lambda: s.one("select count(*) n from attempts where kind='probe' and finished_at is null")['n']
    out['held']=s.one("select held from apps")['held']; out['probe_in_flight_before_press']=probes()
    out['press1']=s.send_again_all(); out['press2']=s.send_again_all()
    s.run(334); out['probes_in_flight_after_press']=probes()
    s.run(2000); out.update(summ(s,900)); return out
def h_twice(fx,seed=1):
    s=Sim(lambda t,tag,s:(200,5.0),fx,seed=seed); s.tag={}
    s.at(1,s.receive); s.run(20)
    did=s.sent[0]['did']
    lta=lambda: s.one("select last_tried_at x from deliveries where id=%s",(did,))['x']
    v=lta(); r1=s.send_again_one(did,v); r2=s.send_again_one(did,v)
    s.run(40); out={'two quick presses':(r1,r2),'sends':len(s.sent)}
    # press again while it is sending, with the current lastTriedAt (page refreshed mid-send)
    s.send_again_one(did,lta()); s.run(42); v=lta(); out['state_mid_send']=s.one("select state from deliveries")['state']
    out['press_mid_send']=s.send_again_one(did,v); s.run(80); out['sends_total']=len(s.sent); out['send_times']=[e['t'] for e in s.sent]; out['viol']=s.v(); return out
def h_old(fx,seed=1):
    # needs_you delivery from an ended incident, resent into a later outage
    def beh(t,tag,s):
        if t<100: return (503,0.05) 
        if tag=='bad' and t<1000: return (422,0.1)
        if 2000<=t<3000: return (503,0.05)
        return OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    s.at(1,s.receive,'bad')
    for i in range(5): s.at(2+i,s.receive,'good')
    s.run(1900); first=s.states()
    s.at(1999,lambda: None)
    s.run(2000); n=s.send_again_all()
    s.run(2000.0); s.run(5000); o=summ(s); o['before']=first; o['resent']=n; return o

def i_two(fx,seed=1):
    s=Sim(down(0,60),fx,workers=2,seed=seed); s.tag={}
    for k in range(200): s.receive()
    s.run(400)
    end=s.holds[-1][1]
    per={}
    for e in s.sent:
        if e['t']>=end: per[int(e['t']-end)]=per.get(int(e['t']-end),0)+1
    o=summ(s,60); o['starts_per_second_after_reopen']=[per.get(i,0) for i in range(10)]
    ok={}
    for e in s.sent:
        if e['status']==200: ok[e['did']]=ok.get(e['did'],0)+1
    o['deliveries_accepted_twice']=sum(1 for v in ok.values() if v>1); return o

def i_stall(fx,seed=1):
    # worker stalls past its lease: the other worker reclaims; old accepts late, new one fails
    n={'n':0}
    def beh(t,tag,s):
        n['n']+=1
        return (200,1.0) if n['n']==1 else (503,30.0 if False else 9.0)
    s=Sim(beh,fx,workers=2,seed=seed); s.tag={}
    s.stall_next=lambda g: True     # first completion arrives at +45 s
    s.at(1,s.receive)
    # reclaimed about t=32; second send takes 9 s; make the late acceptance land in between
    s.stall_next=None
    def beh2(t,tag,s):
        n['n']+=1
        if n['n']==1: return (200,1.0)
        return (503,9.0)
    s.beh=beh2
    s.stall_next=lambda g: True
    import engine
    orig=s.dispatch
    def disp(w,g):
        if n['n']==0:
            st,du=s.beh(s.t,None,s); s.sent.append(dict(t=s.t,did=g['did'],tag=None,kind=g['kind'],status=st,held=False,dur=du))
            s.at(36,s.complete,w,g,200,1.0,None,0)
        else: orig(w,g)
    s.dispatch=disp; s.stall_next=None
    s.run(35.5); mid=s.states(); s.run(37); late=s.states(); s.run(45); after=s.states()
    return dict(before_late=mid,after_late_accept=late,after_newer_failure=after,sends=[e['t'] for e in s.sent],viol=s.v())

def j(fx,variant,seed=1):
    # 6 events; outage; app fails again exactly on the last delivery of the backlog
    st={'ok':0,'failed':0}
    N=6
    def beh(t,tag,s):
        if t<100: return (503,0.05)
        if st['ok']==N-1 and st['failed']<variant:
            st['failed']+=1; return (503,0.05)
        st['ok']+=1; return OK
    s=Sim(beh,fx,seed=seed); s.tag={}
    for i in range(N): s.receive()
    s.run(2000); o=summ(s,100); o['holds']=len(s.holds); o['failed_on_last']=st['failed']; o['ended_at']=[x[0] for x in s.ended]; return o
def j_last_needs(fx,seed=1):
    # app accepts one, then dies for good with one event left: does a hold/incident end claim recovery?
    s=Sim(lambda t,tag,s:(422,0.1) if tag=='bad' else OK,fx,seed=seed); s.tag={}
    s.at(1,s.receive,'bad'); s.run(20); s.receive('good'); s.run(600)
    o=summ(s); o['holds']=s.holds and [(h[0],h[1]) for h in s.holds]; return o

def k(fx):
    out={}
    for case in ['arrives while hold start is uncommitted','arrives while hold end is uncommitted']:
        s=Sim(down(0,100),fx); s.tag={}
        other=psycopg.connect(DSN,autocommit=True,row_factory=dict_row); other.execute("set search_path=s")
        for i in range(3): s.receive()
        s.clock()
        main=s.c
        def recv():
            s.c=other
            try: return s.receive()
            finally: s.c=main
        if 'start' in case:
            tx=main.transaction(); tx.__enter__()
            s.start_hold(s.app,'trouble',503)
            did=recv(); tx.__exit__(None,None,None)
        else:
            s.start_hold(s.app,'trouble',503)
            tx=main.transaction(); tx.__enter__()
            s.end_hold(s.app)
            did=recv(); tx.__exit__(None,None,None)
        r=s.one("select incident_id, state, next_try_at<=sim_now() due from deliveries where id=%s",(did,))
        o={'stamped_right_after':r['incident_id'] is not None,'due':r['due']}
        if 'start' in case:
            s.end_hold(s.app); o['stamped_after_end_hold']=s.one("select incident_id from deliveries where id=%s",(did,))['incident_id'] is not None
        out[case]=o; other.close()
    return out

def l(fx,extra_outage=False,seed=1):
    beh=(lambda t,tag,s:(503,0.05) if t<100 else (200,8.0)) if extra_outage else (lambda t,tag,s:(200,8.0))
    s=Sim(beh,fx,seed=seed); s.tag={}
    for i in range(100): s.receive()
    s.run(600); o=summ(s,100 if extra_outage else 0); o['cards']=len(s.cards); return o

def f_always(fx):
    s=Sim(lambda t,tag,s:(429,0.05),fx); s.tag={}
    for i in range(5): s.receive()
    s.run(7200); o=summ(s); o['cards']=len(s.cards); return o

def k_probe(fx):
    s=Sim(down(0,10),fx); s.tag={}
    other=psycopg.connect(DSN,autocommit=True,row_factory=dict_row); other.execute("set search_path=s")
    for i in range(3): s.receive()
    s.clock(); main=s.c
    tx=main.transaction(); tx.__enter__()
    s.start_hold(s.app,'trouble',503)
    s.c=other; did=s.receive(); s.c=main
    tx.__exit__(None,None,None)
    s.run(100)
    first=next(e for e in s.sent if e['kind']=='probe')
    r=s.one("select incident_id,state from deliveries where id=%s",(did,))
    other.close()
    return dict(slipped_was_the_probe=first['did']==did,state=r['state'],in_incident=r['incident_id'] is not None,incidents=s.incidents())

def t_claim(fx):
    # two real connections claiming 50 rows concurrently, in threads
    import threading
    out=[]
    for rnd in range(20):
        s=Sim(lambda *a:OK,fx); s.tag={}
        for i in range(50): s.receive()
        got=[[],[]]; maxlive=[0]
        def work(k):
            s2=Sim.__new__(Sim); s2.__dict__.update(s.__dict__)
            s2.c=psycopg.connect(DSN,autocommit=True,row_factory=dict_row); s2.c.execute("set search_path=s")
            for _ in range(20):
                g=s2.claim(s.app,10); got[k]+=[x['did'] for x in g]
                maxlive[0]=max(maxlive[0],s2.one("select count(*) n from deliveries where state='sending'")['n'])
                for x in g: s2.finish(x,200,0.1,None)
            s2.c.close()
        th=[threading.Thread(target=work,args=(k,)) for k in (0,1)]
        [t.start() for t in th]; [t.join() for t in th]
        out.append((len(got[0])+len(got[1]),len(set(got[0])&set(got[1])),maxlive[0]))
    return dict(rounds=len(out),claimed=sorted({o[0] for o in out}),dupes=sum(o[1] for o in out),max_in_flight=max(o[2] for o in out))

if __name__=='__main__':
    fx=tuple(x for x in sys.argv[2].split(',') if x) if len(sys.argv)>2 else ()
    for expr in sys.argv[1].split(';'):
        fn=expr.replace('FX',repr(fx))
        print(expr, json.dumps(eval(fn),default=str),flush=True)
