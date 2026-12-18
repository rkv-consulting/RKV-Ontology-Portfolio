const fs=require('node:fs');
function load(){
 const [fields,...lines]=fs.readFileSync(__dirname+'/data/record-sample.csv','utf8').trim().split(/\r?\n/).map(s=>s.split(','));
 const rows=lines.map(values=>Object.fromEntries(fields.map((key,i)=>[key,key==='delay_minutes'?Number(values[i]):values[i]])));
 const ids=new Set(rows.map(r=>[r.flight_date,r.marketing_carrier,r.flight_number,r.origin,r.destination].join('/')));
 if(rows.length!==69||ids.size!==69||rows.reduce((x,r)=>x+r.delay_minutes,0)!==13996)throw Error('Flight facts do not reconcile');
 return rows;
}
function replay(rows,limit){
 if(!Number.isInteger(limit)||limit<0||limit>1440) throw Error('Choose 0–1440 minutes');
 const exceeded=rows.filter(r=>r.delay_minutes>limit),at=rows.filter(r=>r.delay_minutes===limit).length;
 return {limit,above:exceeded.length,at,below:rows.length-exceeded.length-at,exceeded}
}
if(require.main===module)console.log(JSON.stringify(replay(load(),Number(process.argv[2]??240)),null,2));
module.exports={load,replay};
