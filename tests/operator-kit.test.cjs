'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {participantText}=require('../team/operator-kit.cjs');

test('participant handout excludes observer procedures and proposed scoring targets',()=>{
  const protocol=fs.readFileSync(path.join(__dirname,'../OPERATOR-SESSION.md'),'utf8');
  const text=participantText(protocol);
  assert.match(text,/minute seven/i);
  assert.doesNotMatch(text,/observer procedure|90%|20%|Disposition|score sheet/i);
  assert.throws(()=>participantText(protocol.replace('**End of participant handout**','')),/boundaries/);
  assert.throws(()=>participantText(protocol.replace('## Participant handout','')),/boundaries/);
});
