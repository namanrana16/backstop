import heapq, random, uuid, datetime as dt
import psycopg
from psycopg.rows import dict_row

import os
DSN=os.environ.get("SIM_DSN","")
T0=dt.datetime(2026,1,1,tzinfo=dt.timezone.utc)
WAITS=[10,30,120,600,1800]

SCHEMA="""
drop schema if exists s cascade; create schema s; set search_path=s;
create table sim_clock(t timestamptz not null); insert into sim_clock values('2026-01-01Z');
create function sim_now() returns timestamptz language sql stable as 'select t from s.sim_clock';
create table workspaces(id uuid primary key);
create table sources(id uuid primary key, workspace_id uuid references workspaces on delete cascade);
create table apps(id uuid primary key, workspace_id uuid references workspaces on delete cascade, name text,
 held bool not null default false, failures_in_a_row int not null default 0, next_probe_at timestamptz,
 probe_count int not null default 0, last_accepted_at timestamptz, reopened_at timestamptz, resume_after timestamptz,
 held_since timestamptz /* not in doc: needed for rule 2 */);
create table routes(source_id uuid, app_id uuid, primary key(source_id,app_id));
create table events(id uuid primary key, workspace_id uuid, source_id uuid, dedupe_key text, received_at timestamptz,
 repeat_count int not null default 0, unique(source_id,dedupe_key));
create table incidents(id uuid primary key, app_id uuid, started_at timestamptz, last_status int, last_result text,
 needs_you_at timestamptz, ended_at timestamptz, held_s float not null default 0 /* not in doc */);
create unique index one_open on incidents(app_id) where ended_at is null;
create table deliveries(id uuid primary key, event_id uuid, app_id uuid, workspace_id uuid,
 state text not null check(state in('waiting','sending','delivered','needs_you')), tries int not null default 0,
 first_failed_at timestamptz, last_tried_at timestamptz, next_try_at timestamptz, next_kind text default 'first',
 lease_token uuid, lease_until timestamptz, last_result text, last_status int, delivered_at timestamptz,
 incident_id uuid, created_at timestamptz,
 last_failed_at timestamptz, proven int not null default 0, /* used only by the evidence fix */
 unique(event_id,app_id));
create index on deliveries(app_id,next_try_at) where state in('waiting','sending');
create table attempts(id uuid primary key, delivery_id uuid, number int, kind text, lease_token uuid,
 started_at timestamptz, finished_at timestamptz, duration_ms int, status int, result text);
"""

def uid(): return uuid.uuid4()

class Sim:
    def __init__(self, behaviour, fixes=(), workers=1, seed=1, napps=1):
        random.seed(seed)
        self.fix=set(fixes); self.beh=behaviour
        self.c=psycopg.connect(DSN,autocommit=True,row_factory=dict_row)
        self.c.execute(SCHEMA)
        self.ws=uid(); self.src=uid(); self.app=uid()
        self.q("insert into workspaces values(%s)",(self.ws,))
        self.q("insert into sources values(%s,%s)",(self.src,self.ws))
        self.q("insert into apps(id,workspace_id,name) values(%s,%s,'Orders')",(self.app,self.ws))
        self.q("insert into routes values(%s,%s)",(self.src,self.app))
        self.t=0.0; self.heap=[]; self.seq=0
        self.workers=[{'alive':True,'turn':False,'starts':[],'inflight':0,'n':i} for i in range(workers)]
        self.sent=[]; self.viol={}; self.holds=[]; self.ended=[]; self.expected={}; self.cards=[]; self.kill_next=None
        self.stall_next=None
        for w in self.workers: self.at(w['n']*0.5, self.tick, w)

    # ---- plumbing
    def q(self,sql,a=None):
        cur=self.c.execute(sql,a)
        return cur.fetchall() if cur.description else []
    def one(self,sql,a=None):
        r=self.q(sql,a); return r[0] if r else None
    def ts(self,t): return T0+dt.timedelta(seconds=t)
    def rel(self,x): return None if x is None else round((x-T0).total_seconds(),1)
    def clock(self): self.q("update sim_clock set t=%s",(self.ts(self.t),))
    def at(self,t,fn,*a):
        self.seq+=1; heapq.heappush(self.heap,(max(t,self.t),self.seq,fn,a))
    def run(self,until,stop=None):
        while self.heap and self.heap[0][0]<=until:
            t,_,fn,a=heapq.heappop(self.heap); self.t=t; self.clock(); fn(*a); self.clock(); self.check()
            if stop and stop(self): return True
        self.t=max(self.t,until); self.clock(); return False

    # ---- receiving (one statement)
    def receive(self, tag=None, key=None):
        self.clock()
        eid=uid()
        r=self.q("""
        with e as (insert into events(id,workspace_id,source_id,dedupe_key,received_at) values(%s,%s,%s,%s,sim_now())
                   on conflict(source_id,dedupe_key) do update set repeat_count=events.repeat_count+1 returning id,(xmax=0) as new)
        insert into deliveries(id,event_id,app_id,workspace_id,state,next_try_at,created_at,incident_id)
        select gen_random_uuid(),e.id,a.id,%s,'waiting',sim_now(),sim_now(),
               case when a.held then (select id from incidents i where i.app_id=a.id and ended_at is null) end
        from e join routes r on r.source_id=%s join apps a on a.id=r.app_id where e.new
        returning id""",(eid,self.ws,self.src,key or str(eid),self.ws,self.src))
        for x in r:
            self.tag[x['id']]=tag or 'good'
            a=self.one("select held from apps where id=%s",(self.app,))
            if a['held']:
                inc=self.open_inc()
                if inc: self.expected.setdefault(inc['id'],set()).add(x['id'])
        return r[0]['id'] if r else None
    tag={}
    def open_inc(self): return self.one("select * from incidents where app_id=%s and ended_at is null",(self.app,))

    # ---- worker loop
    def tick(self,w):
        self.at(self.t+1,self.tick,w)
        if not w['alive']: return
        apps=self.q("""select a.id from apps a where
          (a.resume_after is null or a.resume_after<=sim_now()) and (
          (not a.held and exists(select 1 from deliveries d where d.app_id=a.id and ((d.state='waiting' and d.next_try_at<=sim_now()) or (d.state='sending' and d.lease_until<sim_now()))))
          or (a.held and a.next_probe_at<=sim_now())
          or exists(select 1 from incidents i where i.app_id=a.id and i.ended_at is null))""")
        if apps and not w['turn']:
            w['turn']=True; self.pump(w)
        self.step4()
    def step4(self):
        a=self.one("select * from apps where id=%s",(self.app,))
        inc=self.open_inc()
        if inc and a['held'] and inc['needs_you_at'] is None:
            total=inc['held_s']+(self.ts(self.t)-a['held_since']).total_seconds()
            if total>=1800:
                self.q("update incidents set needs_you_at=sim_now() where id=%s",(inc['id'],)); self.cards.append((self.t,'held30'))

    def pump(self,w):
        if not w['alive'] or not w['turn']: return
        while True:
            a=self.one("select * from apps where id=%s",(self.app,))
            if a['reopened_at'] is None: rate=10
            else: rate=min(10,2+int((self.ts(self.t)-a['reopened_at']).total_seconds()))
            w['starts']=[s for s in w['starts'] if s>self.t-0.999999]
            allow=rate-len(w['starts'])
            if allow<=0 and not a['held']:
                self.at(w['starts'][0]+1.0,self.pump,w); return
            got=self.claim(a['id'],max(allow,1))
            if not got:
                if w['inflight']==0: w['turn']=False
                return
            for g in got:
                w['starts'].append(self.t); w['inflight']+=1
                self.dispatch(w,g)

    def claim(self,app,allow):
        tok=uid()
        with self.c.transaction():
            a=self.one("select * from apps where id=%s for update",(app,))
            if 'resume' in self.fix and a['resume_after'] is not None and a['resume_after']>self.ts(self.t): return []
            live=self.one("select count(*) n from deliveries where app_id=%s and state='sending' and lease_until>=sim_now()",(app,))['n']
            slots=max(0,5-live)
            if a['held']:
                if not (a['next_probe_at'] is not None and a['next_probe_at']<=self.ts(self.t)) or slots==0: return []
                rows=self.q("""select * from deliveries where app_id=%s and (state='waiting' or (state='sending' and lease_until<sim_now()))
                   order by last_tried_at nulls first, created_at limit 1 for update skip locked""",(app,))
            else:
                rows=self.q("""select * from deliveries where app_id=%s and ((state='waiting' and next_try_at<=sim_now()) or (state='sending' and lease_until<sim_now()))
                   order by created_at limit %s for update skip locked""",(app,min(slots,allow)))
            if not rows: return []
            out=[]
            for d in rows:
                reclaimed = d['state']=='sending'
                if reclaimed:
                    self.q("update attempts set result='unknown',finished_at=sim_now() where delivery_id=%s and finished_at is null",(d['id'],))
                    self.q("update deliveries set tries=tries+1 where id=%s",(d['id'],))
                d=self.one("update deliveries set state='sending',lease_token=%s,lease_until=sim_now()+interval '30 seconds',last_tried_at=sim_now() where id=%s returning *",(tok,d['id']))
                kind='probe' if a['held'] else d['next_kind']
                n=self.one("select count(*)+1 n from attempts where delivery_id=%s",(d['id'],))['n']
                aid=uid()
                self.q("insert into attempts(id,delivery_id,number,kind,lease_token,started_at) values(%s,%s,%s,%s,%s,sim_now())",(aid,d['id'],n,kind,tok))
                out.append(dict(did=d['id'],aid=aid,tok=tok,kind=kind,app=app))
            if a['held']:
                if 'probelease' in self.fix:
                    self.q("update apps set next_probe_at=sim_now()+interval '30 seconds', probe_count=probe_count+1 where id=%s",(app,))
                else:
                    self.q("update apps set next_probe_at=null, probe_count=probe_count+1 where id=%s",(app,))
        return out

    def dispatch(self,w,g):
        tag=self.tag.get(g['did'])
        resp=self.beh(self.t,tag,self)
        status,dur=resp[0],resp[1]; ra=resp[2] if len(resp)>2 else None
        held=self.one("select held from apps where id=%s",(g['app'],))['held']
        self.sent.append(dict(t=self.t,did=g['did'],tag=tag,kind=g['kind'],status=status,held=held,dur=dur))
        g['start']=self.t
        if self.kill_next and self.kill_next(g):
            self.kill_next=None
            self.at(self.t+dur/2,self.die,w); return
        delay=dur
        if self.stall_next and self.stall_next(g):
            self.stall_next=None; delay=45
        self.at(self.t+delay,self.complete,w,g,status,dur,ra,w.get('epoch',0))
    def die(self,w):
        w['alive']=False; w['turn']=False; w['inflight']=0; w['epoch']=w.get('epoch',0)+1
        self.at(self.t+5,self.revive,w)
    def revive(self,w): w['alive']=True; w['starts']=[]
    def complete(self,w,g,status,dur,ra,epoch):
        if epoch!=w.get('epoch',0): return
        w['inflight']-=1
        self.finish(g,status,dur,ra)
        self.pump(w)

    def finish(self,g,status,dur,ra):
        if status=='timeout' or status>=500 or status in (408,425): res='trouble'
        elif 200<=status<300: res='accepted'
        elif status==429: res='slow_down'
        else: res='refused'
        st=None if status=='timeout' else status
        app=g['app']
        with self.c.transaction():
            a=self.one("select * from apps where id=%s for update",(app,))
            self.q("update attempts set finished_at=sim_now(),duration_ms=%s,status=%s,result=%s where id=%s",(int(dur*1000),st,res,g['aid']))
            d=self.one("select * from deliveries where id=%s",(g['did'],))
            mine = d['lease_token']==g['tok']
            if 'sendingonly' in self.fix: mine = mine and d['state']=='sending'
            if not mine:
                if res=='accepted':
                    self.q("update deliveries set state='delivered',delivered_at=coalesce(delivered_at,sim_now()) where id=%s",(g['did'],))
                return
            if res=='accepted':
                if 'stampprobe' in self.fix and a['held']:
                    self.q("update deliveries set incident_id=(select id from incidents where app_id=%s and ended_at is null) where id=%s and incident_id is null",(app,g['did']))
                self.q("update deliveries set state='delivered',delivered_at=coalesce(delivered_at,sim_now()),last_result=%s,last_status=%s where id=%s",(res,st,g['did']))
                self.q("update apps set failures_in_a_row=0,last_accepted_at=sim_now() where id=%s",(app,))
                if a['held']: self.end_hold(app)
            elif res=='slow_down':
                wait=min(3600,30 if ra is None else ra)
                self.q("update apps set resume_after=sim_now()+make_interval(secs=>%s) where id=%s",(wait,app))
                self.q("update deliveries set state='waiting',next_try_at=sim_now()+make_interval(secs=>%s),last_result=%s,last_status=%s,next_kind='retry' where id=%s",(wait,res,st,g['did']))
                if a['held']: self.q("update apps set next_probe_at=resume_after where id=%s",(app,))
            else:
                tries=d['tries']+1
                first=d['first_failed_at'] or self.ts(self.t)
                la=a['last_accepted_at']
                need=3 if res=='refused' else 6
                if 'evidence' in self.fix:
                    proven=d['proven']
                    if d['last_failed_at'] is None or (la is not None and la>d['last_failed_at']): proven+=1
                    needs = proven>=need and la is not None and la>first
                else:
                    proven=d['proven']
                    needs = tries>=need and la is not None and la>first
                wait=WAITS[min((proven if 'one' in self.fix else tries)-1,4)]*random.uniform(0.8,1.2)
                self.q("""update deliveries set state=%s,tries=%s,first_failed_at=%s,next_try_at=sim_now()+make_interval(secs=>%s),
                   last_result=%s,last_status=%s,next_kind='retry',last_failed_at=sim_now(),proven=%s where id=%s""",
                   ('needs_you' if needs else 'waiting',tries,first,wait,res,st,proven,g['did']))
                if needs: self.cards.append((self.t,'needs_you',self.tag.get(g['did'])))
                a=self.one("update apps set failures_in_a_row=failures_in_a_row+1 where id=%s returning *",(app,))
                if not a['held'] and a['failures_in_a_row']>=3: self.start_hold(app,res,st)
                elif a['held']:
                    self.q("update incidents set last_result=%s,last_status=%s where app_id=%s and ended_at is null",(res,st,app))
                    if 'probeonly' not in self.fix or g['kind']=='probe':
                        self.q("update apps set next_probe_at=sim_now()+make_interval(secs=>%s) where id=%s",(30 if a['probe_count']==1 else (15 if a['probe_count']==0 else 60),app))
                    if res=='refused': self.cards.append((self.t,'refused'))
            a=self.one("select * from apps where id=%s",(app,))
            if a['held'] and not self.one("select 1 from deliveries where app_id=%s and state in('waiting','sending') limit 1",(app,)):
                self.end_hold(app)
            a=self.one("select * from apps where id=%s",(app,))
            inc=self.open_inc()
            if not a['held'] and inc and not self.one("select 1 from deliveries where incident_id=%s and state in('waiting','sending') limit 1",(inc['id'],)):
                self.q("update incidents set ended_at=sim_now() where id=%s",(inc['id'],)); self.ended.append((self.t,inc['id']))

    def stamp(self,app,inc):
        extra = " or incident_id in (select id from incidents where ended_at is not null)" if 'stamp' in self.fix else ""
        self.q(f"update deliveries set incident_id=%s where app_id=%s and state in('waiting','sending') and (incident_id is null{extra})",(inc,app))
    def start_hold(self,app,res,st):
        self.q("update apps set held=true,probe_count=0,next_probe_at=sim_now()+interval '15 seconds',held_since=sim_now() where id=%s",(app,))
        inc=self.open_inc()
        if not inc:
            self.q("insert into incidents(id,app_id,started_at,last_result,last_status) values(%s,%s,sim_now(),%s,%s)",(uid(),app,res,st))
            inc=self.open_inc()
        und={r['id'] for r in self.q("select id from deliveries where app_id=%s and state in('waiting','sending')",(app,))}
        self.expected.setdefault(inc['id'],set()).update(und)
        self.stamp(app,inc['id'])
        self.holds.append([self.t,None,inc['id']])
        if res=='refused': self.cards.append((self.t,'refused'))
    def end_hold(self,app):
        a=self.one("select held_since from apps where id=%s",(app,))
        self.q("update apps set held=false,failures_in_a_row=0,reopened_at=sim_now() where id=%s",(app,))
        inc=self.open_inc()
        if inc:
            self.q("update incidents set held_s=held_s+%s where id=%s",((self.ts(self.t)-a['held_since']).total_seconds(),inc['id']))
            self.stamp(app,inc['id'])
        self.q("update deliveries set next_try_at=sim_now(),tries=0 where app_id=%s and state='waiting'",(app,))
        if self.holds and self.holds[-1][1] is None: self.holds[-1][1]=self.t

    # ---- user actions
    def send_again_all(self):
        with self.c.transaction():
            a=self.one("select * from apps where id=%s for update",(self.app,))
            r=self.q("update deliveries set state='waiting',next_try_at=sim_now(),tries=0,proven=0,last_failed_at=null,next_kind='resend' where app_id=%s and state='needs_you' returning id",(self.app,))
            if a['held'] and r: self.q("update apps set next_probe_at=sim_now() where id=%s",(self.app,))
        return len(r)
    def send_again_one(self,did,lta):
        with self.c.transaction():
            a=self.one("select * from apps where id=%s for update",(self.app,))
            extra=" and state<>'sending'" if 'sendingonly' in self.fix else ""
            r=self.q("update deliveries set state='waiting',next_try_at=sim_now(),tries=0,proven=0,last_failed_at=null,next_kind='resend' where id=%s and last_tried_at is not distinct from %s"+extra+" returning id",(did,lta))
            if a['held'] and r: self.q("update apps set next_probe_at=sim_now() where id=%s",(self.app,))
        return len(r)
    def try_now(self): self.q("update apps set next_probe_at=sim_now() where id=%s and held",(self.app,))

    # ---- invariants
    def bad(self,k):
        v=self.viol.setdefault(k,[0,self.t]); v[0]+=1
    def check(self):
        a=self.one("select * from apps where id=%s",(self.app,))
        r=self.one("""select
          (select count(*) from deliveries where state='sending' and lease_until>=sim_now()) live,
          (select count(*) from deliveries where state='sending' and lease_until<sim_now()-interval '5 seconds') stuck,
          (select count(*) from incidents where ended_at is null) openi,
          (select count(*) from incidents i where ended_at is null and not exists(select 1 from deliveries d where d.incident_id=i.id and d.state in('waiting','sending'))) empty,
          (select count(*) from deliveries where delivered_at is not null and state<>'delivered' and next_kind<>'resend') regress,
          (select count(*) from attempts where kind='probe' and finished_at is null and started_at>sim_now()-interval '10 seconds') probes""")
        if a['held'] and a['next_probe_at'] is None and r['live']==0: self.bad('held, next_probe_at null, nothing in flight')
        if r['stuck']: self.bad('delivery stuck in sending')
        if r['openi']>1: self.bad('two unended incidents')
        if r['empty'] and not a['held']: self.bad('unended incident with nothing outstanding')
        if a['held'] and r['openi']==0: self.bad('held without incident')
        if r['regress']: self.bad('delivered delivery set back to not delivered')
        if r['probes']>1: self.bad('more than one probe in flight')
        if r['live']>5: self.bad('more than 5 in flight')

    # ---- reports
    def states(self):
        return {(r['state']):r['n'] for r in self.q("select state,count(*) n from deliveries group by state")}
    def by_tag(self):
        out={}
        for r in self.q("select id,state from deliveries"):
            k=(self.tag.get(r['id']),r['state']); out[k]=out.get(k,0)+1
        return out
    def incidents(self):
        res=[]
        for i in self.q("select * from incidents order by started_at"):
            got={r['id'] for r in self.q("select id from deliveries where incident_id=%s",(i['id'],))}
            exp=self.expected.get(i['id'],set())
            res.append(dict(start=self.rel(i['started_at']),end=self.rel(i['ended_at']),caught=len(got),expected=len(exp),
                  missing=len(exp-got),extra=len(got-exp),needs_you_at=self.rel(i['needs_you_at'])))
        return res
    def v(self): return {k:(c,round(t,1)) for k,(c,t) in self.viol.items()}
