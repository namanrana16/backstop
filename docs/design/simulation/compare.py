import sys,time,scen
from engine import Sim
BASE=('probelease','resume','sendingonly','stampprobe','probeonly')
NEW=BASE+('evidence',)
OK=(200,0.05)
def shop(fx,code,gap,hours=12):
    def beh(t,tag,s): return (code,0.1) if tag=='bad' else OK
    s=Sim(beh,fx); s.tag={}
    s.at(5,s.receive,'bad')
    n=int(hours*3600/gap)
    for i in range(n): s.at(gap*(i+1),s.receive,'good')
    s.run(hours*3600)
    fl=[(round(x[0]),x[2]) for x in s.cards if x[1]=='needs_you']
    lat=s.one("select max(extract(epoch from delivered_at-created_at)) m from deliveries where state='delivered'")['m']
    return dict(flagged=fl[:3],n=len(fl),states=s.by_tag(),holds=len(s.holds),max_good_delay=round(float(lat or 0)),viol=s.v())
def run(name,fn):
    t=time.time(); r=fn(); print(name,r,f'[{time.time()-t:.0f}s]',flush=True)

ONE=NEW+('one',)
def mixed(fx,hours=4):
    def beh(t,tag,s): return (422,0.1) if tag=='bad' else OK
    s=Sim(beh,fx); s.tag={}
    for i in range(int(hours*60)): s.at(60*(i+1),s.receive,'bad' if i%3==0 else 'good')
    s.run(hours*3600)
    lat=s.one("select max(extract(epoch from delivered_at-created_at)) m from deliveries where state='delivered'")['m']
    return dict(states=s.by_tag(),holds=len(s.holds),max_good_delay=round(float(lat)),viol=s.v())
if sys.argv[1]=='1':
    for code in (500,422): run(f'ONE shop bad={code} every 5min 8h',lambda: shop(ONE,code,300,8))
    run('ONE quiet shop bad=500 good hourly 12h',lambda: shop(ONE,500,3600,12))
    run('ONE pushes refused, 1 in 3 events, 4h',lambda: mixed(ONE))
    run('ONE a2',lambda: scen.a_flap(ONE)); run('ONE a',lambda: scen.a(ONE)); run('ONE a n=5',lambda: scen.a(ONE,1,5)); run('ONE d',lambda: scen.d(ONE)); run('ONE g',lambda: scen.g_probe(ONE)); run('ONE f_open',lambda: scen.f_open(ONE)); run('ONE i_two',lambda: scen.i_two(ONE)); run('ONE i_stall',lambda: scen.i_stall(ONE))
else:
    run('ONE loop 600x5',lambda: scen.e(ONE,600,5)); run('ONE loop 600x40',lambda: scen.e(ONE,600,40)); run('ONE loop 120x40 3h',lambda: scen.e(ONE,120,40,3)); run('ONE steady 500 1h',lambda: scen.c(ONE,500,'steady',1)); run('ONE b 24h outage',lambda: scen.b(ONE))
