const fs=require('node:fs');
const read=file=>fs.readFileSync(__dirname+'/'+file,'utf8');
const html=read('template.html').replace('/*CORE*/',()=>read('core.js')).replace('/*DOT*/',()=>JSON.stringify(require('./lab.cjs').dot())).replace('/*REPORT*/',()=>JSON.stringify(require('./records.cjs').load())).replace('/*REPLAY*/',()=>require('./records.cjs').replay.toString()).replace('/*VIEW*/',()=>read('view.js'));
fs.writeFileSync(__dirname+'/RKV-Ontology.html',html);
