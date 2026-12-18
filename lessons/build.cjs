const fs=require('node:fs');
const {checkIds}=require('../integrations/csv/check.cjs');
const manifest=require('../examples/incident/manifest.json');
const page=fs.readFileSync(__dirname+'/lesson.in','utf8')
  .replace('/*LOGIC*/',()=>checkIds.toString())
  .replace('/*IDS*/',()=>JSON.stringify(manifest.commitments));
fs.writeFileSync(__dirname+'/RKV-Lesson-01.html',page);
