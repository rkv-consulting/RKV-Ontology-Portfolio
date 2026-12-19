'use strict';
// Launch one foreground T3 server for RKV. No model calls or background jobs.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');

const version = '0.1.16';
const host = '127.0.0.1', port = 3773;
const root = fs.realpathSync(path.join(__dirname, '..'));
const state = path.join(os.homedir(), '.rkv-t3');
const probeOptions = {timeout: 15000, encoding: 'utf8', maxBuffer: 65536,
  stdio: ['ignore','pipe','pipe']};

function environment(home, source = process.env) {
  const env = {T3CODE_HOME:home, T3CODE_HOST:host, T3CODE_LAN:'false'};
  // Do not forward API tokens, GitHub credentials or other shell overrides.
  for(const key of ['HOME','PATH','USER','LOGNAME','SHELL','LANG','LC_ALL','TMPDIR','TERM']) {
    if(source[key]) env[key] = source[key];
  }
  return env;
}

function doctor(repo, env, run = spawnSync) {
  const check = (cmd,args) => run(cmd,args,{...probeOptions,cwd:repo,env});
  const head = check('git',['rev-parse','--verify','HEAD']);
  const sha = head.status === 0 ? head.stdout.trim() : '';
  const cli = check('t3',['--version']);
  return {
    commit: /^[a-f0-9]{40}$/.test(sha) ? sha : null,
    installedT3: cli.status === 0 ? cli.stdout.match(/\bv?(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/)?.[1] ?? null : null,
    npx: check('npx',['--version']).status === 0,
    claude: check('claude',['--version']).status === 0,
    codex: check('codex',['--version']).status === 0,
    hermesACP: check('hermes',['acp','--check']).status === 0,
  };
}

function commands(check, repo, home) {
  if(!check.commit) throw Error('No Git commit. Use a clean RKV clone and check out the reviewed branch.');
  const local = check.installedT3 === version;
  if(!local && !check.npx) throw Error('Install Node 24 with npx or T3 '+version+'.');
  const prefix = local ? [] : ['--yes','t3@'+version];
  return {
    cmd: local ? 't3' : 'npx',
    serve: [...prefix,'serve','--host',host,'--port',String(port),'--base-dir',home],
    register: [...prefix,'project','add',repo,'--base-dir',home],
    verify: [...prefix,'thread','list','--project',repo,'--json','--base-dir',home],
  };
}

async function freePort() {
  await new Promise((resolve,reject)=>{
    const test = net.createServer();
    test.once('error',()=>reject(Error('Loopback port 3773 unavailable. Check the existing service before retrying.')));
    test.listen(port,host,()=>test.close(resolve));
  });
}

function privateDirectory(dir) {
  try { fs.mkdirSync(dir,{mode:0o700}); }
  catch(error) { if(error.code !== 'EEXIST') throw error; }
  const info = fs.lstatSync(dir);
  if(!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw Error('Expected an owner-only T3 directory at '+dir+'. Existing settings were left unchanged.');
}

// T3 v0.1.16 can otherwise default to full access. Only initialize this
// launcher's private profile. Never rewrite existing settings or secrets.
function configure(home, hermesACP) {
  privateDirectory(home);
  const data=path.join(home,'userdata');
  privateDirectory(data);
  const file=path.join(data,'settings.json');
  const providerInstances={
    codex:{driver:'codex',enabled:true},
    claudeAgent:{driver:'claudeAgent',enabled:true},
  };
  if(hermesACP) providerInstances.rkvHermes={driver:'acpRegistry',enabled:true,
    displayName:'RKV Hermes', config:{source:'local',commandPath:'hermes',commandArgs:['acp']}};
  const initial={defaultRuntimeMode:'approval-required',workflowsEnabled:false,providerInstances};
  try {
    fs.writeFileSync(file,JSON.stringify(initial,null,2)+'\n',{mode:0o600,flag:'wx'});
    return 'Created supervised settings. Verify each provider before starting a task.';
  } catch(e) {
    if(e.code!=='EEXIST') throw e;
  }
  const info=fs.lstatSync(file);
  if(!info.isFile() || info.uid!==process.getuid() || (info.mode&0o077))
    throw Error('Check ownership and privacy of the existing settings file.');
  const existing=JSON.parse(fs.readFileSync(file,'utf8'));
  if(existing?.defaultRuntimeMode!=='approval-required' || existing?.workflowsEnabled===true)
    throw Error('Existing RKV profile must use Supervised with Workflows disabled. Settings left untouched.');
  return 'Reusing existing supervised settings. Check provider configuration in T3.';
}

async function serve(plan, env) {
  await freePort();
  privateDirectory(state);
  const options = {cwd:state,env};
  const proc = spawn(plan.cmd,plan.serve,{...options,stdio:'inherit',detached:true});
  let stopped = false;
  const stop = () => {
    if(!proc.pid || stopped) return;
    try { process.kill(-proc.pid,'SIGTERM'); }
    catch(error) { if(error.code!=='ESRCH') throw error; }
  };
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  const done = new Promise((resolve,reject)=>{
    proc.once('error',error=>{stopped=true;reject(error);});
    proc.once('exit',(code,signal)=>{stopped=true;resolve(code ?? (signal==='SIGTERM' ? 0 : 1));});
  });
  const register = async () => {
    for(let i=0;i<120 && !stopped;i++) {
      await delay(500);
      try {
        const response = await fetch('http://'+host+':'+port+'/', {
          redirect:'manual', signal:AbortSignal.timeout(1200)
        });
        await response.body?.cancel();
        if(response.status >= 500) continue;
      } catch { continue; }
      if(stopped) return;
      const exec = args=>spawnSync(plan.cmd,args,{...probeOptions,...options,timeout:30000});
      const result = exec(plan.register);
      const verified = exec(plan.verify);
      console.log('Open http://127.0.0.1:3773 on this host. Stop with Ctrl+C.');
      if(verified.status!==0 || !/^\s*\[/.test(verified.stdout)) {
        console.error('Could not verify the RKV project. Inspect Projects before running jobs.');
        stop();
        throw Error('T3 project readiness check failed');
      }
      console.log(result.status===0 ? 'Project registration verified: '+root :
        'Existing RKV project verified: '+root);
      console.log('Follow team/T3-HOST.md to sign in and verify each provider.');
      return;
    }
    if(!stopped) throw Error('Readiness unconfirmed. Inspect the server before retrying.');
  };
  try {
    const [code] = await Promise.all([done,register()]);
    return code;
  } finally {
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
    stop();
  }
}

async function main(args) {
  if(args.length !== 1 || !['doctor','start'].includes(args[0]))
    throw Error('Use node team/t3-host.cjs doctor or node team/t3-host.cjs start');
  if(!['darwin','linux'].includes(process.platform) || Number(process.versions.node.split('.')[0])<24)
    throw Error('Use Node 24 or newer on Mac or Linux.');
  if(args[0]==='start') privateDirectory(state);
  const env = environment(state);
  const result = doctor(root,env);
  console.log('Availability checks only. Authentication and live delegation remain unverified.');
  console.log(result);
  if(args[0]==='doctor') return 0;
  const plan = commands(result,root,state);
  console.log(configure(state,result.hermesACP));
  console.log('Starting T3 '+version+' via '+plan.cmd+' on loopback. No jobs will be submitted.');
  return serve(plan,env);
}
if(require.main===module) main(process.argv.slice(2)).then(code=>{process.exitCode=code;})
  .catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports = {environment,doctor,commands,privateDirectory,configure};
