// Isometric business objects. Coordinates share the same ground plane as the site grid.
window.sectorArt=(kind,accent)=>{
 const ink='#121212',night='#262626',shadow='#474747',gray='#818181',light='#c4c4c4',white='#f8f8f8';
 const lamp=/^#([abcdef0-9])\1\1$|^#([abcdef0-9]{2})\2\2$/i.test(accent)?accent:white;
 let out='<g stroke-linejoin="round" stroke-linecap="round">';
 const iso=([x,y,z=0])=>[x-y,Math.round(((x+y)*.48-z)*100)/100];
 const points=a=>a.map(p=>iso(p).join(',')).join(' ');
 const poly=(a,c,b=ink,w=.55)=>out+='<polygon points="'+points(a)+'" fill="'+c+'" stroke="'+b+'" stroke-width="'+w+'"/>';
 const line=(a,b,c=white,w=.5)=>out+='<polyline points="'+points([a,b])+'" fill="none" stroke="'+c+'" stroke-width="'+w+'"/>';
 const dot=(p,r,c=light)=>{const [x,y]=iso(p);out+='<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+c+'" stroke="'+ink+'" stroke-width=".65"/>'};
 const top=(x,y,z,w,d,c)=>poly([[x,y,z],[x+w,y,z],[x+w,y+d,z],[x,y+d,z]],c);
 const face=(x,y,z,w,h,c,right=false)=>{
  const a=right?x:x+w,b=right?y+w:y;
  poly([[x,y,z],[a,b,z],[a,b,z+h],[x,y,z+h]],c);
 };
 function box(x,y,z,w,d,h,c=light,l=gray,r=shadow){
  face(x,y+d,z,w,h,l);face(x+w,y,z,d,h,r,true);top(x,y,z+h,w,d,c);
  line([x,y+d,z+h],[x+w,y+d,z+h],white,.55);
 }
 function windows(x,y,z,n,right=false){
  for(let j=0;j<n;j++){
   const a=x+(right?0:j*5),b=y+(right?j*5:0);
   face(a,b,z,3,3,j%3===0?light:night,right);
   line([a,b,z+3],[a+(right?0:3),b+(right?3:0),z+3],white,.42);
  }
 }
 function vent(x,y,z){
  box(x,y,z,7,6,3,white);
  for(let i=1;i<6;i++)line([x+1,y+i,z+3],[x+6,y+i,z+3],shadow,.6);
 }
 function bay(x,y,w,h){
  face(x,y,0,w,h,night);
  for(let z=2;z<h;z+=1.65)line([x+1,y,z],[x+w-1,y,z],gray,.78);
  box(x-.5,y,h,w+1,1.5,1.2,white,light);
  line([x+1,y+1.5,h+.5],[x+3,y+1.5,h+.5],lamp,1);
 }
 function crate(x,y,z){
  box(x,y,z,6,6,5,white,light,gray);
  line([x+3,y,z+5],[x+3,y+6,z+5],shadow,1);
  line([x+3,y+6,z+5],[x+3,y+6,z],night,1);
 }
 if(kind==='apartments'){
  box(-29,-19,0,54,35,2);
  for(const [x,y,w,h] of [[-26,-17,26,6],[1,-8,21,4]]){
   const z=2+6*h;
   box(x,y,2,w,20,6*h,white,light,gray);
   for(let i=0;i<h;i++){
    const b=3+6*i;
    windows(x+1.5,y+20,b,w===26?5:4);
    windows(x+w,y+1,b,4,true);
    box(x+5,y+20,b-1,11,3,1,light);
    face(x+5,y+23,b,11,1.5,shadow);
    line([x+5,y+23,b+1.5],[x+16,y+23,b+1.5],white,.6);
   }
   box(x-1,y-1,z,w+2,22,1,white);
   top(x+1,y+1,z+1,w-2,18,gray);vent(x+4,y+3,z+1);
  }
  box(-11,4,2,12,12,4,white,night,shadow);
  box(-10,16,0,10,4,1);
 }else if(kind==='townhomes'){
  for(let x=-24;x<=8;x+=16){
   box(x,-13,0,16,26,16,white,light,gray);
   poly([[x,13,16],[x+8,13,24],[x+16,13,16]],light);
   poly([[x-1,-14,16],[x+8,-14,24],[x+8,14,24],[x-1,14,16]],gray);
   poly([[x+8,-14,24],[x+17,-14,16],[x+17,14,16],[x+8,14,24]],shadow);
   for(let j=2;j<9;j+=2)line([x+8+j,-14,24-j*.89],[x+8+j,14,24-j*.89],gray,.45);
   line([x+8,-14,24],[x+8,14,24],white,.8);
   box(x+12,-9,20,3,3,5,white);
   windows(x+2,13,10,3);windows(x+2,13,3,1);
   face(x+9,13,0,4,7,night);face(x+10,13,4,2,2,white);
   box(x+7,13,7,8,4,1,white);box(x+8,13,0,6,5,1);
   if(x===8)for(const z of [3,10])windows(24,-10,z,4,true);
  }
 }else if(kind==='retail'){
  box(-25,-17,0,50,30,20,white,light,gray);
  top(-23,-15,20,46,26,gray);vent(-18,-11,20);vent(-9,-11,20);
  box(5,-6,20,10,6,3,light);
  face(-24,13,1,48,12,night);
  for(let x=-23;x<23;x+=6){
   face(x,13,2,5,9,shadow);
   line([x+1,13,6],[x+4,13,10],light,.5);
  }
  box(-6,13,0,12,1,11,white,night);
  for(const x of [-5,1])face(x,14,1,4,9,gray);
  for(let x=-25;x<25;x+=5){
   const c=(x+25)%10?night:white;
   poly([[x,13,15],[x+5,13,15],[x+5,20,11],[x,20,11]],c);
   face(x,20,9,5,2,c);
  }
  box(-11,13,16,22,2,6,white,night);
  for(let i=0;i<3;i++)line([-8+i*6,15,19],[-4+i*6,15,19],white,1.6);
  windows(25,-14,11,5,true);box(-6,14,0,12,6,1);
 }else if(kind==='distribution'||kind==='depot'){
  const fleet=kind==='depot',w=56,d=fleet?23:35,h=fleet?16:25,y=d-23;
  box(-28,-23,0,w,d,h,white,gray,shadow);
  for(let j=-26;j<28;j+=4)line([j,-23,h],[j,y,h],gray,.42);
  for(let j=-20;j<24;j+=16){
   box(j,-20,h,5,d-6,1.4,gray);
   for(let i=-18;i<y-4;i+=5)top(j+.6,i,h+1.4,3.8,3,night);
  }
  for(let j=-21;j<y;j+=4)line([28,j,1],[28,j,h-1],gray,.65);
  for(let x=-25;x<23;x+=14)bay(x,y,9,h-6);
  windows(-25,y,h-4,10);
  if(fleet){
   for(const [x,a] of [[-24,4],[-10,9],[4,5],[18,8]]){
    box(x,a,2,8,12,7,white,light,gray);
    box(x,a+12,2,8,5,5,white,light,gray);
    face(x+1,a+17,4,6,2,ink);face(x+8,a+13,4,3,2,ink,true);
    line([x+8,a+1,5],[x+8,a+11,5],white,.9);
    for(const b of [3,14])dot([x+8,a+b,1.8],1.6,night);
    for(const b of [1,6])line([x+b,a+17,3],[x+b+1,a+17,3],white,1);
   }
  }else{
   crate(-16,16,0);crate(-9,16,0);crate(-9,16,5);crate(13,17,0);
   for(const x of [-26,-3,22])line([x,y+1,0],[x,24,0],light,.7);
  }
 }else if(kind==='assembly'){
  box(-30,-18,0,60,37,2,shadow);
  for(const x of [-21,1,23])box(x,5,2,3,10,6);
  box(-29,4,8,58,12,3,night);
  for(let x=-28;x<29;x+=2)line([x,5,11],[x,15,11],light,.9);
  for(const x of [-24,-4,18])crate(x,7,11);
  for(const x of [-17,14]){
   box(x-5,-13,2,10,10,5,light);box(x-3,-11,7,6,6,8);
   const joints=[[x,-8,15],[x-8,-9,31],[x+2,7,26],[x+2,7,20]];
   for(let i=1;i<4;i++){
    line(joints[i-1],joints[i],ink,6);
    line(joints[i-1],joints[i],light,4);
   }
   for(const p of joints){dot(p,3.3,white);dot(p,1.6,shadow)}
   for(const d of [-3,3])line([x+2+d,7,20],[x+2+d,7,15],white,1.6);
  }
 }else return '';
 return out+'</g>';
};

function netPath(d,i){
 return `<path d="${d}" fill="none" stroke="#121212" stroke-width="6"/><path d="${d}" stroke="#909090" stroke-width="1.5" fill="none"/>`+
 (motion&&!reduceMotion.matches?`<circle r="3.1" fill="white"><animateMotion dur="${4+i/3}s" begin="-${i}s" repeatCount="indefinite" path="${d}"/></circle>`:'')
}
const platform=`<path d="M-81 3 0 -37 81 3 81 10 0 51 -81 10Z" fill="#101010" stroke="#545454"/><path class="base" d="M-81 3 0 -37 81 3 0 44Z" fill="#222" stroke="#858585"/><path d="M-70 3 0 -31 70 3 0 37Z" fill="none" stroke="#505050" stroke-dasharray="4 3"/>`;
function glyph(p,x,y){
 const shape=p===0?'<path d="M0 -7 7 0 0 7 -7 0Z" fill="currentColor"/>':p===1?'<path d="M0 -7 7 5H-7Z" fill="currentColor"/>':'<circle r="5" stroke="currentColor" fill="none" stroke-width="2"/>';
 return `<g transform="translate(${x} ${y})">${shape}</g>`
}
function network(){
 const narrow=innerWidth<660,compactMap=page==='overview'&&!expanded;
 const frame=narrow?'0 0 460 365':compactMap?'0 0 590 326':'0 0 790 305';
 const xy=narrow?[[85,166],[224,76],[373,150],[321,293],[124,295]]:compactMap?[[102,148],[283,78],[485,123],[411,250],[201,256]]:sites.map(s=>[s.x,s.y]);
 const links=[[0,1],[1,2],[0,4],[1,4],[1,3],[2,3],[3,4]];
 let art='',caption='';
 if(site<0){
  art=links.map(([a,b],i)=>{
   const [x,y]=xy[a],[X,Y]=xy[b],mid=(x+X)/2+(Y-y),up=(y+Y)/2+(X-x)/4;
   return netPath(`M${x},${y} L${mid},${up} ${X},${Y}`,i)
  }).join('');
  art+=sites.map((s,i)=>{
   const [x,y]=xy[i],w=s.name.length*(narrow?10.8:9)+45;
   const priority=Math.min(...records.filter(r=>r.site===i).map(r=>r.p));
   const critical=priority===0;
   return `<g role="button" data-do="site:${i}" tabindex="0" aria-label="Filter by ${s.name}" transform="translate(${x} ${y})">${platform}${window.machineArt(s.kind,'#fff')}<g transform="translate(0 48)" color="${critical?'#111':'#f4f4f4'}"><rect x="${-w/2}" y="-14" width="${w}" height="28" rx="3" fill="${critical?'#eee':'#171717'}" stroke="${critical?'#fff':'#696969'}"/>${glyph(priority,-w/2+15,0)}<text fill="currentColor" font-size="${narrow?18:16}" font-weight="550" text-anchor="middle" x="9" y="5.5">${s.name}</text></g></g>`
  }).join('');
  caption=['Critical','Watch','Stable'].map((v,i)=>`<span><svg aria-hidden="true" width="13" height="13" viewBox="-8 -8 16 16">${glyph(i,0,0)}</svg>${v}</span>`).join('')
 }else{
  const s=sites[site],rs=scoped(),y=narrow?172:160,x=narrow?109:147,right=narrow?262:346;
  const obj={plant:'assembly',office:'apartments',dispatch:'depot',warehouse:'distribution',power:'power'}[s.kind];
  art=rs.map((r,i)=>{
   const pos=y+(i-(rs.length-1)/2)*90;
   return netPath(`M${x} ${y} H${right-65} L${right-24} ${pos} H${right}`,i)+
    `<g tabindex="0" role="button" data-do="record:${r.id}" aria-label="${r.id} · ${r.title}" transform="translate(${right} ${pos})"><rect class="base" x="0" y="-31" width="${narrow?188:213}" height="62" rx="4" fill="#161616" stroke="#696969"/><text x="14" y="-6" font-size="17" font-weight="580" fill="white">${r.id} · ${pri[r.p]}</text><text x="14" y="16" font-size="16" fill="#d0d0d0">${money(r.value)} · ${r.due} min</text></g>`
  }).join('');
  art+=`<g transform="translate(${x} ${y}) scale(${narrow?1.2:1.5})">${platform}${window.sectorArt(obj,'#fff')||window.machineArt(s.kind,'#fff')}</g><text x="${x}" y="${y+103}" fill="white" text-anchor="middle" font-size="19" font-weight="550">${s.name}</text>`;
  caption=btn('All sites','site:-1','overview','textbtn')
 }
 const toggle=reduceMotion.matches?'':sym(motion?'Pause motion':'Play motion','motion',motion?'pause':'play');
 return `<div class="map ${expanded?'expanded':''}"><div class="mapgrid"></div><div class="surface" style="transform:scale(${zoom})"><svg viewBox="${site<0?frame:narrow?'0 0 460 345':'0 0 590 326'}" preserveAspectRatio="xMidYMid meet" aria-label="Interactive site network">${art}</svg></div><div class="legend">${caption}</div><div class="zoom">${toggle}${sym('Zoom out','minus','minus')+sym('Zoom in','plus','plus')+sym('Fit network','fit','expand')}</div></div>`
}
