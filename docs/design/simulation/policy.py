"""Two more policies on the same simulator: ASTRA (its PLAN.md as written) and FINAL (that, with corrections)."""
import os, sys, time, random
os.environ.setdefault("SIM_DSN", os.environ.get("SIMDSN",""))
import engine, scen
from engine import Sim
engine.DSN = os.environ["SIM_DSN"]; scen.DSN = engine.DSN
BASE=('probelease','resume','sendingonly','stampprobe','probeonly')
OK=(200,0.05)
APPREF=(401,403,404,405,410)
class P(Sim):
    mode='final'
    def cls(self,status):
        if status=='timeout' or status>=500 or status in(408,425): return 'trouble'
        if 200<=status<300: return 'accepted'
        if status==429: return 'slow_down'
        if self.mode=='astra': return 'refusing' if status in(401,403) else 'rejected'
        return 'refusing' if status in APPREF or 300<=status<400 else 'rejected'
    def probe_wait(self,held_for):
        if self.mode=='astra':
            return None
        return 10 if held_for<60 else 30 if held_for<300 else 60
    def finish(self,g,status,dur,ra):
        c=self.cls(status)
        if c in('accepted','slow_down'):
            r=super().finish(g,status,dur,ra)
            return r
        app=g['app']; st=None if status=='timeout' else status
        with self.c.transaction():
            a=self.one("select * from apps where id=%s for update",(app,))
            self.q("update attempts set finished_at=sim_now(),status=%s,result=%s where id=%s",(st,'refused' if c!='trouble' else c,g['aid']))
            d=self.one("select * from deliveries where id=%s",(g['did'],))
            if d['lease_token']!=g['tok'] or d['state']!='sending': return
            if c=='rejected':
                self.q("update deliveries set state='needs_you',last_failed_at=sim_now(),last_status=%s where id=%s",(st,g['did']))
                self.cards.append((self.t,'needs_you',self.tag.get(g['did'])))
                if self.mode!='astra':
                    self.q("update apps set failures_in_a_row=0 where id=%s",(app,))
                    if a['held']: self.end_hold(app)
            else:
                tries=d['tries']+1
                W=[5,15,30,60,300]
                w=W[min(tries-1,4)]
                if self.mode!='astra' and w==300 and (self.ts(self.t)-d['created_at']).total_seconds()<1800: w=60   # every minute for the first half hour
                self.q("update deliveries set state='waiting',tries=%s,next_try_at=sim_now()+make_interval(secs=>%s),last_failed_at=sim_now(),last_status=%s,next_kind='retry' where id=%s",(tries,w*random.uniform(.8,1.2),st,g['did']))
                a=self.one("update apps set failures_in_a_row=failures_in_a_row+1 where id=%s returning *",(app,))
                if not a['held']:
                    hold = a['failures_in_a_row']>=3 or (self.mode=='astra' and c=='refusing')
                    if hold and self.mode!='astra':
                        n=self.one("select count(*) n from deliveries where app_id=%s and state in('waiting','sending') and last_failed_at>coalesce(%s,'-infinity'::timestamptz)",(app,a['last_accepted_at']))['n']
                        hold = n>=2
                    if hold:
                        self.start_hold(app,'refused' if c=='refusing' else 'trouble',st)
                        if self.mode!='astra': self.q("update apps set next_probe_at=sim_now()+interval '10 seconds' where id=%s",(app,))
                elif g['kind']=='probe':
                    hf=(self.ts(self.t)-a['held_since']).total_seconds()
                    if self.mode=='astra': wait=30 if a['probe_count']==1 else (300 if hf>=1800 else 60)
                    else: wait=self.probe_wait(hf)
                    self.q("update apps set next_probe_at=sim_now()+make_interval(secs=>%s) where id=%s",(wait,app))
            a=self.one("select * from apps where id=%s",(app,))
            if a['held'] and not self.one("select 1 from deliveries where app_id=%s and state in('waiting','sending') limit 1",(app,)): self.end_hold(app)
            inc=self.open_inc()
            if inc and not self.one("select held from apps where id=%s",(app,))['held'] and not self.one("select 1 from deliveries where incident_id=%s and state in('waiting','sending') limit 1",(inc['id'],)):
                self.q("update incidents set ended_at=sim_now() where id=%s",(inc['id'],))
    def end_hold(self,app):
        super().end_hold(app); self.q("update apps set reopened_at=null where id=%s",(app,))   # fixed 10 a second
class Astra(P): mode='astra'
class Final(P): mode='final'
def go(cls,beh,recv,until):
    s=cls(beh,BASE); s.tag={}
    for t,tag in recv: s.at(t,s.receive,tag)
    s.run(until); return s
def rep(s,back=None):
    r=s.q("select id,state,extract(epoch from delivered_at-created_at) d,delivered_at from deliveries")
    good=[x for x in r if s.tag.get(x['id'])!='bad']; dl=[float(x['d']) for x in good if x['d'] is not None]
    o=dict(good_delivered=f"{len(dl)}/{len(good)}",good_needs_you=sum(x['state']=='needs_you' for x in good),max_good_delay=round(max(dl)) if dl else None,holds=len(s.holds),requests=len(s.sent),viol=s.v())
    bad=[x['state'] for x in r if s.tag.get(x['id'])=='bad']
    if bad: o['bad']=bad[0] if len(bad)==1 else {b:bad.count(b) for b in set(bad)}; o['bad_requests']=sum(e['tag']=='bad' for e in s.sent)
    if back is not None:
        after=[s.rel(x['delivered_at'])-back for x in good if x['delivered_at'] and s.rel(x['delivered_at'])>=back]
        o['last_after_return']=round(max(after),1) if after else None; 
    return o
def outage(a,b,code): return lambda t,tag,s:(code,0.05) if a<=t<b else OK
def spread(n,a,b): return [(a+(b-a)*i/max(n-1,1),'good') for i in range(n)]
def loop(up,down):
    st={'u':5}
    def f(t,tag,s):
        if t<st['u']: return (503,0.05)
        st['u']=t+down; return (200,0.02)
    return f
def crash(c):
    s=c(outage(0,100,503),BASE); s.tag={}
    for t,g in spread(10,1,2): s.at(t,s.receive,g)
    s.kill_next=lambda g:g['kind']=='probe'
    s.run(400); return s
def bad(code): return lambda t,tag,s:(code,0.1) if tag=='bad' else OK
S={
 'worker dies during a probe, 100 s outage':lambda c:rep(crash(c),100),
 '429 for 60 s, 50 queued':lambda c:rep(go(c,lambda t,tag,s:(429,0.05,60) if t<30 else OK,spread(50,1,1.5),200)),
 'demo: 20 s outage, 8 events':lambda c:rep(go(c,outage(1,21,503),spread(8,2,18),200),21),
 '20 min 503, 40 events':lambda c:rep(go(c,outage(10,1210,503),spread(40,11,1200),2400),1210),
 '20 min 503, 1 event':lambda c:rep(go(c,outage(10,1210,503),[(20,'good')],2400),1210),
 '20 min 404 (host has no app running), 40 events':lambda c:rep(go(c,outage(10,1210,404),spread(40,11,1200),2400),1210),
 '1 h 401 then fixed, 40 events':lambda c:rep(go(c,outage(0,3600,401),spread(40,1,3000),5400),3600),
 '24 h 503, 40 events':lambda c:rep(go(c,outage(10,86410,503),spread(40,11,86000),87400),86410),
 'one event always 500, good every 5 min, 4 h':lambda c:rep(go(c,bad(500),[(5,'bad')]+[(300*(i+1),'good') for i in range(47)],14400)),
 'one event always 500, good hourly, 8 h':lambda c:rep(go(c,bad(500),[(5,'bad')]+[(3600*i+1800,'good') for i in range(8)],28800)),
 'one event always 404, good every 5 min, 4 h':lambda c:rep(go(c,bad(404),[(5,'bad')]+[(300*(i+1),'good') for i in range(47)],14400)),
 '1 in 3 events rejected 422, 2 h':lambda c:rep(go(c,bad(422),[(60*(i+1),'bad' if i%3==0 else 'good') for i in range(119)],7200)),
 'crash loop 10 min, 40 events, 6 h':lambda c:rep(go(c,loop(1,600),spread(40,1,3),21600)),
 'crash loop 2 min, 40 events, 3 h':lambda c:rep(go(c,loop(1,120),spread(40,1,3),10800)),
}
if __name__=='__main__':
    keys=[x for x in S if len(sys.argv)<4 or sys.argv[3] in x]; k=int(sys.argv[1]); m=int(sys.argv[2])
    for i,n in enumerate(keys):
        if i%m!=k: continue
        for c in (Astra,Final):
            t=time.time(); print(f'{n} | {c.__name__} | {S[n](c)} [{time.time()-t:.0f}s]',flush=True)
