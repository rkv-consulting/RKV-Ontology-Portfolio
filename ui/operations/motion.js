// Standalone grayscale isometric process studies. All motion is optional.
window.processArt=(type,active)=>{
 const black='#111',dark='#262626',ash='#494949',mid='#898989',silver='#c8c8c8',snow='#fafafa';
 let s='<g stroke-linecap="round" stroke-linejoin="round">';
 const rnd=x=>Math.round(x*100)/100;
 const pos=([x,y,z=0])=>[rnd(x-y),rnd((x+y)*.48-z)];
 const pp=pts=>pts.map(p=>pos(p).join(',')).join(' ');
 const anim=(attr,values,dur=5,transform=false)=>active?'<animate'+(transform?'Transform type="translate"':'')+' attributeName="'+attr+'" dur="'+dur+'s" values="'+values+'" repeatCount="indefinite"/>':'';
 function slide(x,y,z,dur=5){
  const d=pos([x,y,z]).join(' ');
  s+='<g>'+anim('transform','0 0;0 0;'+d+';'+d+';0 0',dur,true);
 }
 const end=()=>s+='</g>';
 const poly=(pts,c)=>s+='<polygon points="'+pp(pts)+'" fill="'+c+'" stroke="'+black+'" stroke-width=".6"/>';
 function trace(pts,c,w,dash=0){
  s+='<polyline points="'+pp(pts)+'" fill="none" stroke="'+c+'" stroke-width="'+w+'"'+(dash?' stroke-dasharray="'+dash+' '+dash+'"':'')+'>'+(dash?anim('stroke-dashoffset','0;'+(-dash*6),3):'')+'</polyline>';
 }
 const line=(p,q,c=snow,w=.55,d=0)=>trace([p,q],c,w,d);
 const dot=(p,r,c=silver)=>{const [x,y]=pos(p);s+='<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+c+'" stroke="'+black+'" stroke-width=".6"/>'};
 const plate=(x,y,z,w,d,c)=>poly([[x,y,z],[x+w,y,z],[x+w,y+d,z],[x,y+d,z]],c);
 const wall=(x,y,z,w,h,c,right=false)=>{
  const a=right?x:x+w,b=right?y+w:y;
  poly([[x,y,z],[a,b,z],[a,b,z+h],[x,y,z+h]],c)
 };
 function box(x,y,z,w,d,h,c=silver,l=mid,r=ash){
  wall(x,y+d,z,w,h,l);wall(x+w,y,z,d,h,r,true);plate(x,y,z+h,w,d,c);
  line([x,y+d,z+h],[x+w,y+d,z+h],snow);
 }
 function pulse(p){
  const [x,y]=pos(p);
  s+='<g transform="translate('+x+' '+y+')"><circle r="7.5" stroke="#fff" stroke-width="1.2" fill="none">'+anim('r','5;12;12',2)+anim('opacity','1;0;0',2)+'</circle><circle r="5.6" fill="#fff" stroke="#111"/><path d="M0 -3V.4 M0 2.7v.1" stroke="#111" stroke-width="1.65"/></g>';
 }
 function vent(x,y,z){
  box(x,y,z,7,6,3,snow);
  for(let i=1;i<6;i++)line([x+1,y+i,z+3],[x+6,y+i,z+3],ash,.7);
 }
 function crate(x,y,z){
  box(x,y,z,7,7,6,snow,silver,mid);
  line([x+3,y,z+6],[x+3,y+7,z+6],ash,1);
  line([x+3,y+7,z+6],[x+3,y+7,z],dark,1);
 }
 function van(x,y,big){
  const h=big?12:8;
  box(x,y,5,12,9,h,snow,silver,mid);
  wall(x+1,y+9,7,10,2,dark);
  box(x+12,y,5,7,9,7,silver,mid,ash);
  wall(x+13,y+9,8,4,3,dark);
  wall(x+19,y+1,8,7,3,black,true);
  line([x+19,y+1,6.5],[x+19,y+3,6.5],snow,1.2);
  line([x+19,y+6,6.5],[x+19,y+8,6.5],snow,1.2);
  for(const a of [3,15]){
   dot([x+a,y+9,5.2],2.5,black);dot([x+a,y+9,5.2],1.1,silver);
  }
 }
 function building(h,y){
  box(-30,-24,3,59,y+24,h,silver,mid,ash);
  for(let a=-28;a<=27;a+=4)line([a,-24,h+3],[a,y,h+3],mid,.48);
  for(let a=-21;a<y;a+=4)line([29,a,4],[29,a,h+2],mid,.6);
  for(let i=-26;i<27;i+=14){
   wall(i,y,3,10,h-6,black);
   for(let z=6;z<h-3;z+=2)line([i+1,y,z],[i+9,y,z],ash,.72);
   box(i-.5,y,h-3,11,2,1,snow,silver);
  }
  for(let i=-27;i<26;i+=5)wall(i,y,h,4,2,dark);
 }
 function road(){
  trace([[-33,25,3],[33,25,3]],black,10);
  line([-32,30,3],[30,30,3],silver,.8,3);
  line([-32,18,3],[30,18,3],mid,.65);
 }
 box(-35,-33,0,70,66,3,ash,mid,dark);
 for(let a=-30;a<=30;a+=10){
  line([a,-32,3],[a,32,3],'#606060',.45);
  line([-34,a,3],[34,a,3],'#606060',.45);
 }
 if(type==='manufacturing'){
  box(-30,-24,3,11,14,18,silver);
  wall(-28,-10,12,7,6,black);wall(-27,-10,13,5,4,silver);
  for(let j=0;j<3;j++)dot([-28+j*3,-10,9],.8,snow);
  box(-7,-21,3,16,15,6,silver);
  box(-4,-18,9,10,10,9,snow);
  box(-5,-19,18,12,12,3,silver);
  for(const x of [-31,-13,7,25])box(x,4,3,5,16,8,silver);
  box(-32,3,11,64,18,4,dark,mid);
  for(let i=-30;i<32;i+=3)line([i,4,15],[i,20,15],mid,1);
  line([-31,21,13],[31,21,13],snow,.9,2.5);
  for(let i=0;i<4;i++){
   const x=-30+14*i;
   s+='<g>'+anim('transform','0 0;0 0;0 0;14 6.72;14 6.72',5,true)+(i===3?anim('opacity','1;1;1;0;0',5):'');
   crate(x,9,15);end();
  }
  if(active){
   s+='<g>'+anim('opacity','0;0;0;1;1',5);
   crate(-30,9,15);end();
  }
  // Solve a two-link arm over one cycle, with the wrist held vertical.
  const shoulder=pos([1,-13,21]),lift=[0,0,7,13,13,5,0],drift=[0,0,0,16,16,8,0];
  const wrists=Array.from({length:active?31:1},(_,t)=>{
   const i=Math.min(5,Math.floor(t/5)),k=(t-i*5)/5,m=k*k*(3-2*k);
   return [rnd(-11+drift[i]*(1-m)+drift[i+1]*m),rnd(-20-lift[i]*(1-m)-lift[i+1]*m)]
  });
  const elbows=wrists.map(([x,y])=>{
   const dx=x-shoulder[0],dy=y-shoulder[1],k=Math.sqrt(24**2/(dx*dx+dy*dy)-.25);
   return [rnd((x+shoulder[0])/2-dy*k),rnd((y+shoulder[1])/2+dx*k)]
  });
  const routes=wrists.map((p,i)=>[shoulder,elbows[i],p].join(' '));
  for(const [w,c] of [[8,black],[6,silver],[2,mid]]){
   s+='<polyline fill="none" stroke="'+c+'" stroke-width="'+w+'" points="'+routes[0]+'">'+anim('points',routes.join(';'))+'</polyline>';
  }
  for(const track of [wrists.map(()=>shoulder),elbows,wrists]){
   s+='<g transform="translate('+track[0]+')">'+anim('transform',track.map(p=>p.join(' ')).join(';'),5,true);
   dot([0,0],4.3,snow);dot([0,0],2.55,dark);dot([0,0],1,mid);
   if(track===wrists)s+='<path d="M0 3V5 M-4 10V5H4V10" stroke="#fff" fill="none" stroke-width="1.6"/>';
   end();
  }
 }else if(type==='property'){
  box(-28,-21,3,54,23,42,silver,mid,ash);
  for(let i=0;i<3;i++){
   const z=i*13+3;
   for(let j=0;j<3;j++){
    const x=-27+j*17;
    wall(x,2,z+1,15,11,dark);
    box(x+1,2,z+1,11,4,3,silver,mid);
    wall(x+3,2,z+6,7,4,silver);
    line([x+6,2,z+6],[x+6,2,z+10],black);
   }
   for(let y=-18;y<0;y+=5)wall(26,y,z+4,3,5,black,true);
   box(-28,2,z,54,7,1,snow);
  }
  topRoof();
  function topRoof(){
   plate(-26,-19,45,50,19,mid);vent(-20,-15,45);vent(-10,-15,45);
   box(6,-15,45,12,9,4,snow);
  }
  const pipe=[[-20,10,5],[-10,10,5],[-10,10,35],[9,10,35]];
  trace(pipe,black,3.6);trace(pipe,snow,2.2);trace(pipe,ash,.8,2.3);
  for(const z of [10,20,30])dot([-10,10,z],1.6,silver);
  pulse([-10,10,21]);road();
  slide(31,0,0,7);van(-29,19,false);end();
 }else if(type==='service'){
  building(17,0);
  box(-24,-21,20,20,15,13,snow,silver,mid);
  for(let j=0;j<4;j++)wall(-23+j*5,-6,24,4,5,black);
  for(let j=0;j<3;j++)wall(-4,-20+j*5,24,3,5,black,true);
  vent(9,-13,20);
  line([-12,-12,33],[-12,-12,49],snow,.9);
  for(let z=41;z<48;z+=3)line([-15,-12,z],[-9,-12,z],silver,1);
  dot([-12,-12,49],1.7,snow);
  for(let x=-28;x<18;x+=23)van(x,4,false);
  road();slide(40,0,0,6);van(-30,19,true);end();
 }else if(type==='commerce'){
  building(24,3);
  for(let x=-23;x<25;x+=17){
   box(x,-21,27,5,20,1,snow);
   for(let j=-20;j<0;j+=5)plate(x+1,j,28,3,4,ash);
  }
  for(const x of [-29,-21,15,23]){
   crate(x,7,3);crate(x,7,9);
  }
  for(let x=-32;x<30;x+=12)line([x,17,3],[x,30,3],silver,.75);
  slide(32,0,0,7);
  const x=-28,y=18;
  box(x,y,5,14,10,6,snow,mid);
  for(const i of [2,10]){
   box(x+i,y,11,1,1,9);box(x+i,y+9,11,1,1,9);
  }
  wall(x+3,y+7,12,7,7,dark);
  box(x+1,y,20,12,10,1.3,snow);
  for(const i of [3,11]){dot([x+i,y+10,5.5],2.7,black);dot([x+i,y+10,5.5],1.25,silver)}
  for(const i of [1,8])box(x+14,y+i,3,1,1,19,silver);
  slide(0,0,7,7);box(x+15,y,4,9,10,1,silver);crate(x+16,y+1,5);end();end();
 }else return '';
 return s+'</g>';
};
