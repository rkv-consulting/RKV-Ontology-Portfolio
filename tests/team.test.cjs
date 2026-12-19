'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {execFileSync}=require('node:child_process');
const {plan,prepare,submit}=require('../team/board.cjs');
const {command}=require('../team/worker.cjs');
test('real isolated Git worktrees, two parallel cards and one dependent review using fake Hermes',t=>{
  const home=fs.mkdtempSync(join(tmpdir(),'rkv team '));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const root=join(home,'demo');
  fs.mkdirSync(root);
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  git('init','-q');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
    'commit','--allow-empty','-qm','test');
  const tasks=plan(root,git('rev-parse','HEAD'));
  prepare(tasks,root);
  prepare(tasks,root);
  const calls=[];
  const result=submit(tasks,(tool,args,cwd)=>{
    assert.equal(tool,'hermes');
    assert(args.includes('dir:'+cwd));
    assert(args.includes('--idempotency-key'));
    calls.push(args);
    return JSON.stringify({id:'t_'+calls.length});
  });
  assert.deepEqual(result,['t_1','t_2','t_3']);
  assert(calls.slice(0,2).every(args=>!args.includes('--parent')));
  const parents=calls[2].indexOf('--parent');
  assert.deepEqual(calls[2].slice(parents,parents+4),['--parent','t_1','--parent','t_2']);
  fs.writeFileSync(join(tasks[0].cwd,'pending'),'preserve');
  assert.throws(()=>prepare(tasks,root),/changed worktree/);
  assert(!fs.existsSync(join(tasks[1].cwd,'pending')));
});
test('fixed CLI calls reject the wrong worktree and stop on malformed board output',()=>{
  const tasks=plan('/tmp/repo','a'.repeat(40));
  assert.throws(()=>command('review',tasks[0].branch));
  assert.throws(()=>command('build','main'));
  assert(command('review',tasks[2].branch)[1].includes('read-only'));
  assert(command('build',tasks[0].branch)[1].includes('Read,Edit,Write'));
  let count=0;
  assert.throws(()=>submit(tasks,()=>{count++;return '{}';}),/identifier/);
  assert.equal(count,1);
});
