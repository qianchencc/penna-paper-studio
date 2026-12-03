/**
 * Penna — a small, dependency-free 3D product renderer.
 * The supplied canvas remains transparent. Coordinates are CSS pixels; x/y is
 * the nib's contact location. Height is 0 (paper) … 1 (lifted).
 */
export class PenRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.width = this.height = 1;
    this.dpr = 1;
    this.texWidth = 520;
    this.texHeight = 150;
    this.origin = [28, 75];
    this.surfaceWidth = this.surfaceHeight = 0;
    this.surfaceDpr = this.surfaceScale = 0;
    this.targetWidth = this.targetHeight = 0;
    this.meshValid = false;
    this.localCorners = new Float64Array([-28,-75,492,-75,492,75,-28,75]);
    this.corners = new Float64Array(8);
    this.shadowQuad = new Float32Array(12);
    this.penQuad = new Float32Array(24);
    this.frame = {};
    // The visible surface only composites color; depth belongs to the small
    // offscreen mesh target, not a second viewport-sized depth buffer.
    Object.assign(canvas.style, {inset:'auto',left:'0px',top:'0px',right:'auto',bottom:'auto',transformOrigin:'0 0',willChange:'transform'});
    this.gl = canvas.getContext('webgl', { alpha: true, depth: false, stencil: false, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    if (!this.gl) { this.fallback = canvas.getContext('2d'); return; }
    try { this.init(); } catch (error) {
      console.warn('Penna 3D renderer:', error);
      this.failed = true;
    }
  }

  init() {
    const gl = this.gl;
    this.meshProgram = this.program(`
      attribute vec3 aPosition;
      attribute vec3 aNormal;
      attribute vec2 aUV;
      uniform vec2 uViewport;
      uniform vec2 uOrigin;
      uniform float uTilt, uRoll, uAngle, uLift;
      varying vec3 vNormal, vPosition;
      varying vec2 vUV;
      vec3 roll(vec3 p) { float c=cos(uRoll),s=sin(uRoll); return vec3(p.x,p.y*c-p.z*s,p.y*s+p.z*c); }
      vec3 tilt(vec3 p) { float c=cos(uTilt),s=sin(uTilt); return vec3(p.x*c-p.z*s,p.y,p.x*s+p.z*c); }
      vec3 turn(vec3 p) { float c=cos(uAngle),s=sin(uAngle); return vec3(p.x*c-p.y*s,p.x*s+p.y*c,p.z); }
      void main() {
        vec3 p=tilt(roll(aPosition)); p.z+=uLift;
        float perspective=1200.0/(1200.0-p.z);
        vec2 screen=uOrigin+p.xy*perspective;
        gl_Position=vec4(screen.x/uViewport.x*2.0-1.0,1.0-screen.y/uViewport.y*2.0,-p.z/500.0,1.0);
        vPosition=turn(p); vNormal=turn(tilt(roll(aNormal))); vUV=aUV;
      }`, `
      precision highp float;
      varying vec3 vNormal, vPosition;
      varying vec2 vUV;
      uniform vec3 uColor;
      uniform float uShine, uSpecular, uUseTexture;
      uniform sampler2D uMap;
      void main() {
        vec4 tex=texture2D(uMap,vUV);
        if(uUseTexture>0.5 && tex.a<0.02) discard;
        vec3 base=uUseTexture>0.5?tex.rgb:uColor;
        vec3 n=normalize(vNormal);
        vec3 light=normalize(vec3(-0.38,-0.62,1.15));
        vec3 view=normalize(vec3(-vPosition.xy,1200.0-vPosition.z));
        float diffuse=max(0.0,dot(n,light));
        float spec=pow(max(dot(n,normalize(light+view)),0.0),uShine)*uSpecular;
        float rim=pow(1.0-max(dot(n,view),0.0),4.0)*0.055;
        float grain=fract(sin(dot(vPosition.xy,vec2(12.9898,78.233)))*43758.5453)-0.5;
        vec3 color=base*(0.34+0.72*diffuse)+vec3(1.0,0.96,0.88)*spec+rim;
        color+=grain*0.003;
        gl_FragColor=vec4(color,uUseTexture>0.5?tex.a:1.0);
      }`);
    this.shadowProgram=this.program(`
      attribute vec2 aPosition;
      uniform vec2 uViewport;
      varying vec2 vPosition;
      void main(){vPosition=aPosition;gl_Position=vec4(aPosition.x/uViewport.x*2.0-1.0,1.0-aPosition.y/uViewport.y*2.0,0.0,1.0);}
      `,`
      precision highp float;
      varying vec2 vPosition;
      uniform vec2 uStart,uEnd,uContact;
      uniform float uHeight,uScale;
      void main(){
        vec2 axis=uEnd-uStart;
        float t=clamp(dot(vPosition-uStart,axis)/dot(axis,axis),0.0,1.0);
        float width=mix(1.3,16.0,smoothstep(0.015,0.18,t))*uScale;
        width*=1.0-smoothstep(0.93,1.06,t)*0.13;
        float blur=(2.0+10.0*t+uHeight*11.0)*uScale;
        float dist=length(vPosition-uStart-axis*t)-width;
        float alpha=(1.0-smoothstep(-blur,blur*1.65,dist))*(0.22-uHeight*0.065)*(1.0-0.28*t);
        float contact=exp(-dot(vPosition-uContact,vPosition-uContact)/(8.0*uScale*uScale))*(1.0-uHeight)*0.28;
        alpha=1.0-(1.0-alpha)*(1.0-contact);
        gl_FragColor=vec4(vec3(0.24,0.27,0.28)*alpha,alpha);
      }`);
    this.compositeProgram=this.program(`
      attribute vec2 aPosition;
      attribute vec2 aUV;
      uniform vec2 uViewport;
      varying vec2 vUV;
      void main(){vUV=aUV;gl_Position=vec4(aPosition.x/uViewport.x*2.0-1.0,1.0-aPosition.y/uViewport.y*2.0,0.0,1.0);}
      `,`
      precision highp float;
      varying vec2 vUV;
      uniform sampler2D uMap;
      uniform vec2 uTexel;
      uniform float uHeight;
      void main(){
        float focus=smoothstep(0.13,0.86,vUV.x);
        float radius=(0.12+focus*(0.55+uHeight*0.75));
        vec2 d=uTexel*radius;
        vec4 c=texture2D(uMap,vUV)*0.28;
        c+=texture2D(uMap,vUV+vec2(d.x,0.0))*0.12;
        c+=texture2D(uMap,vUV-vec2(d.x,0.0))*0.12;
        c+=texture2D(uMap,vUV+vec2(0.0,d.y))*0.12;
        c+=texture2D(uMap,vUV-vec2(0.0,d.y))*0.12;
        c+=texture2D(uMap,vUV+d)*0.06;
        c+=texture2D(uMap,vUV-d)*0.06;
        c+=texture2D(uMap,vUV+vec2(d.x,-d.y))*0.06;
        c+=texture2D(uMap,vUV+vec2(-d.x,d.y))*0.06;
        gl_FragColor=c;
      }`);
    this.quadBuffer=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER,this.penQuad.byteLength,gl.DYNAMIC_DRAW);
    this.meshes=[];
    const add=(data,color,shine=40,specular=.1,map=false)=>{
      this.meshes.push({data,count:data.length/8,color,shine,specular,map});
    };
    const orange=[0.96,0.59,0.245], ivory=[0.94,0.90,0.79], charcoal=[0.10,0.113,0.12];
    // A true six-facet barrel, with cylindrical fittings and a stainless nib.
    add(this.lathe([[0,.65],[1.4,1.05],[3.0,1.0]],16),[.23,.26,.28],100,.3);
    add(this.lathe([[2.7,1.13],[13.5,1.3],[14.7,1.7]],24),[.66,.71,.74],130,.65);
    add(this.lathe([[13,3.5],[14,5.0],[22.5,5.3],[24,5.0]],32),charcoal,80,.15);
    add(this.lathe([[23.5,5.7],[26,7.2],[32,7.8],[43,10.7],[54,14.6],[62,15.1]],40),[.085,.097,.10],64,.11);
    add(this.lathe([[21.4,5.38],[22.4,5.4]],32),[.23,.25,.25],120,.2);
    add(this.lathe([[57.4,15.05],[60.6,15.2],[62,14.9]],40),[.13,.14,.14],85,.1);
    add(this.lathe([[61,14.4],[69,17.5],[382,17.5],[388,16.7]],6,true),orange,56,.095);
    // The fine cream rails are geometry, so they catch the light on their edges.
    const rails=[];
    for(let i=0;i<6;i++){
      const a=i*Math.PI/3;
      rails.push(...this.lathe([[70,.64],[381,.64]],10,false,[Math.cos(a)*17.55,Math.sin(a)*17.55]));
    }
    add(rails,ivory,75,.14);
    add(this.lathe([[386,16.7],[389,16.8],[392,16.0]],6,true),[.75,.40,.14],45,.08);
    add(this.lathe([[392,15.9],[395,15.9]],6,true),[.13,.145,.15],75,.14);
    add(this.lathe([[395,15.9],[399,15.9],[403,12.6],[404,0]],6,true),orange,55,.13);
    // Subtle molded rear collar.
    add(this.lathe([[380,17.58],[381,17.58]],6,true),[.87,.49,.19],55,.07);
    const z=17.5*Math.sin(Math.PI/3)+.10;
    const label=[
      107,-6.0,z,0,0,1,0,0, 325,-6.0,z,0,0,1,1,0, 325,6.0,z,0,0,1,1,1,
      107,-6.0,z,0,0,1,0,0, 325,6.0,z,0,0,1,1,1, 107,6.0,z,0,0,1,0,1
    ];
    add(label,[.15,.16,.15],32,.015,true);
    // One immutable VBO keeps all geometry/attribute bindings stable per pass.
    const packed=new Float32Array(this.meshes.reduce((n,m)=>n+m.data.length,0));
    let offset=0;
    for(const mesh of this.meshes){mesh.first=offset/8;packed.set(mesh.data,offset);offset+=mesh.data.length;delete mesh.data;}
    this.meshBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.meshBuffer);gl.bufferData(gl.ARRAY_BUFFER,packed,gl.STATIC_DRAW);
    this.labelTexture=this.makeLabel();
    this.fbo=gl.createFramebuffer(); this.penTexture=gl.createTexture(); this.depth=gl.createRenderbuffer();
    this.cacheLocations(this.meshProgram,['uViewport','uOrigin','uTilt','uRoll','uAngle','uLift','uColor','uShine','uSpecular','uUseTexture','uMap'],['aPosition','aNormal','aUV']);
    this.cacheLocations(this.shadowProgram,['uViewport','uStart','uEnd','uContact','uHeight','uScale'],['aPosition']);
    this.cacheLocations(this.compositeProgram,['uViewport','uTexel','uHeight','uMap'],['aPosition','aUV']);
    gl.useProgram(this.meshProgram);
    gl.uniform2f(this.meshProgram.uniforms.uViewport,this.texWidth,this.texHeight);
    gl.uniform2fv(this.meshProgram.uniforms.uOrigin,this.origin);gl.uniform1i(this.meshProgram.uniforms.uMap,0);
    gl.useProgram(this.compositeProgram);
    gl.uniform2f(this.compositeProgram.uniforms.uTexel,1/this.texWidth,1/this.texHeight);gl.uniform1i(this.compositeProgram.uniforms.uMap,0);
    gl.disable(gl.CULL_FACE);gl.enable(gl.BLEND);gl.clearColor(0,0,0,0);
    // Allocate on the first resize/render, at the final requested DPR.

  }

  program(vertexSource,fragmentSource){
    const gl=this.gl;
    const shader=(type,source)=>{const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s;};
    const p=gl.createProgram();const vs=shader(gl.VERTEX_SHADER,vertexSource),fs=shader(gl.FRAGMENT_SHADER,fragmentSource);
    gl.attachShader(p,vs);gl.attachShader(p,fs);gl.linkProgram(p);gl.deleteShader(vs);gl.deleteShader(fs);
    if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
    p.uniforms={};p.attributes={};return p;
  }
  cacheLocations(p,uniforms,attributes){
    for(const name of uniforms)p.uniforms[name]=this.gl.getUniformLocation(p,name);
    for(const name of attributes)p.attributes[name]=this.gl.getAttribLocation(p,name);
  }

  lathe(profile,n,flat=false,offset=[0,0]){
    const data=[];
    for(let k=0;k<profile.length-1;k++){
      const [x0,r0]=profile[k],[x1,r1]=profile[k+1];
      for(let i=0;i<n;i++){
        const a=i*Math.PI*2/n,b=(i+1)*Math.PI*2/n;
        const slope=-(r1-r0)/Math.max(.001,x1-x0);
        const point=(x,r,t)=>[x,Math.cos(t)*r+offset[0],Math.sin(t)*r+offset[1]];
        const normal=t=>{const q=[slope*(flat?Math.cos(Math.PI/n):1),Math.cos(t),Math.sin(t)],l=Math.hypot(...q);return q.map(v=>v/l);};
        const pa=point(x0,r0,a),pb=point(x1,r1,a),pc=point(x1,r1,b),pd=point(x0,r0,b);
        const na=normal(flat?(a+b)/2:a),nb=normal(flat?(a+b)/2:b);
        for(const [p,norm] of [[pa,na],[pc,nb],[pb,na],[pa,na],[pd,nb],[pc,nb]]) data.push(...p,...norm,0,0);
      }
    }
    return data;
  }

  makeLabel(){
    const gl=this.gl,c=document.createElement('canvas');c.width=1024;c.height=80;
    const ctx=c.getContext('2d');ctx.fillStyle='#363526';ctx.textBaseline='middle';
    ctx.font='600 57px Arial, sans-serif';
    let px=24;for(const letter of 'PENNA'){ctx.fillText(letter,px,39);px+=ctx.measureText(letter).width+10;}
    ctx.fillStyle='#52442b';ctx.font='400 25px Arial, sans-serif';ctx.fillText('fine liner',395,28);
    ctx.font='500 16px Arial, sans-serif';ctx.fillText('WATER-BASED INK',397,59);
    ctx.font='400 47px Georgia, serif';ctx.fillText('0.4',650,40);
    ctx.strokeStyle='#665238';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(785,16);ctx.lineTo(785,64);ctx.stroke();
    ctx.font='400 20px Arial, sans-serif';ctx.fillText('MADE FOR',815,28);ctx.fillText('SLOW THOUGHTS',815,55);
    const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c);return texture;
  }

  allocateTarget(){
    const gl=this.gl,w=Math.round(this.texWidth*this.dpr),h=Math.round(this.texHeight*this.dpr);
    if(w===this.targetWidth&&h===this.targetHeight)return;
    gl.bindTexture(gl.TEXTURE_2D,this.penTexture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    gl.bindRenderbuffer(gl.RENDERBUFFER,this.depth);gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,w,h);
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.fbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.penTexture,0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,this.depth);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Incomplete pen framebuffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    this.targetWidth=w;this.targetHeight=h;this.meshValid=false;
  }

  resize(width,height,dpr=window.devicePixelRatio||1){
    this.width=width;this.height=height;this.dpr=Math.min(3,Math.max(1,dpr));
    // A viewport resize never allocates a viewport-sized pen bitmap. The
    // bounded surface grows only when its contents or device scale require it.
    if(this.gl&&!this.failed)this.allocateTarget();
  }

  prepareSurface(x,y,height,angle,scale){
    const cos=Math.cos(angle),sin=Math.sin(angle),tilt=.32+height*.095;
    const liftX=-height*4*scale,liftY=-height*19*scale;
    const startX=height*12*scale,startY=height*15*scale;
    const endX=(385*Math.cos(tilt)*cos+46+height*17)*scale;
    const endY=(385*Math.cos(tilt)*sin+83+height*27)*scale;
    const spread=54*scale;
    const sx0=Math.min(startX,endX)-spread,sy0=Math.min(startY,endY)-spread;
    const sx1=Math.max(startX,endX)+spread,sy1=Math.max(startY,endY)+spread;
    let minX=sx0,minY=sy0,maxX=sx1,maxY=sy1;
    for(let i=0;i<8;i+=2){
      const a=this.localCorners[i]*scale,b=this.localCorners[i+1]*scale;
      const px=liftX+a*cos-b*sin,py=liftY+a*sin+b*cos;
      this.corners[i]=px;this.corners[i+1]=py;
      minX=Math.min(minX,px);minY=Math.min(minY,py);maxX=Math.max(maxX,px);maxY=Math.max(maxY,py);
    }
    if(this.fallback){
      // Include the Canvas fallback's filtered ellipse, whose silhouette is
      // slightly different from the WebGL area-light projection.
      const a=angle+.15,c=Math.cos(a),s=Math.sin(a),blur=(7+height*10)*3;
      const cx=height*10+210*c*scale,cy=20+height*15+210*s*scale;
      const rx=Math.hypot(205*c,15*s)*scale+blur,ry=Math.hypot(205*s,15*c)*scale+blur;
      minX=Math.min(minX,cx-rx);minY=Math.min(minY,cy-ry);maxX=Math.max(maxX,cx+rx);maxY=Math.max(maxY,cy+ry);
    }
    // Snap the overlay's origin to device pixels, retaining the nib's exact
    // fractional position inside it. This avoids compositor resampling blur.
    const left=Math.floor((x+minX-2)*this.dpr)/this.dpr;
    const top=Math.floor((y+minY-2)*this.dpr)/this.dpr;
    const requiredW=Math.ceil((x+maxX+2)*this.dpr)/this.dpr-left;
    const requiredH=Math.ceil((y+maxY+2)*this.dpr)/this.dpr-top;
    const reset=this.surfaceDpr!==this.dpr||this.surfaceScale!==scale;
    const width=Math.max(reset?0:this.surfaceWidth,Math.ceil(requiredW/64)*64);
    const heightCSS=Math.max(reset?0:this.surfaceHeight,Math.ceil(requiredH/64)*64);
    const pixelsW=Math.ceil(width*this.dpr),pixelsH=Math.ceil(heightCSS*this.dpr);
    if(this.canvas.width!==pixelsW||this.canvas.height!==pixelsH||reset){
      if(this.canvas.width!==pixelsW)this.canvas.width=pixelsW;
      if(this.canvas.height!==pixelsH)this.canvas.height=pixelsH;
      this.surfaceWidth=pixelsW/this.dpr;this.surfaceHeight=pixelsH/this.dpr;
      this.canvas.style.width=this.surfaceWidth+'px';this.canvas.style.height=this.surfaceHeight+'px';
      this.surfaceDpr=this.dpr;this.surfaceScale=scale;
    }
    if(left!==this.offsetX||top!==this.offsetY){
      this.canvas.style.transform=`translate3d(${left}px,${top}px,0)`;
      this.offsetX=left;this.offsetY=top;
    }
    const f=this.frame;
    f.x=x-left;f.y=y-top;f.tilt=tilt;f.startX=startX+f.x;f.startY=startY+f.y;f.endX=endX+f.x;f.endY=endY+f.y;
    f.shadowLeft=sx0+f.x;f.shadowTop=sy0+f.y;f.shadowRight=sx1+f.x;f.shadowBottom=sy1+f.y;
    f.minX=minX+f.x;f.minY=minY+f.y;f.maxX=maxX+f.x;f.maxY=maxY+f.y;
    return f;
  }

  render({x,y,height=0,angle=-.40,time=0,inkColor='#243c68',scale=1}={}){
    height=Math.max(0,Math.min(1,height));
    const f=this.prepareSurface(x,y,height,angle,scale);
    if(this.fallback){this.renderFallback({x:f.x,y:f.y,height,angle,scale});return;}
    if(this.failed)return;
    const gl=this.gl,roll=-.09+Math.sin(time*.66)*.012+height*.055;
    this.allocateTarget();
    // Translation does not change geometry, lighting or focus. Retain the
    // offscreen pen whenever those inputs have not changed.
    if(!this.meshValid||height!==this.meshHeight||angle!==this.meshAngle||roll!==this.meshRoll){
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.fbo);gl.viewport(0,0,this.targetWidth,this.targetHeight);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.enable(gl.DEPTH_TEST);
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      const p=this.meshProgram,u=p.uniforms,a=p.attributes;gl.useProgram(p);
      gl.uniform1f(u.uTilt,f.tilt);gl.uniform1f(u.uRoll,roll);gl.uniform1f(u.uAngle,angle);gl.uniform1f(u.uLift,height*24);
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.labelTexture);
      gl.bindBuffer(gl.ARRAY_BUFFER,this.meshBuffer);
      gl.enableVertexAttribArray(a.aPosition);gl.vertexAttribPointer(a.aPosition,3,gl.FLOAT,false,32,0);
      gl.enableVertexAttribArray(a.aNormal);gl.vertexAttribPointer(a.aNormal,3,gl.FLOAT,false,32,12);
      gl.enableVertexAttribArray(a.aUV);gl.vertexAttribPointer(a.aUV,2,gl.FLOAT,false,32,24);
      for(const mesh of this.meshes){
        gl.uniform3fv(u.uColor,mesh.color);gl.uniform1f(u.uShine,mesh.shine);gl.uniform1f(u.uSpecular,mesh.specular);gl.uniform1f(u.uUseTexture,mesh.map?1:0);
        gl.drawArrays(gl.TRIANGLES,mesh.first,mesh.count);
      }
      gl.disableVertexAttribArray(a.aPosition);gl.disableVertexAttribArray(a.aNormal);gl.disableVertexAttribArray(a.aUV);
      this.meshHeight=height;this.meshAngle=angle;this.meshRoll=roll;this.meshValid=true;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,this.canvas.width,this.canvas.height);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    const sp=this.shadowProgram,su=sp.uniforms;gl.useProgram(sp);gl.uniform2f(su.uViewport,this.surfaceWidth,this.surfaceHeight);
    gl.uniform2f(su.uStart,f.startX,f.startY);gl.uniform2f(su.uEnd,f.endX,f.endY);gl.uniform2f(su.uContact,f.x,f.y);gl.uniform1f(su.uHeight,height);gl.uniform1f(su.uScale,scale);
    const sq=this.shadowQuad,x0=f.shadowLeft,y0=f.shadowTop,x1=f.shadowRight,y1=f.shadowBottom;
    sq[0]=x0;sq[1]=y0;sq[2]=x1;sq[3]=y0;sq[4]=x1;sq[5]=y1;sq[6]=x0;sq[7]=y0;sq[8]=x1;sq[9]=y1;sq[10]=x0;sq[11]=y1;
    this.drawQuad(sp,sq,false);
    const cp=this.compositeProgram,cu=cp.uniforms;gl.useProgram(cp);gl.uniform2f(cu.uViewport,this.surfaceWidth,this.surfaceHeight);gl.uniform1f(cu.uHeight,height);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.penTexture);
    const q=this.penQuad,c=this.corners;
    q[0]=c[0]+f.x;q[1]=c[1]+f.y;q[2]=0;q[3]=1;
    q[4]=c[2]+f.x;q[5]=c[3]+f.y;q[6]=1;q[7]=1;
    q[8]=c[4]+f.x;q[9]=c[5]+f.y;q[10]=1;q[11]=0;
    q[12]=q[0];q[13]=q[1];q[14]=0;q[15]=1;
    q[16]=q[8];q[17]=q[9];q[18]=1;q[19]=0;
    q[20]=c[6]+f.x;q[21]=c[7]+f.y;q[22]=0;q[23]=0;
    this.drawQuad(cp,q,true);
  }

  drawQuad(p,data,uv){
    const gl=this.gl;gl.bindBuffer(gl.ARRAY_BUFFER,this.quadBuffer);gl.bufferSubData(gl.ARRAY_BUFFER,0,data);
    const a=p.attributes;gl.enableVertexAttribArray(a.aPosition);gl.vertexAttribPointer(a.aPosition,2,gl.FLOAT,false,uv?16:8,0);
    if(uv){gl.enableVertexAttribArray(a.aUV);gl.vertexAttribPointer(a.aUV,2,gl.FLOAT,false,16,8);}
    gl.drawArrays(gl.TRIANGLES,0,6);gl.disableVertexAttribArray(a.aPosition);if(uv)gl.disableVertexAttribArray(a.aUV);
  }

  renderFallback({x,y,height,angle,scale}){
    const c=this.fallback;c.setTransform(this.dpr,0,0,this.dpr,0,0);c.clearRect(0,0,this.surfaceWidth,this.surfaceHeight);
    c.save();c.translate(x+height*10,y+20+height*15);c.rotate(angle+.15);c.scale(scale,scale);c.filter=`blur(${7+height*10}px)`;c.fillStyle='rgba(54,60,62,.19)';c.beginPath();c.ellipse(210,0,205,15,0,0,Math.PI*2);c.fill();c.restore();
    c.save();c.translate(x-height*4,y-height*19);c.rotate(angle);c.scale(scale,scale);
    c.fillStyle='#a7afb3';c.fillRect(1,-1.2,15,2.4);c.fillStyle='#24292b';c.beginPath();c.moveTo(14,-4);c.lineTo(60,-15);c.lineTo(68,-15);c.lineTo(68,15);c.lineTo(60,15);c.lineTo(14,4);c.closePath();c.fill();
    const g=c.createLinearGradient(0,-18,0,18);g.addColorStop(0,'#f9bd70');g.addColorStop(.27,'#e9a14f');g.addColorStop(.28,'#fff2cd');g.addColorStop(.32,'#f4a755');g.addColorStop(.74,'#ee9f49');g.addColorStop(.75,'#f6e8c7');g.addColorStop(.79,'#c67e34');g.addColorStop(1,'#d18b43');
    c.fillStyle=g;c.beginPath();c.moveTo(62,-14);c.lineTo(70,-18);c.lineTo(397,-18);c.lineTo(405,-12);c.lineTo(405,12);c.lineTo(397,18);c.lineTo(70,18);c.lineTo(62,14);c.closePath();c.fill();c.fillStyle='#443e2d';c.font='600 10px Arial';c.fillText('P E N N A',109,3);c.font='8px Arial';c.fillText('fine liner    0.4',193,3);c.restore();
  }

  dispose(){
    const gl=this.gl;if(!gl||this.failed)return;
    gl.deleteBuffer(this.meshBuffer);gl.deleteBuffer(this.quadBuffer);
    for(const p of [this.meshProgram,this.shadowProgram,this.compositeProgram])gl.deleteProgram(p);
    gl.deleteTexture(this.labelTexture);gl.deleteTexture(this.penTexture);gl.deleteRenderbuffer(this.depth);gl.deleteFramebuffer(this.fbo);
  }
}
