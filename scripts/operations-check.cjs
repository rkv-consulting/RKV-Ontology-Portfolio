'use strict';
// Optional integration check. Provide Playwright Core and a local Chrome installation.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {server}=require('../rehearsal/preview.cjs');

async function check(){
 const s=server();
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 let browser;
 try{
  browser=await chromium.launch({channel:'chrome'});
  const p=await browser.newPage({viewport:{width:1360,height:900}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  const ask=async text=>{
   await p.fill('#prompt',text);
   await p.press('#prompt','Enter');
   return p.locator('#conversation p').last().textContent();
  };
  await p.goto('http://127.0.0.1:'+s.address().port+'/?case=59');
  await p.waitForSelector('#workspace');
  await p.fill('#search','absent');
  assert.equal(await p.locator('#rows button').count(),0);
  assert.match(await ask('Explain selected record'),/Select a matching record/);
  await p.fill('#search','');
  await p.click('#next');
  const first=await p.locator('#rows button').first().textContent();
  assert.equal(await p.textContent('#details b'),first);
  assert.ok((await ask('Why?')).startsWith(first+' ·'));
  await p.click('#prev');
  await p.selectOption('#site','S1');
  assert.match(await ask('S3R2'),/outside/);
  assert.match(await ask('S1R0'),/^S1R0 ·/);
  assert.match(await ask('release S1R0'),/Read only/);
  assert.match(await ask('Why was S1R0 held before transfer?'),/^S1R0 ·/);
  await p.fill('#search','S1R0');
  assert.equal(await p.locator('#rows button').count(),1);
  await p.fill('#search','');
  const button=p.locator('#rows button').nth(3);
  const selected=await button.textContent();
  await button.focus();await button.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.textContent),selected);
  await p.fill('#search','S1R');
  assert.equal(await p.textContent('#details b'),selected);
  await p.click('#expand');
  assert.equal(await p.locator('dialog:modal').count(),1);
  await p.keyboard.press('Escape');
  await p.waitForSelector('dialog',{state:'hidden'});
  assert.equal(await p.evaluate(()=>document.activeElement.id),'expand');
  await p.click('#library');
  await p.waitForSelector('#pick option:checked',{state:'attached'});
  assert.equal(await p.inputValue('#pick'),'commerce/100000/crash-after-send/101');
  await p.click('nav a');
  await p.waitForSelector('#workspace');
  assert.equal(await p.inputValue('#choose'),'commerce/100000/crash-after-send/101');
  await p.route('**/run/*',route=>route.fulfill({status:500,body:'{}'}));
  await p.click('#refresh');
  await p.waitForSelector('#workspace',{state:'hidden'});
  assert.match(await ask('Why?'),/No verified/);
  assert.deepEqual(errors,[]);
  console.log('Dashboard interaction checks passed');
 }finally{await browser?.close();s.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
