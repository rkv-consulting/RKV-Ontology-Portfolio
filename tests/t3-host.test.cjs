'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync,rmSync,symlinkSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {environment,doctor,commands,privateDirectory,configure} = require('../team/t3-host.cjs');
const {readFileSync,writeFileSync,statSync} = require('node:fs');

test('T3 probes do not pass tokens or launch a model or scheduler',()=>{
  const env = environment('/T3 home',{
    HOME:'/home/example',PATH:'/bin',GH_TOKEN:'example',OPENAI_API_KEY:'example',
    T3CODE_LAN:'true',T3CODE_HOST:'0.0.0.0',NODE_OPTIONS:'unwanted'
  });
  assert.deepEqual(env,{HOME:'/home/example',PATH:'/bin',T3CODE_LAN:'false',
    T3CODE_HOST:'127.0.0.1',T3CODE_HOME:'/T3 home'});
  const probes = [];
  const result = doctor('/RKV project',env,(cmd,args,opts)=>{
    assert.equal(opts.env,env);
    assert.equal(opts.cwd,'/RKV project');
    probes.push([cmd,...args]);
    return {status:cmd==='hermes'?1:0,stdout:cmd==='git'?'a'.repeat(40):'t3 v0.1.16\n'};
  });
  assert.deepEqual(probes,[['git','rev-parse','--verify','HEAD'],['t3','--version'],
    ['npx','--version'],['claude','--version'],['codex','--version'],['hermes','acp','--check']]);
  assert.equal(result.hermesACP,false);
  assert.equal(result.installedT3,'0.1.16');
  const plan = commands(result,'/RKV project','/T3 home');
  assert.equal(plan.cmd,'t3');
  assert.deepEqual(plan.serve,['serve','--host','127.0.0.1','--port','3773','--base-dir','/T3 home']);
  assert.deepEqual(plan.register,['project','add','/RKV project','--base-dir','/T3 home']);
  assert.deepEqual(plan.verify,['thread','list','--project','/RKV project','--json','--base-dir','/T3 home']);
});

test('a new T3 home asks for approval and has no extra scheduler or unconfigured ACP worker',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'rkv-t3-settings-'));
  t.after(()=>rmSync(tmp,{force:true,recursive:true}));
  for (const ready of [true,false]) {
    const state=join(tmp,String(ready));
    configure(state,ready);
    const file=join(state,'userdata','settings.json');
    const settings=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(settings.defaultRuntimeMode,'approval-required');
    assert.equal(settings.workflowsEnabled,false);
    assert.equal(statSync(file).mode&0o077,0);
    if(ready) assert.deepEqual(settings.providerInstances.rkvHermes.config,
      {source:'local',commandPath:'hermes',commandArgs:['acp']});
    else assert(!settings.providerInstances.rkvHermes);
    assert.match(configure(state,ready),/Reusing/);
    const stale=JSON.stringify({...settings,defaultRuntimeMode:'full-access'});
    writeFileSync(file,stale);
    assert.throws(()=>configure(state,ready),/untouched/);
    assert.equal(readFileSync(file,'utf8'),stale);
  }
});

test('T3 selects the pinned package and refuses a missing checkout or bootstrapper',()=>{
  const result = {commit:'a'.repeat(40),npx:true,installedT3:null};
  const plan = commands(result,'/tmp/repo','/tmp/state');
  assert.equal(plan.cmd,'npx');
  assert.deepEqual(plan.serve.slice(0,3),['--yes','t3@0.1.16','serve']);
  assert.deepEqual(plan.register.slice(0,3),['--yes','t3@0.1.16','project']);
  assert.throws(()=>commands({...result,commit:null}),/Git commit/);
  assert.throws(()=>commands({...result,npx:false}),/Install/);
});

test('T3 state creation is repeatable and does not follow a substituted symlink',
  {skip:process.platform==='win32'}, t=>{
    const tmp = mkdtempSync(join(tmpdir(),'rkv-t3-'));
    t.after(()=>rmSync(tmp,{force:true,recursive:true}));
    const state = join(tmp,'state');
    privateDirectory(state);
    privateDirectory(state);
    const alias = join(tmp,'alias');
    symlinkSync(state,alias);
    assert.throws(()=>privateDirectory(alias),/owner-only/);
  });
