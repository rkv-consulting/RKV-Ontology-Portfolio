"""Independent PostgreSQL pilot recovery checks. Only run against a new, private, socket-only cluster."""
import os,subprocess as sp,sys,pathlib,tempfile,time,shutil,hashlib,json
from pathlib import Path
schema=Path(__file__).resolve().parent/'postgres'/'001_pilot.sql'
assert hashlib.sha1(b'blob '+str(schema.stat().st_size).encode()+b'\0'+schema.read_bytes()).hexdigest()=='e81f885b0363da85bd86004049dc4c2b3c83d895'
assert os.getuid()!=0
os.umask(0o077)
def drill():
 root=Path(tempfile.mkdtemp(prefix='rkvpg-',dir='/tmp')).resolve()
 path=root/'primary'
 sock=root/'socket'
 sock.mkdir(mode=0o700)
 env={'HOME':str(root),'PATH':os.environ['PATH'],'PGHOST':str(sock),'PGUSER':'postgres','PGDATABASE':'postgres','LC_ALL':'C','PGCONNECT_TIMEOUT':'3','PGOPTIONS':'-c statement_timeout=20000'}
 def run(*cmd,stdin=None):
  x=sp.run(cmd,input=stdin,text=True,capture_output=True,cwd=root,env=env,timeout=60)
  if x.returncode:raise RuntimeError((cmd[0],x.stderr[-480:]))
  return x.stdout.strip()
 def query(q,user='postgres',db='postgres'):
  return run('psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1','-U',user,'-d',db,stdin=q)
 def control(*args):
  assert path.parent==root
  run('pg_ctl','-D',str(path),'-w','-t','25',*args)
 def start():
  control('-l',str(root/'server.log'),'-o',"-c listen_addresses='' -k "+str(sock)+" -c unix_socket_permissions=0700 -c fsync=on -c synchronous_commit=on",'start')
  assert Path(query('SHOW data_directory')).resolve()==path
  assert query("SELECT current_setting('listen_addresses')='' AND current_setting('fsync')='on'")=='t'
 def state(db='postgres'):
  return query("SELECT (SELECT count(*) FROM rkv.dispatch_claim),(SELECT count(*) FROM rkv.receipt),(SELECT count(*) FROM rkv.trusted_outcome)",db=db)
 def receive(i):
  return "INSERT INTO rkv.receipt(tenant,action_id,external_id,readback) VALUES('A','a"+i+"','SD-"+i+"','{\"local\":true}');"
 def dump(label):
  run('pg_dump','-Fc','-f',str(root/label),'postgres')
 def restore(label,db):
  run('createdb',db)
  run('pg_restore','-e','-d',db,str(root/label))
 child=None
 try:
  run('initdb','-U','postgres','--no-locale','-E','UTF8','--auth-local=trust','--auth-host=reject','-D',str(path))
  start()
  print('Version',query('SHOW server_version'),flush=True)
  query(schema.read_text())
  for name,group,tenant in [('planner','plan','A'),('reviewer','review','A'),('sender','dispatch','A'),('verifier','verify','A'),('observer','outcome','A'),('other','dispatch','B')]:
   query("CREATE ROLE "+name+" LOGIN IN ROLE rkv_"+group+";INSERT INTO rkv.principal VALUES('"+name+"','"+tenant+"','lab',true)")
  query("""INSERT INTO rkv.snapshot(tenant,version,captured_at,valid_until,source_pin,n_customers,n_resources,n_orders,n_tickets)
   VALUES('A','v1',now()-interval '1 min',now()+interval '2 hours','{"orders":{},"support":{}}',2,0,0,0);
   INSERT INTO rkv.customer VALUES('A','v1','C1',false),('A','v1','C2',false);
   UPDATE rkv.snapshot SET published_at=now();""")
  query("""INSERT INTO rkv.intent(tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff)
   SELECT 'A','a'||i,'v1','C'||i,'run','test','internal_review',repeat('a',64),'{"local":true}',now()+interval '1 hour' FROM generate_series(1,2) i;""",'planner')
  query("INSERT INTO rkv.approval(tenant,action_id,digest,proposer) SELECT tenant,action_id,digest,proposer FROM rkv.intent",'reviewer')
  claim="SELECT rkv.claim_review('a1'),rkv.claim_review('a2');"
  assert query(claim,'other')=='f|f'
  dump('pre')
  assert query(claim,'sender')=='t|t'
  assert query(claim,'sender')=='f|f'
  # Independently retained fictional receiver file, never restored alongside the database.
  with (root/'desk.json').open('x') as file:
   json.dump({'a1':'SD-1','a2':'SD-2'},file);file.flush();os.fsync(file.fileno())
  query(receive('1'),'verifier')
  query("INSERT INTO rkv.outcome(tenant,action_id,source_ref,result,observed_at) VALUES('A','a1','ref1','completed',now())",'observer')
  child=sp.Popen(['psql','-X','-w','-qAt','-U','verifier','-v','ON_ERROR_STOP=1'],env={**env,'PGAPPNAME':'hold_uncommitted'},cwd=root,stdin=sp.PIPE,stdout=sp.DEVNULL,stderr=sp.DEVNULL,text=True)
  child.stdin.write('BEGIN;'+receive('2')+'\n');child.stdin.flush()
  for i in range(80):
   if query("SELECT count(*) FROM pg_stat_activity WHERE application_name='hold_uncommitted' AND state='idle in transaction'")=='1':break
   time.sleep(.05)
  else:raise RuntimeError('transaction not held')
  control('-m','immediate','stop');child.stdin.close();child.wait(timeout=10)
  start()
  assert state()=='2|1|1' and query(claim,'sender')=='f|f'
  print('PASS crash, committed receipt and outcome, rollback of uncommitted receipt, duplicate claim held',flush=True)
  dump('post');restore('post','restored')
  assert state('restored')=='2|1|1' and query(claim,'sender','restored')=='f|f'
  restore('pre','older')
  assert state('older')=='0|0|0'
  desk=json.loads((root/'desk.json').read_text())
  pending=query('SELECT action_id FROM rkv.pending_review ORDER BY 1','sender','older').splitlines()
  assert pending==sorted(desk)
  # The old database is only inspected. Never dispatch on it.
  assert query("SELECT count(*) FROM rkv.pending_review",'other','older')=='0'
  print('PASS logical restore; preclaim copy: 2 pending/2 already received, no resend. External reconciliation required.',flush=True)
  control('-m','fast','stop')
  shutil.copytree(path,root/'physical')
  path=root/'physical';start()
  assert state()=='2|1|1' and query(claim,'sender')=='f|f'
  query(receive('2'),'verifier')
  assert state()=='2|2|1'
  print('PASS cold physical restore, independent readback, no inferred second outcome',flush=True)
 finally:
  if child and child.poll() is None:child.terminate();child.wait(timeout=10)
  if (path/'postmaster.pid').exists():control('-m','fast','stop')
  if not (path/'postmaster.pid').exists():shutil.rmtree(root)
if __name__=='__main__':drill()
