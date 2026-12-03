// Immutable stroke geometry. Animation only changes the reveal distance; dry
// ink reuses the same paths when the camera or paper viewport moves.
const fractRandom=n=>{const v=Math.sin(n*127.1+311.7)*43758.5453;return v-Math.floor(v);};
const colour=hex=>{const n=parseInt(hex.slice(1),16);return `${n>>16},${(n>>8)&255},${n&255}`;};

export function prepareInkStroke(points,unit,record){
  const count=points.length,pigment=record.wetness??.65;
  const width=unit*.034*(.77+pigment*.45),lengths=new Float32Array(count),weights=new Float32Array(count);
  let total=0,minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  const centre=new Path2D(),normals=new Float32Array(count*2),fibres=[];
  for(let i=0;i<count;i++){
    const p=points[i],a=points[Math.max(0,i-1)],b=points[Math.min(count-1,i+1)];
    if(i){total+=Math.hypot(p.x-a.x,p.y-a.y);centre.lineTo(p.x,p.y);}else centre.moveTo(p.x,p.y);
    lengths[i]=total;
    const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
    normals[i*2]=-dy/d;normals[i*2+1]=dx/d;
    weights[i]=width*(.69+Math.max(0,dy/d)*.58)*(p.pressure||1);
    minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minY=Math.min(minY,p.y);maxY=Math.max(maxY,p.y);
    if(i>=3&&(i-3)%4===0){const noise=fractRandom(record.index*83+i*31+count);fibres.push({i,x:p.x+(noise-.5)*width*.5,y:p.y,alpha:.04+noise*.08});}
  }
  const g={points,count,width,unit,pigment,color:colour(record.color),hex:record.color,index:record.index,lengths,total,weights,normals,centre,fibres,crossings:[],bounds:{x:minX-5,y:minY-5,w:maxX-minX+10,h:maxY-minY+10}};
  // A spatial index finds precisely the same sampled crossings without the
  // previous all-pairs loop on every animation frame.
  const grid=new Map(),cell=width*.57;
  for(let i=0;i<count;i+=4){
    const p=points[i],gx=Math.floor(p.x/cell),gy=Math.floor(p.y/cell);
    for(let ox=-1;ox<=1;ox++)for(let oy=-1;oy<=1;oy++)for(const j of grid.get(`${gx+ox},${gy+oy}`)||[]){
      if(j>=i-7)continue;const q=points[j];
      if(Math.abs(p.x-q.x)<cell&&Math.abs(p.y-q.y)<cell)g.crossings.push({i,x:(p.x+q.x)*.5,y:(p.y+q.y)*.5});
    }
    const key=`${gx},${gy}`;if(!grid.has(key))grid.set(key,[]);grid.get(key).push(i);
  }
  g.ribbon=ribbon(g,{count,end:count-1,complete:true});
  return g;
}

export function sampleInkStroke(g,distance,out={}){
  const {points,lengths,count}=g;
  if(!count)return Object.assign(out,{count:0,complete:true,x:0,y:0});
  if(distance>=g.total){const p=points[count-1];return Object.assign(out,p,{count,end:count-1,complete:true});}
  let lo=1,hi=count-1;
  while(lo<hi){const mid=(lo+hi)>>>1;if(lengths[mid]<distance)lo=mid+1;else hi=mid;}
  const end=Math.min(lo,count-1),a=points[Math.max(0,end-1)],b=points[end];
  const t=Math.max(0,Math.min(1,(distance-lengths[Math.max(0,end-1)])/(lengths[end]-lengths[Math.max(0,end-1)]||1)));
  return Object.assign(out,{x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,pressure:(a.pressure||1)+((b.pressure||1)-(a.pressure||1))*t,count:end+1,end,complete:false});
}

function ribbon(g,sample){
  const {points,width,normals,weights}=g,n=sample.count,path=new Path2D();
  const at=i=>!sample.complete&&i===n-1?sample:points[i];
  const side=(i,direction)=>{
    const p=at(i);let nx=normals[i*2],ny=normals[i*2+1],weight=weights[i];
    if(!sample.complete&&i>=n-2){
      const a=at(Math.max(0,i-1)),b=at(Math.min(n-1,i+1)),dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
      nx=-dy/d;ny=dx/d;weight=width*(.69+Math.max(0,dy/d)*.58)*(p.pressure||1);
    }
    const r=weight*Math.min(1,.65+i*.18,.65+(n-1-i)*.20)*.5*direction;
    return [p.x+nx*r,p.y+ny*r];
  };
  for(let i=0;i<n;i++){const p=side(i,1);if(i)path.lineTo(...p);else path.moveTo(...p);}
  for(let i=n-1;i>=0;i--)path.lineTo(...side(i,-1));path.closePath();return path;
}

export function paintInkStroke(ctx,g,{originY=0,sample=null,wet=0}={}){
  if(!g.count)return;
  const s=sample||{count:g.count,complete:true},n=s.count,full=s.complete;
  let centre=g.centre,outline=g.ribbon;
  if(!full){
    centre=new Path2D();for(let i=0;i<n;i++){const p=i===n-1?s:g.points[i];if(i)centre.lineTo(p.x,p.y);else centre.moveTo(p.x,p.y);}
    outline=ribbon(g,s);
  }
  const {color:c,pigment,width}=g;
  ctx.save();ctx.translate(0,-originY);ctx.globalCompositeOperation='multiply';ctx.lineJoin=ctx.lineCap='round';
  ctx.strokeStyle=`rgba(${c},${.09+pigment*.035})`;ctx.lineWidth=width*1.9;ctx.filter='blur(.45px)';ctx.stroke(centre);ctx.filter='none';
  if(n<3){ctx.strokeStyle=`rgba(${c},.83)`;ctx.lineWidth=width*1.1;ctx.stroke(centre);ctx.restore();return;}
  ctx.fillStyle=`rgba(${c},${.73+pigment*.13+wet*.05})`;ctx.fill(outline);
  ctx.strokeStyle=`rgba(${c},${.08+wet*.07})`;ctx.lineWidth=width*.31;ctx.stroke(centre);
  if(n>14){ctx.fillStyle=`rgba(${c},.12)`;for(const p of g.crossings){if(p.i>=n)break;ctx.beginPath();ctx.arc(p.x,p.y,width*.46,0,Math.PI*2);ctx.fill();}}
  ctx.globalCompositeOperation='source-over';
  if(full){for(const p of g.fibres){ctx.fillStyle=`rgba(245,244,236,${p.alpha})`;ctx.fillRect(p.x,p.y,Math.max(.24,width*.23),.38);}}
  else for(let i=3;i<n;i+=4){const p=i===n-1?s:g.points[i],noise=fractRandom(g.index*83+i*31+n);ctx.fillStyle=`rgba(245,244,236,${.04+noise*.08})`;ctx.fillRect(p.x+(noise-.5)*width*.5,p.y,Math.max(.24,width*.23),.38);}
  ctx.restore();
}

export function paintWetSheen(ctx,g,originY,alpha){
  ctx.save();ctx.translate(0,-originY);ctx.globalCompositeOperation='multiply';ctx.strokeStyle=`rgba(${g.color},${alpha*.10})`;ctx.lineWidth=g.unit*.022;ctx.lineCap=ctx.lineJoin='round';ctx.stroke(g.centre);ctx.restore();
}
