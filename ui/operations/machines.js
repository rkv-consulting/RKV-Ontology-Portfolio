window.machineArt = (kind,accent) => {
  const ink='#1d1d1d', seam='#4f4f4f', lip='#d7d7d7', top='#a1a1a1', wall='#606060', shade='#3a3a3a', glass='#262626', steel='#efefef';
  const signal=/^#[0-9a-f]{3,8}$/i.test(accent)?accent:'#fdfdfd';
  let s='<g stroke-linejoin="round" stroke-linecap="round">';
  const n=v=>Math.round(v*100)/100;
  const iso=([x,y,z=0])=>[n(x-y),n((x+y)*.48-z+4)];
  const points=ps=>ps.map(p=>iso(p).join(',')).join(' ');
  const poly=(ps,c,b=ink,t=.6)=>{s+='<polygon points="'+points(ps)+'" fill="'+c+'" stroke="'+b+'" stroke-width="'+t+'"/>'};
  const line=(a,b,c=lip,t=.5)=>{s+='<polyline points="'+points([a,b])+'" fill="none" stroke="'+c+'" stroke-width="'+t+'"/>'};
  function slab(x,y,z,w,d,c=top,b=ink,t=.5){poly([[x,y,z],[x+w,y,z],[x+w,y+d,z],[x,y+d,z]],c,b,t)}
  function panel(side,x,y,z,w,h,c,b=ink,t=.38) {
    const X=side?x:x+w,Y=side?y+w:y;
    poly([[x,y,z],[X,Y,z],[X,Y,z+h],[x,y,z+h]],c,b,t);
  }
  function block(x,y,z,w,d,h,a=top,l=wall,r=shade) {
    panel(0,x,y+d,z,w,h,l,ink,.65);panel(1,x+w,y,z,d,h,r,ink,.65);
    slab(x,y,z+h,w,d,a,ink,.65);
    line([x+.35,y+d,z+h],[x+w-.35,y+d,z+h],lip,.54);
    line([x+w,y+d,z+.5],[x+w,y+d,z+h-.35],'#8b8b8b',.55);
  }
  function shadow(x,y,w,d) {
    s+='<g opacity=".43">';slab(x+3,y-2,0,w,d,'#040404','none');s+='</g>';
  }
  function vent(x,y,z,w=6,d=5) {
    block(x,y,z,w,d,2.1,lip,'#767676',seam);
    slab(x+.7,y+.65,z+2.2,w-1.4,d-1.3,shade);
    for(let j=1.4;j<d-.7;j+=1.15)line([x+1,y+j,z+2.2],[x+w-1,y+j,z+2.2],'#b5b5b5',.48);
  }
  function ribbon(side,x,y,z,w,count,ht=2) {
    panel(side,x,y,z,w,ht,glass);
    const pane=w/count;
    for(let i=0;i<count;i++) {
      const X=x+(side?0:pane*i),Y=y+(side?pane*i:0);
      const hue=(i+Math.round(z*2)+side*3)%9;
      panel(side,X,Y,z+.12,pane-.55,ht-.24,hue===1?signal:hue===6?steel:hue%2?'#565656':'#3a3a3a','none');
      line([X,Y,z-.1],[X,Y,z+ht],'#a5a5a5',.32);
    }
  }
  function dock(x,y,w,h) {
    panel(0,x,y,0,w,h,ink);panel(0,x+.7,y,.4,w-1.4,h-1.5,'#7c7c7c');
    for(let k=1.35;k<h-1.05;k+=1.22)line([x+.95,y,k],[x+w-.95,y,k],shade,.36);
    block(x-.5,y,h-.4,w+1,1.4,.62,lip,seam,shade);
    line([x+.7,y+.1,h+.55],[x+2.6,y+.1,h+.55],signal,.85);
  }
  function disc(x,y,z,r,c,b=ink,t=.55) {
    const [cx,cy]=iso([x,y,z]);
    s+='<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+r+'" ry="'+n(.48*r)+'" fill="'+c+'" stroke="'+b+'" stroke-width="'+t+'"/>';
  }
  function barrel(x,y,z,r,h,c,hi=lip) {
    const [cx,cy]=iso([x,y,z+h]),ry=n(.48*r);
    s+='<path d="M'+n(cx-r)+' '+cy+'v'+h+'a'+r+' '+ry+' 0 0 0 '+2*r+' 0v-'+h+'" fill="'+c+'" stroke="'+ink+'" stroke-width=".56"/>';
    for(const k of [-.66,-.32,.46,.75]) {
      const v=n(cy+ry*Math.sqrt(1-k*k));
      s+='<path d="M'+n(cx+r*k)+' '+v+'v'+n(h-.35)+'" stroke="'+(k<0?hi:ink)+'" stroke-width="'+n(r*(k===-.66?.17:.09))+'" opacity=".58"/>';
    }
    disc(x,y,z+h,r,hi);
  }
  function stack(x,y,h) {
    block(x-3.2,y-3.2,0,6.4,6.4,4);
    barrel(x,y,4,3.35,h-4,'#767676');
    for(const dz of [h-10,h-4])barrel(x,y,dz,3.39,2.75,'#979797','#d8d8d8');
    barrel(x,y,h-.8,3.63,1.15,shade);
    disc(x,y,h+.47,2.45,ink,'#c6c6c6',.44);
  }
  function pallet(x,y,z=0) {
    block(x,y,z,5,4.5,.82,'#939393','#4f4f4f','#404040');
    block(x+.2,y+.2,z+.82,4.6,4.1,3.65,'#bcbcbc','#808080','#606060');
    for(const dx of [1.3,3.5]) {
      line([x+dx,y+.2,z+4.5],[x+dx,y+4.3,z+4.5],seam,.45);
      line([x+dx,y+4.3,z+4.5],[x+dx,y+4.3,z+1],ink,.4);
    }
  }
  function truck(x,y) {
    shadow(x-1,y,8,16);
    for(const yy of [2.4,12.7])for(const xx of [0,6.4]){
      const [cx,cy]=iso([x+xx,y+yy,1.4]);
      s+='<ellipse cx="'+cx+'" cy="'+cy+'" rx="1.33" ry="1.62" fill="'+ink+'" stroke="#6e6e6e" stroke-width=".48"/><circle cx="'+cx+'" cy="'+cy+'" r=".58" fill="'+lip+'"/>';
    }
    block(x,y,1.9,6.5,10.8,5.8,steel,'#a3a3a3','#7c7c7c');
    panel(1,x+6.5,y+.65,3.2,9.5,.78,signal,'none');
    block(x+.12,y+11,1.85,6.2,4.6,4.4,lip,wall,shade);
    panel(0,x+.6,y+15.6,3.73,5.15,1.87,glass);
    panel(1,x+6.32,y+12,3.94,2.85,1.56,glass);
    line([x+.48,y+15.6,2.7],[x+1.56,y+15.6,2.7],steel,.82);
    line([x+4.83,y+15.6,2.7],[x+5.93,y+15.6,2.7],steel,.82);
  }
  if(kind==='plant') {
    shadow(-29,-19,55,36);
    stack(-20,-19,28);stack(-8,-18,36);
    block(-29,-11,0,16,24,14,'#8d8d8d');
    vent(-26,-6,14,7,6);
    ribbon(0,-27,13,8,11,4);
    block(-14,-14,0,39,31,12);
    for(let i=0;i<3;i++){
      const x=-14+i*13;
      panel(1,x+13,-14,12,31,5,shade);
      poly([[x,-14,12],[x+13,-14,17],[x+13,17,17],[x,17,12]],i===1?'#b7b7b7':top);
      for(let j=1;j<6;j++)line([x,-14+j*5.15,12.12],[x+13,-14+j*5.15,17.12],lip,.33);
      poly([[x,17,12],[x+13,17,17],[x+13,17,12]],'#7f7f7f');
      line([x+13,-14,17],[x+13,17,17],steel,.68);
      ribbon(0,x+1,17,8.4,11,4,2.55);
      dock(x+3,17,7,6.2);
    }
    ribbon(1,25,-12,12.8,27,9,2.6);
    for(const y of [-11,-3,5,13])line([25,y,1],[25,y,11.7],'#7e7e7e',.7);
    block(15,17,0,6,4,3.6);pallet(-21,18);
  } else if(kind==='warehouse') {
    shadow(-30,-21,56,36);
    block(-30,-21,0,56,34,15);
    for(let j=1;j<14;j++)line([-30+j*4,-21,15.15],[-30+j*4,13,15.15],'#777777',.42);
    for(let i=0;i<3;i++) {
      const x=-23+i*16;
      block(x,-16,15,3,23,.64,lip);
      for(let j=0;j<4;j++)slab(x+.35,-15+j*5.5,15.68,2.3,4.1,'#7f7f7f',seam,.29);
    }
    ribbon(0,-29,13,11.35,54,18,2.2);
    for(let i=0;i<5;i++)dock(-27+i*11,13,7.4,9);
    for(let j=-19;j<13;j+=3)line([26,j,1],[26,j,14.3],'#666666',.5);
    ribbon(1,26,-19,11.45,30,10,2);
    pallet(-18,17);pallet(-12,17);pallet(-12,17,4.5);pallet(6,19);
  } else if(kind==='dispatch') {
    shadow(-28,-22,53,24);
    block(-28,-22,0,53,24,10);
    for(const x of [-24,-13,-2,9])dock(x,2,8,7);
    block(-26,-20,10,18,16,10,lip,wall,shade);
    ribbon(0,-25,-4,13,16,6,4);ribbon(1,-8,-19,13,14,5,4);
    vent(-22,-17,20);vent(7,-15,10,8,5);
    line([-12,-12,20],[-12,-12,31],steel,.72);
    line([-14,-12,28],[-10,-12,28],lip,.7);
    disc(-12,-12,31,1,signal,'none');
    for(let j=0;j<4;j++)truck(-24+j*12,5+(j%3)*3.6);
  } else if(kind==='office') {
    shadow(-22,-22,45,40);
    block(-23,-19,0,45,35,6);
    block(-16,-15,6,26,22,26,lip);
    for(let i=0;i<6;i++){
      const z=7.2+i*4.18;
      ribbon(0,-15.1,7,z,24.2,8,2.95);ribbon(1,10,-14,z,20,7,2.95);
      line([-16,7,z-.55],[10,7,z-.55],top,.46);
      line([10,-15,z-.55],[10,7,z-.55],wall,.45);
    }
    slab(-15,-14,32.08,24,20,top);
    block(-10,-10,32,10,8,3.7,lip);vent(2,-8,32,5,6);
    block(10,-11,6,9,20,12);
    for(let i=0;i<3;i++)ribbon(1,19,-10,7+i*3.65,18,6,2.6);
    ribbon(0,-21,16,1.7,41,14,3);ribbon(1,22,-17,1.7,31,10,3);
    block(-6,16,.1,13,5,3.3,lip,glass,glass);
    slab(-7,15,3.6,15,7,lip);
  } else if(kind==='power') {
    shadow(-26,-20,50,39);
    for(const [x,y,h] of [[-17,-12,22],[2,-13,29],[19,-10,19],[-14,8,17],[4,8,21]]) {
      disc(x,y,.5,10.3,shade);barrel(x,y,1,9.35,h,wall);
      for(const z of [4,h-4])barrel(x,y,z,9.5,1.35,shade,'#a9a9a9');
      disc(x,y,h+1.2,9.35,lip);disc(x,y,h+1.4,8,top,seam,.44);
      barrel(x,y,h+1.6,2.9,1.55,shade,steel);
      line([x+5,y-5,2],[x+5,y-5,h+.6],steel,.68);
      for(let j=3;j<h;j+=2.4)line([x+5,y-5,j],[x+3.5,y-5,j],lip,.43);
    }
    for(const y of [17,20]) {
      line([-17,y,3],[23,y,3],shade,2.7);
      line([-17,y,3.42],[23,y,3.42],lip,1.35);
      line([21,y,3],[21,y-21,3],top,1.5);
      disc(11,y,4,1.6,signal);
    }
    block(13,8,0,10,7,7);vent(15,9,7,5,4);
  }
  return s+'</g>';
};
