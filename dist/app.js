import { getGlyph } from './glyphs.js';
import { fallbackGlyphMetrics, peekFallbackGlyph, requestFallbackGlyph, prefetchFallbackGlyphs } from './fallback-glyph.js';
import { prepareInkStroke, sampleInkStroke, paintInkStroke, paintWetSheen } from './ink-renderer.js';
import { PenRenderer } from './pen.js';
import { PaperAudio } from './ink-audio.js';

const $=id=>document.getElementById(id);
const input=$('writing-input'), paper=$('paper');
const ink=$('ink').getContext('2d'), live=$('live-ink').getContext('2d'), ghost=$('ghost').getContext('2d'), ruling=$('ruling').getContext('2d');
const pen=new PenRenderer($('pen')), audio=new PaperAudio();
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const lerp=(a,b,t)=>a+(b-a)*t;
const ease=t=>t*t*t*(t*(t*6-15)+10);
const rand=n=>{const v=Math.sin(n*127.1+311.7)*43758.5453;return v-Math.floor(v);};
const rgb=hex=>{const n=parseInt(hex.slice(1),16);return `${n>>16},${(n>>8)&255},${n&255}`;};
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
const options={color:'#253d87',speed:1,wetness:.65,lift:.85};
let W=innerWidth,H=innerHeight,DPR=1,unit=52,spacing=91,left=150,baseY=300,margin=75;
let records=[],text='',current=null,phase='idle',motion=null,strokeIndex=0,travel=0,activePoints=[],activeMetrics=null;
let nib={x:300,y:390,height:.85,angle:-.30}, lastFrame=performance.now(),lastInput=0,earliest=0;
let camera=0,cameraTarget=0,dirtyInk=true,dirtyRules=true,inkCamera=NaN,layoutVersion=0;
let demo=true,demoFinished=false,demoAt=0,demoIndex=0,demoText='A little more human.',demoCount=0;
let recent=[],sound=false,isComposing=false,undoSnapshot=null,toastTimer=null,hidden=false;
let interactionAt=performance.now();
let rafId=0,wakeTimer=0,rendering=false,dirtyGhost=true,ghostProgress=false,penMoving=true;
let queueIndex=0,lastWritten=null,lastBoundary=-1,inkOrigin=0,inkHeight=H;
let liveRect=null,ghostRect=null,lastPenPose=null,caretTimer=0,hiddenAt=0,ghostItems=[];
let activeGeometry=null,activeSample={};
const geometryCache=new WeakMap();
const caret=document.createElement('div');caret.id='text-caret';caret.setAttribute('aria-hidden','true');paper.appendChild(caret);
let history=[],historyIndex=-1,historyTimer;
const segments=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;
const graphemes=s=>segments?[...segments.segment(s)].map(a=>a.segment):Array.from(s);

function sizeCanvas(ctx,height=H){
  ctx.canvas.width=Math.round(W*DPR);ctx.canvas.height=Math.round(height*DPR);
  ctx.canvas.style.height=height+'px';ctx.setTransform(DPR,0,0,DPR,0,0);
}
function resize(){
  W=innerWidth;H=innerHeight;DPR=Math.min(devicePixelRatio||1,3);
  unit=clamp(W*.041,31,57);spacing=clamp(H*.113,66,99);
  margin=W<700?27:clamp(W*.063,65,112);
  left=W<700?49:Math.max(margin+40,W*.151);
  baseY=H<550?H*.39:Math.max(191,Math.round(H*.345));
  inkHeight=H+spacing*2;inkOrigin=Math.round(camera/spacing)*spacing-spacing;
  sizeCanvas(ink,inkHeight);sizeCanvas(ruling,inkHeight);sizeCanvas(live);sizeCanvas(ghost);
  pen.resize(W,H,DPR);layout();dirtyInk=dirtyRules=dirtyGhost=true;
  liveRect=ghostRect=lastPenPose=null;
  if(current){phase='idle';current.status='pending';current.drawn=0;current=null;activePoints=[];activeGeometry=null;}
  rebuildQueue();syncCameraTarget();
  nib.x=clamp(nib.x,left,W-70);nib.y=clamp(nib.y,baseY,H-100);inkCamera=NaN;requestFrame();
}

function layout(){
  const prior=current?{x:current.x,y:current.y}:null;
  let x=left,y=baseY,ghostX=left;
  const right=W-(W<700?30:Math.max(70,W*.10));
  const monoWidth=unit*.51;
  for(let i=0;i<records.length;i++){
    const r=records[i];
    if(r.char==='\n'){r.x=x;r.y=y;r.ghostX=ghostX;r.width=0;x=left;ghostX=left;y+=spacing;continue;}
    if(!/\s/.test(r.char)&&(i===0||/\s/.test(records[i-1].char))){
      let width=0,gwidth=0;for(let j=i;j<records.length&&!/\s/.test(records[j].char);j++){width+=records[j].glyph.advance*unit*.89;gwidth+=/[\u2e80-\u9fff]/u.test(records[j].char)?unit*.89:monoWidth;}
      if(x>left+1&&x+Math.max(width,gwidth)>right){x=left;ghostX=left;y+=spacing;}
    }
    const wide=/[\u2e80-\u9fff\u3000-\u303f]/u.test(r.char);
    const advance=r.glyph.advance*unit*(wide?.90:.89);
    if(x+advance>right&&x>left+1){x=left;ghostX=left;y+=spacing;}
    if(r.x!==x||r.y!==y||r.layoutUnit!==unit){if(r.status==='done'||r.drawn)dirtyInk=true;r.paths=null;r.layoutUnit=unit;recent=recent.filter(s=>s.record!==r);}
    r.x=x;r.y=y;r.ghostX=ghostX;r.width=advance;r.ghostWidth=wide?unit*.92:monoWidth;
    r.scale=1+(rand(i+41)-.5)*.05;r.tilt=(rand(i+93)-.5)*.035;
    x+=advance;
    ghostX+=r.ghostWidth;
    if(/\s/.test(r.char)){ghostX=x;}
  }
  layoutVersion++;dirtyGhost=true;
  if(current&&prior&&(prior.x!==current.x||prior.y!==current.y))startStroke(performance.now());
}

function syncCameraTarget(){
  const anchor=current||records[queueIndex]||records[records.length-1];
  cameraTarget=anchor?Math.max(0,anchor.y+(anchor.char==='\n'?spacing:0)-(H-Math.max(150,H*.23))):0;
}

function rebuildQueue(){
  queueIndex=records.length;lastWritten=null;lastBoundary=-1;
  for(let i=0;i<records.length;i++){
    const r=records[i];if(queueIndex===records.length&&r.status!=='done')queueIndex=i;
    if(r.status==='done'&&!/\s/.test(r.char))lastWritten=r;
    if(/\s/.test(r.char))lastBoundary=i;
  }
}
function ensureGlyph(r,priority=0){
  if(!r.glyph.pending||r.glyphRequest)return;
  r.glyphRequest=requestFallbackGlyph(r.char,{priority}).then(glyph=>{
    if(records[r.index]!==r)return;
    const widthChanged=r.glyph.advance!==glyph.advance;
    r.glyph=glyph;r.paths=null;r.glyphRequest=null;
    if(r.status==='done'){r.drawn=glyph.strokes.length;dirtyInk=true;}
    if(widthChanged)layout();dirtyGhost=true;requestFrame();
  });
}
function prepareNearbyGlyphs(){
  const upcoming=[];
  for(let i=queueIndex;i<Math.min(records.length,queueIndex+16);i++){
    const r=records[i];if(r.glyph.pending){upcoming.push(r.char);ensureGlyph(r,i===queueIndex?10:1);}
  }
  prefetchFallbackGlyphs(upcoming,{limit:16});
}
function setText(value,now,{complete=false,color=options.color,recordHistory=false}={}){
  const priorLength=text.length,wasEmpty=!records.length;
  value=value.replace(/\r\n?/g,'\n').slice(0,3000);
  const chars=graphemes(value);let prefix=0;
  while(prefix<records.length&&prefix<chars.length&&records[prefix].char===chars[prefix])prefix++;
  for(let i=prefix;i<records.length;i++)if(records[i].status==='done'||records[i].drawn)dirtyInk=true;
  if(current&&current.index>=prefix){current=null;phase='idle';activePoints=[];activeGeometry=null;motion=null;audio.setWriting(0,0);}
  if(prefix<records.length)recent=recent.filter(s=>s.record.index<prefix);
  const preserved=records.slice(0,prefix);
  for(let i=prefix;i<chars.length;i++){
    const char=chars[i];const glyph=/\s/.test(char)?{advance:char==='\t'?1.5:.39,strokes:[]}:getGlyph(char)||peekFallbackGlyph(char)||fallbackGlyphMetrics(char);
    preserved.push({char,glyph,color,index:i,status:complete?'done':'pending',drawn:complete?glyph.strokes.length:0,created:now,wetness:options.wetness});
  }
  records=preserved;text=value;layout();rebuildQueue();prepareNearbyGlyphs();
  if(complete)dirtyInk=true;
  dirtyGhost=true;lastInput=now;if(wasEmpty)earliest=now+450;
  if(value.length<priorLength||complete)syncCameraTarget();
  input.value=value;$('accessible-text').textContent=value;
  if(recordHistory)pushHistory();
  if(!records.length){cameraTarget=0;current=null;phase='idle';recent=[];dirtyInk=true;}
  clearTimeout(caretTimer);
  if(!demo&&records.length)caretTimer=setTimeout(()=>{caret.hidden=true;},5500);
  requestFrame();
}

function pathsFor(r){
  if(r.paths)return r.paths;
  const i=r.index,wide=/[\u2e80-\u9fff\u3000-\u303f]/u.test(r.char),s=unit*r.scale;
  r.paths=r.glyph.strokes.map((path,si)=>path.map((p,j)=>{
    const micro=Math.sin(j*.71+i*8+si)*.105;
    return {x:r.x+(p.x+(wide?0:-p.y*.028))*s*(wide?.90:.89)+micro,
      y:r.y+(p.y+p.x*r.tilt)*s+(rand(i+7)-.5)*1.25+micro*.45,
      pressure:.82+.14*Math.sin(j*.15+i*2+si)+.07*Math.sin(j*.5+si)};
  }));return r.paths;
}

function geometryFor(points,record){
  let g=geometryCache.get(points);
  if(!g||g.unit!==unit||g.pigment!==record.wetness||g.hex!==record.color){g=prepareInkStroke(points,unit,record);geometryCache.set(points,g);}
  return g;
}
function strokePath(ctx,points,record,{wet=0,originY=inkOrigin,sample=null}={}){
  paintInkStroke(ctx,geometryFor(points,record),{wet,originY,sample});
}
function redrawInk(){
  ink.clearRect(0,0,W,inkHeight);
  for(const r of records){
    if(r.y-inkOrigin<-spacing||r.y-inkOrigin>inkHeight+spacing)continue;
    if(r.glyph.pending){if(r.status==='done')ensureGlyph(r,2);continue;}
    const count=r.status==='done'?r.glyph.strokes.length:r.drawn||0;if(!count)continue;
    const paths=pathsFor(r);for(let j=0;j<count;j++)strokePath(ink,paths[j],r);
  }
  inkCamera=inkOrigin;dirtyInk=false;
}
function drawRules(){
  ruling.clearRect(0,0,W,inkHeight);ruling.lineWidth=.65;
  const offset=((baseY-inkOrigin)%spacing+spacing)%spacing;
  for(let y=offset-spacing;y<inkHeight+spacing;y+=spacing){
    ruling.beginPath();ruling.moveTo(0,y+.5);ruling.lineTo(W,y+.5);ruling.strokeStyle='rgba(112,148,162,.28)';ruling.stroke();
    for(let x=0;x<W;x+=83){const worldY=y+inkOrigin;ruling.fillStyle='rgba(249,248,239,.37)';ruling.fillRect(x+rand(x+worldY)*30,y,rand(x*3+worldY)*14,.7);}
  }
  ruling.beginPath();ruling.moveTo(margin,0);ruling.lineTo(margin,inkHeight);ruling.strokeStyle='rgba(190,118,111,.31)';ruling.stroke();dirtyRules=false;
}
function moveStaticLayers(){
  const origin=Math.round(camera/spacing)*spacing-spacing;
  if(origin!==inkOrigin){inkOrigin=origin;dirtyInk=dirtyRules=true;}
  const offset=Math.round((inkOrigin-camera)*DPR)/DPR;
  const transform=`translate3d(0,${offset}px,0)`;
  if(ink.canvas.style.transform!==transform){ink.canvas.style.transform=transform;ruling.canvas.style.transform=transform;}
}
function unionRect(a,b){
  if(!b)return a;if(!a)return {...b};const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
}
function screenBounds(bounds){return {x:bounds.x,y:bounds.y-camera,w:bounds.w,h:bounds.h};}
function clearRegion(ctx,rect){
  if(!rect)return;const x=Math.max(0,Math.floor(rect.x-2)),y=Math.max(0,Math.floor(rect.y-2));
  const right=Math.min(W,Math.ceil(rect.x+rect.w+2)),bottom=Math.min(H,Math.ceil(rect.y+rect.h+2));
  if(right>x&&bottom>y)ctx.clearRect(x,y,right-x,bottom-y);
}
function updateCaret(now){
  const last=records[records.length-1];let cx=left,cy=baseY;
  if(last){cx=last.status==='done'?last.x+last.width:last.ghostX+(last.ghostWidth||0);cy=last.y;if(last.char==='\n'){cx=left;cy+=spacing;}}
  caret.hidden=demo||(!isComposing&&records.length>0&&now-lastInput>=5500);
  caret.style.height=unit*.76+'px';caret.style.transform=`translate3d(${cx+5}px,${cy-camera-unit*.62}px,0)`;
  return {x:cx+5,y:cy-camera};
}
function drawGhost(now){
  clearRegion(ghost,ghostRect);ghostRect=null;ghostItems=[];
  ghost.textBaseline='alphabetic';ghost.font=`${Math.round(unit*.72)}px "Courier New", "SFMono-Regular", "Noto Sans Mono", monospace`;
  for(let i=queueIndex;i<records.length;i++){
    const r=records[i];if(r.status==='done'||/\s/.test(r.char)||r.y-camera<-unit||r.y-camera>H+unit)continue;
    paintGhostCharacter(r,now);
    const bounds={x:r.ghostX-5,y:r.y-camera-unit,w:Math.max(r.ghostWidth,unit)+10,h:unit*1.35};
    ghostItems.push({record:r,bounds});ghostRect=unionRect(ghostRect,bounds);
  }
  const cursor=updateCaret(now);
  if(isComposing&&compositionText){ghost.fillStyle='rgba(70,95,103,.27)';ghost.fillText(compositionText,cursor.x,cursor.y);ghostRect=unionRect(ghostRect,{x:cursor.x-5,y:cursor.y-unit,w:(compositionText.length+1)*unit,h:unit*1.35});}
  dirtyGhost=false;
}

function paintGhostCharacter(r,now){
  let alpha=.17*clamp((now-r.created)/160,0,1);
  if(r.status==='writing')alpha*=Math.max(0,1-((r.drawn||0)+travel/(activeMetrics?.total||1))/Math.max(1,r.glyph.strokes.length));
  ghost.fillStyle=`rgba(${rgb(r.color)},${alpha})`;ghost.fillText(r.char,r.ghostX,r.y-camera-1);
}
function drawGhostProgress(now){
  if(!current)return;
  const item=ghostItems.find(item=>item.record===current);if(!item)return;
  const raw=item.bounds,x=Math.floor(raw.x*DPR)/DPR,y=Math.floor(raw.y*DPR)/DPR;
  const b={x,y,w:Math.ceil((raw.x+raw.w)*DPR)/DPR-x,h:Math.ceil((raw.y+raw.h)*DPR)/DPR-y};
  ghost.save();ghost.beginPath();ghost.rect(b.x,b.y,b.w,b.h);ghost.clip();ghost.clearRect(b.x,b.y,b.w,b.h);
  for(const other of ghostItems){
    const c=other.bounds;
    if(c.x<b.x+b.w&&c.x+c.w>b.x&&c.y<b.y+b.h&&c.y+c.h>b.y)paintGhostCharacter(other.record,now);
  }
  ghost.restore();
}

function beginMotion(x,y,now,height=.8,duration=null){
  const dist=Math.hypot(x-nib.x,y-nib.y);
  dirtyGhost=true;penMoving=true;
  motion={sx:nib.x,sy:nib.y,sh:nib.height,x,y,start:now,duration:duration??clamp(120+dist*.75,145,550),height};phase='moving';
}

function startStroke(now){
  const paths=pathsFor(current);activePoints=paths[strokeIndex]||[];
  if(!activePoints.length){finishRecord(now);return;}
  activeGeometry=geometryFor(activePoints,current);activeMetrics=activeGeometry;travel=0;sampleInkStroke(activeGeometry,0,activeSample);
  const p=activePoints[0],distance=Math.hypot(p.x-nib.x,p.y-nib.y);
  beginMotion(p.x,p.y,now,strokeIndex===0?.68:.30,strokeIndex===0?null:clamp(75+distance*.65,80,210));
}

function finishRecord(now){
  if(!current)return;
  current.status='done';current.drawn=current.glyph.strokes.length;lastWritten=current;
  queueIndex=current.index+1;current=null;activePoints=[];activeGeometry=null;phase='idle';earliest=now+12;dirtyGhost=true;prepareNearbyGlyphs();
}
function nextReadyAt(r){
  let ready=Math.max(earliest,r.created+450);
  if(r.index>lastBoundary)ready=Math.max(ready,Math.min(lastInput+300,r.created+900));
  return ready;
}
function nextRecord(now){
  if(current)return;const r=records[queueIndex];if(!r||now<nextReadyAt(r))return;
  if(r.glyph.pending){ensureGlyph(r,10);return;}
  if(/\s/.test(r.char)){r.status='done';r.drawn=0;queueIndex++;earliest=now+(r.char==='\n'?180:55)/options.speed;dirtyGhost=true;return;}
  current=r;current.status='writing';strokeIndex=current.drawn||0;current.wetness=options.wetness;
  cameraTarget=Math.max(0,r.y-(H-Math.max(150,H*.23)));startStroke(now);
}

function advance(now,dt){
  penMoving=phase!=='idle';
  if(phase==='moving'&&motion){
    const t=clamp((now-motion.start)/motion.duration,0,1),e=ease(t);
    nib.x=lerp(motion.sx,motion.x,e);nib.y=lerp(motion.sy,motion.y,e);
    nib.height=lerp(motion.sh,0,e)+Math.sin(Math.PI*t)*motion.height*options.lift;
    if(t>=1){phase='writing';nib.height=0;motion=null;audio.touch(.23);}
  } else if(phase==='writing'&&current){
    const pidx=Math.min(activePoints.length-2,Math.max(0,Math.floor(activePoints.length*travel/(activeMetrics.total||1))));
    const p0=activePoints[pidx],p1=activePoints[pidx+1]||p0;
    const fraction=travel/(activeMetrics.total||1);
    const velocity=(265+unit*1.5)*options.speed*(.68+.32*Math.sin(Math.PI*clamp(fraction,0,1)));
    travel+=velocity*dt;
    sampleInkStroke(activeGeometry,travel,activeSample);
    nib.x=activeSample.x;nib.y=activeSample.y;nib.height=.006+Math.abs(Math.sin(now*.018))*.007;ghostProgress=true;
    if(p0&&p1)nib.angle=lerp(nib.angle,-.26+clamp((p1.y-p0.y)*.016,-.10,.10),.08);
    audio.setWriting(clamp(velocity/650,.15,1),.65);
    if(travel>=activeMetrics.total){
      strokePath(ink,activePoints,current);recent.push({geometry:activeGeometry,record:current,time:now});
      current.drawn=strokeIndex+1;strokeIndex++;audio.setWriting(0,0);
      if(strokeIndex<pathsFor(current).length)startStroke(now);else finishRecord(now);
    }
  } else {
    audio.setWriting(0,0);nextRecord(now);
    if(phase==='idle'){
      const last=lastWritten;
      const tx=last?Math.min(W-100,last.x+last.width+unit*.8):left+unit*1.3;
      const ty=last?last.y+spacing*.70:baseY+spacing*.75;
      const amount=1-Math.exp(-dt*3.5);
      nib.x=lerp(nib.x,tx,amount);nib.y=lerp(nib.y,ty,amount);nib.height=lerp(nib.height,options.lift,amount);
      nib.angle=lerp(nib.angle,-.25,amount);
      if(Math.abs(nib.x-tx)<.06)nib.x=tx;if(Math.abs(nib.y-ty)<.06)nib.y=ty;
      if(Math.abs(nib.height-options.lift)<.001)nib.height=options.lift;if(Math.abs(nib.angle+.25)<.001)nib.angle=-.25;
      penMoving=nib.x!==tx||nib.y!==ty||nib.height!==options.lift||nib.angle!==-.25;
      if(demo&&demoIndex>=demoText.length&&queueIndex>=records.length&&!demoFinished){demoFinished=true;$('demo-label').textContent='再看一次';$('demo-state').classList.add('idle');$('hint-text').textContent='轮到你了，写下此刻的想法。';}
    }
  }
}

function drawLive(now){
  if(!liveRect&&phase!=='writing'&&!recent.length)return;
  clearRegion(live,liveRect);liveRect=null;
  if(phase==='writing'&&current&&activeGeometry){
    paintInkStroke(live,activeGeometry,{originY:camera,sample:activeSample,wet:1});
    liveRect=unionRect(liveRect,screenBounds(activeGeometry.bounds));
  }
  for(let i=recent.length-1;i>=0;i--)if(now-recent[i].time>=1100)recent.splice(i,1);
  for(const s of recent){paintWetSheen(live,s.geometry,camera,1-(now-s.time)/1100);liveRect=unionRect(liveRect,screenBounds(s.geometry.bounds));}
}
function requestFrame(){
  if(hidden)return;
  clearTimeout(wakeTimer);wakeTimer=0;
  if(!rafId&&!rendering){lastFrame=performance.now();rafId=requestAnimationFrame(tick);}
}
function scheduleWake(delay){
  clearTimeout(wakeTimer);
  if(Number.isFinite(delay)&&!hidden)wakeTimer=setTimeout(()=>{wakeTimer=0;requestFrame();},Math.max(1,delay));
}
function tick(now){
  rafId=0;if(hidden)return;rendering=true;
  const dt=Math.min(.04,Math.max(.001,(now-lastFrame)/1000));lastFrame=now;
  if(demo&&!demoFinished&&now>=demoAt&&demoIndex<demoText.length){
    const char=demoText[demoIndex++];setText(text+char,now);
    demoAt=now+(char==='\n'?750:char===' '?150:55+rand(demoIndex+19)*85);
  }
  if(reduced){
    while(queueIndex<records.length){const r=records[queueIndex];if(r.glyph.pending){ensureGlyph(r,10);break;}if(now-r.created<=450)break;r.status='done';r.drawn=r.glyph.strokes.length;if(!/\s/.test(r.char))lastWritten=r;queueIndex++;dirtyInk=dirtyGhost=true;}
    current=null;phase='idle';nextReducedIdle(now);penMoving=false;
  }else advance(now,dt);
  const oldCamera=camera;camera=lerp(camera,cameraTarget,1-Math.exp(-dt*8));if(Math.abs(camera-cameraTarget)<.15)camera=cameraTarget;
  if(oldCamera!==camera)dirtyGhost=true;
  moveStaticLayers();if(dirtyRules)drawRules();if(dirtyInk)redrawInk();
  let ghostFading=false;for(let i=Math.max(queueIndex,records.length-6);i<records.length;i++)if(now-records[i].created<160){ghostFading=true;break;}
  if(dirtyGhost||ghostFading||(ghostProgress&&isComposing))drawGhost(now);
  else if(ghostProgress)drawGhostProgress(now);
  ghostProgress=false;drawLive(now);
  const pose={x:nib.x,y:nib.y-camera,height:nib.height,angle:nib.angle,time:now/1000,scale:W<700?.74:1,inkColor:options.color};
  if(!lastPenPose||pose.x!==lastPenPose.x||pose.y!==lastPenPose.y||pose.height!==lastPenPose.height||pose.angle!==lastPenPose.angle||pose.scale!==lastPenPose.scale||pose.inkColor!==lastPenPose.inkColor){pen.render(pose);lastPenPose=pose;}
  rendering=false;
  const moving=phase!=='idle'||penMoving||camera!==cameraTarget||recent.length>0||ghostFading;
  if(moving){rafId=requestAnimationFrame(tick);return;}
  let next=Infinity;
  if(demo&&!demoFinished&&demoIndex<demoText.length)next=demoAt;
  const pending=records[queueIndex];if(pending&&!pending.glyph.pending)next=Math.min(next,nextReadyAt(pending));
  scheduleWake(next-now);
}

function nextReducedIdle(now){
  const last=records[records.length-1];if(last){nib.x=Math.min(W-100,last.x+last.width+40);nib.y=last.y+spacing*.6;}nib.height=.8;
  if(demo&&demoIndex>=demoText.length&&queueIndex>=records.length){demoFinished=true;$('demo-label').textContent='再看一次';$('demo-state').classList.add('idle');}
}

function startDemo(){
  cancelDemo();demo=true;demoFinished=false;demoIndex=0;camera=cameraTarget=0;recent=[];text='';records=[];
  const alternate=demoCount++%2===1;
  demoText=alternate?'find their own rhythm.':'A little more human.';
  setText(alternate?'Let your thoughts\n':'A little slower.\n',performance.now(),{complete:true,color:'#364044'});
  demoAt=performance.now()+650;
  nib.x=left+unit*2;nib.y=baseY+spacing*.68;nib.height=options.lift;
  $('demo-label').textContent='演示中';$('demo-state').classList.remove('idle');$('hint-text').textContent='直接打字，让笔追上你的思绪。';
  $('accessible-text').textContent=text;dirtyGhost=true;dirtyInk=true;requestFrame();
}
function cancelDemo(){demo=false;demoFinished=false;demoIndex=demoText.length;$('demo-label').textContent='自动演示';$('demo-state').classList.add('idle');}
function takeOver(){
  if(demo){cancelDemo();records=[];text='';recent=[];cameraTarget=0;setText('',performance.now());history=[{text:'',colors:[]}];historyIndex=0;}
  interactionAt=performance.now();document.body.classList.add('typing');$('hint-text').textContent='思绪先到，笔尖随后。';
}
function focusPaper(){input.focus({preventScroll:true});input.setSelectionRange(input.value.length,input.value.length);interactionAt=performance.now();dirtyGhost=true;requestFrame();}

let compositionText='';
input.addEventListener('beforeinput',e=>{if(!e.isComposing)takeOver();});
input.addEventListener('compositionstart',()=>{takeOver();isComposing=true;compositionText='';dirtyGhost=true;requestFrame();});
input.addEventListener('compositionupdate',e=>{compositionText=e.data||'';dirtyGhost=true;requestFrame();});
input.addEventListener('compositionend',()=>{isComposing=false;compositionText='';setText(input.value,performance.now(),{recordHistory:true});});
input.addEventListener('input',e=>{if(isComposing||e.isComposing)return;takeOver();setText(input.value,performance.now(),{recordHistory:true});});
input.addEventListener('keydown',e=>{
  if(e.key==='Tab'){return;}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();restoreHistory(e.shiftKey?1:-1);}
});
paper.addEventListener('pointerdown',()=>{closeSettings(false);focusPaper();});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){closeSettings(true);return;}
  if(document.activeElement===document.body&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key.length===1){focusPaper();}
});
document.addEventListener('visibilitychange',()=>{
  hidden=document.hidden;
  if(hidden){hiddenAt=performance.now();cancelAnimationFrame(rafId);rafId=0;clearTimeout(wakeTimer);wakeTimer=0;audio.setWriting(0,0);}
  else {const pause=performance.now()-hiddenAt;if(motion)motion.start+=pause;if(demo)demoAt+=pause;lastFrame=performance.now();dirtyGhost=true;requestFrame();}
});

function pushHistory(){clearTimeout(historyTimer);historyTimer=setTimeout(()=>{if(history[historyIndex]?.text===text)return;history=history.slice(0,historyIndex+1);history.push({text,colors:records.map(r=>r.color)});if(history.length>60)history.shift();historyIndex=history.length-1;},180);}
function restoreHistory(direction){
  clearTimeout(historyTimer);
  if(history[historyIndex]?.text!==text){history.push({text,colors:records.map(r=>r.color)});historyIndex=history.length-1;}
  const target=clamp(historyIndex+direction,0,history.length-1);if(!history[target])return;
  historyIndex=target;cancelDemo();setText(history[target].text,performance.now(),{complete:true});records.forEach((r,i)=>{r.color=history[target].colors[i]||options.color;r.status='done';r.drawn=r.glyph.strokes.length;});dirtyInk=true;focusPaper();
  rebuildQueue();syncCameraTarget();prepareNearbyGlyphs();dirtyGhost=true;requestFrame();
}

const panel=$('settings-panel');
function openSettings(){panel.hidden=false;$('settings-button').setAttribute('aria-expanded','true');input.blur();$('close-settings').focus({preventScroll:true});}
function closeSettings(focus=false){panel.hidden=true;$('settings-button').setAttribute('aria-expanded','false');if(focus)focusPaper();}
$('settings-button').addEventListener('click',()=>panel.hidden?openSettings():closeSettings(true));
$('close-settings').addEventListener('click',()=>closeSettings(true));
$('demo-button').addEventListener('click',()=>{startDemo();focusPaper();});
document.querySelectorAll('.swatch').forEach(button=>button.addEventListener('click',()=>{
  options.color=button.dataset.color;$('color-name').textContent=button.dataset.name;
  document.querySelectorAll('.swatch').forEach(b=>{b.classList.toggle('selected',b===button);b.setAttribute('aria-pressed',String(b===button));});
  for(const r of records)if(r.status==='pending')r.color=options.color;
  dirtyGhost=true;requestFrame();storeOptions();
}));
for(const id of ['speed','wetness','lift']){
  const el=$(id);const update=()=>{
    options[id]=parseFloat(el.value);const percent=(el.value-el.min)/(el.max-el.min)*100;el.style.background=`linear-gradient(to right,#8d947e ${percent}%,#dadcd0 ${percent}%)`;
    $(id+'-value').textContent=id==='speed'?(options.speed<.8?'慢慢来':options.speed>1.3?'轻快':'从容'):id==='lift'?(options.lift<.65?'贴近':options.lift>1.05?'轻盈':'自然'):Math.round(options.wetness*100)+'%';
  };el.addEventListener('input',()=>{update();requestFrame();storeOptions();});update();
}
$('sound-button').addEventListener('click',async()=>{
  if(sound){audio.disable();sound=false;}else sound=await audio.enable();
  $('sound-button').setAttribute('aria-checked',String(sound));if(!sound&&!('AudioContext'in window)&&!('webkitAudioContext'in window))toast('当前浏览器暂不支持纸笔音效。');
});
$('clear-button').addEventListener('click',()=>{
  undoSnapshot={text,colors:records.map(r=>r.color)};cancelDemo();records=[];text='';setText('',performance.now());recent=[];current=null;motion=null;phase='idle';cameraTarget=0;audio.paper();
  $('hint-text').textContent='一张新纸，写点什么吧。';closeSettings();focusPaper();toast('纸面已清空',true);pushHistory();
});
$('undo-button').addEventListener('click',()=>{
  if(!undoSnapshot)return;setText(undoSnapshot.text,performance.now(),{complete:true});records.forEach((r,i)=>r.color=undoSnapshot.colors[i]||options.color);dirtyInk=true;rebuildQueue();prepareNearbyGlyphs();dirtyGhost=true;requestFrame();undoSnapshot=null;$('toast').hidden=true;focusPaper();
});
$('fullscreen-button').addEventListener('click',async()=>{
  try{if(document.fullscreenElement)await document.exitFullscreen();else if(document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen();else toast('已使用完整浏览器画面。');}catch{toast('可使用浏览器菜单进入全屏。');}
});
document.addEventListener('fullscreenchange',()=>{$('fullscreen-button').textContent=document.fullscreenElement?'退出全屏':'全屏书写';});
function toast(message,undo=false){clearTimeout(toastTimer);$('toast-text').textContent=message;$('undo-button').hidden=!undo;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,undo?6000:3000);}
function storeOptions(){try{localStorage.setItem('penna-settings',JSON.stringify(options));}catch{}}
try{const saved=JSON.parse(localStorage.getItem('penna-settings')||'null');if(saved){for(const id of ['speed','wetness','lift'])if(Number.isFinite(saved[id])){$(id).value=saved[id];$(id).dispatchEvent(new Event('input'));}const colorButton=[...document.querySelectorAll('.swatch')].find(b=>b.dataset.color===saved.color);if(colorButton)colorButton.click();}}catch{}
let resizeTimer;addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(resize,70);});
window.visualViewport?.addEventListener('resize',()=>{if(innerWidth!==W)resize();});
resize();startDemo();
if(matchMedia('(pointer:fine)').matches)focusPaper();
requestFrame();
// A small read-only state surface makes it possible to diagnose the canvas UI.
window.__penna={get state(){return {text,phase,pending:records.filter(r=>r.status!=='done').length,done:records.filter(r=>r.status==='done').length,points:activePoints.length,camera,demo,webgl:!!pen.gl&&!pen.failed,dpr:DPR,layoutVersion,sleeping:!rafId&&!wakeTimer,scheduledFrame:!!rafId,viewport:{width:W,height:H}};}};
