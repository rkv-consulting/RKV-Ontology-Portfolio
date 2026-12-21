'use strict';
// Read-only practice kit. It deliberately has no score, approval, or release action.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
function participantText(protocol) {
  const start=protocol.indexOf('## Participant handout');
  const stop=protocol.indexOf('**End of participant handout**');
  assert(start>=0 && stop>start,'Missing handout boundaries');
  const body=protocol.slice(protocol.indexOf('\n',start),stop).trim();
  assert(body.includes('15-minute shift') && !body.includes('## '),'Unexpected participant content');
  return '# Operator practice · unscored\n\n'+body+'\n';
}
function kit(dest) {
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const head=git('rev-parse','HEAD');
  assert.match(head,/^[a-f0-9]{40}$/);
  git('diff','--quiet','HEAD','--');
  const handout=participantText(fs.readFileSync(path.join(root,'OPERATOR-SESSION.md'),'utf8'));
  const page=execFileSync(process.execPath,['lab/operator-pages.cjs'],{cwd:root,encoding:'utf8'});
  assert.equal((page.match(/<summary>/g)||[]).length,6);
  fs.mkdirSync(dest,{mode:0o700});
  const write=(file,body)=>fs.writeFileSync(path.join(dest,file),body,{flag:'wx',mode:0o600});
  write('Participant.md',handout);
  write('Shift.html',page);
  write('Start.md',`# Practice on ${head}

Use fictional data only. This static sample does not dispatch anything or update itself. Use aliases and keep notes private.

1. Read Participant.md and open Shift.html. Start a 15-minute timer. Use Tab to focus a record and Enter to open it.
2. Decide what needs attention first. Identify the evidence, responsible person, deadline including time zone and what would prove completion. If information is missing, record the gap.
3. At minute seven, hand off unresolved work with its original deadline. Ask the receiving supervisor to explain the oldest open item before you give hints. Mark missing roles as unobserved.
4. Inspect the page evidence download. Compare its records to the screen and record discrepancies. Do not assume a recommendation means a completed action.
5. At minute fifteen, stop and save practice notes separately from the blank original. Discard the session copy and the downloaded practice snapshot.

This familiarization exercise cannot be scored. Fresh blinded inputs, frozen labels and targets, independent observers and a separate baseline are required for the formal trial.
`);
  write('Notes.csv','Practice only,Operator alias,Observer alias,Record ID,UTC first seen,UTC decision,Evidence,Decision,Next owner,Due time and zone,Missing information,Outcome proof,Incoming owner,Accessibility method,Prompts or blockers\r\n');
}
if(require.main===module){
  if(process.argv.length!==3)throw Error('Provide a new output directory');
  kit(path.resolve(process.argv[2]));
}
module.exports={participantText,kit};
