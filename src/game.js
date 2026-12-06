import * as THREE from 'three';
import * as net from './net/mp.js';

// Game body moved verbatim from the single-file artifact (Oct 31 2026 build).
// TODO: split into modules (see docs/MULTIPLAYER.md, milestone 0).
export function runGame(){
if(!THREE){ document.getElementById('ovBody').textContent='The 3D engine failed to load. Check your connection and reload the page.'; document.getElementById('startBtn').hidden=true; return; }

/* ---------- helpers ---------- */
const PI=Math.PI, TAU=PI*2;
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const wrap=a=>{a=(a+PI)%TAU; if(a<0)a+=TAU; return a-PI;};
const rand=(a,b)=>a+Math.random()*(b-a);
const $=id=>document.getElementById(id);
function mulberry(s){return function(){s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
function hash3(x,y,z){const n=Math.sin(x*12.9898+y*78.233+z*37.719)*43758.5453;return n-Math.floor(n);}

/* ---------- renderer / scene ---------- */
const canvas=$('sea');
const MOBILE=Math.min(innerWidth,innerHeight)<700;
const renderer=new THREE.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,MOBILE?1.75:2));
renderer.shadowMap.enabled=true; renderer.shadowMap.type=THREE.PCFSoftShadowMap;
const scene=new THREE.Scene();
const PAL={zen:new THREE.Color(0x2a78bd),hor:new THREE.Color(0xcde3e8),sun:new THREE.Color(0xfff0d2),
  deep:new THREE.Color(0x06384f),mid:new THREE.Color(0x0f6b84),shallow:new THREE.Color(0x3ccabf),foam:new THREE.Color(0xf4fbfb)};
const FOG_NEAR=190, FOG_FAR=720;
scene.background=PAL.hor;
scene.fog=new THREE.Fog(PAL.hor.getHex(),FOG_NEAR,FOG_FAR);
const camera=new THREE.PerspectiveCamera(60,1,0.5,4000);
const SUN_DIR=new THREE.Vector3(0.55,0.58,0.6).normalize();
const hemi=new THREE.HemisphereLight(0xd8edf5,0x2b6262,0.62); scene.add(hemi);
const sun=new THREE.DirectionalLight(0xffe6c2,1.05);
sun.castShadow=true; sun.shadow.mapSize.set(MOBILE?1024:2048,MOBILE?1024:2048);
{ const sc=sun.shadow.camera; sc.left=-60; sc.right=60; sc.top=60; sc.bottom=-60; sc.near=1; sc.far=360; }
sun.shadow.bias=-0.0006; sun.shadow.normalBias=0.05;
scene.add(sun); scene.add(sun.target);
const flashLight=new THREE.PointLight(0xffa64a,0,40,2); scene.add(flashLight);

function resize(){
  const w=innerWidth,h=innerHeight;
  renderer.setSize(w,h,false);
  camera.aspect=w/h; camera.fov=w<h?74:58; camera.updateProjectionMatrix();
}
// iOS often reports the old size during the rotation itself, so check again once it settles.
let lastW=0,lastH=0;
function fit(){ scrollTo(0,0); if(innerWidth!==lastW||innerHeight!==lastH){ lastW=innerWidth; lastH=innerHeight; resize(); } }
function refit(){ fit(); for(const ms of [100,300,700]) setTimeout(fit,ms); }
addEventListener('resize',refit); addEventListener('orientationchange',refit);
if(window.visualViewport) visualViewport.addEventListener('resize',refit);
if(screen.orientation&&screen.orientation.addEventListener) screen.orientation.addEventListener('change',refit);
setInterval(fit,1000); // cheap safety net for missed events
resize();

/* ---------- sky ---------- */
const sky=new THREE.Mesh(new THREE.SphereGeometry(1600,32,16),new THREE.ShaderMaterial({
  side:THREE.BackSide,depthWrite:false,fog:false,
  uniforms:{uZen:{value:PAL.zen},uHor:{value:PAL.hor},uSun:{value:SUN_DIR},uSunCol:{value:PAL.sun}},
  vertexShader:`varying vec3 vDir; void main(){ vDir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader:`uniform vec3 uZen,uHor,uSun,uSunCol; varying vec3 vDir;
    void main(){ vec3 d=normalize(vDir); float y=d.y;
      vec3 c=mix(uHor,uZen,pow(clamp(y,0.0,1.0),0.55));
      float s=max(dot(d,uSun),0.0);
      c+=uSunCol*(pow(s,5.0)*0.16+pow(s,48.0)*0.32)+vec3(1.0,0.97,0.88)*smoothstep(0.9986,0.9994,s)*1.2;
      c=mix(uHor,c,smoothstep(-0.01,0.07,y));
      gl_FragColor=vec4(c,1.0); }`
}));
sky.renderOrder=-10; sky.frustumCulled=false; scene.add(sky);

/* ---------- ocean ---------- */
// wave set shared by the CPU (ship bobbing, particles) and the GPU (water surface)
const WAVES=[[.55,.045,0,1.1],[.42,0,.06,-.9],[.24,.11,.11,1.7],[.12,.21,-.21,-2.3],[.25,.012,.016,.55]];
let AMP=1;
function waveH(x,z,t){ let h=0; for(let i=0;i<WAVES.length;i++){ const w=WAVES[i]; h+=w[0]*Math.sin(w[1]*x+w[2]*z+w[3]*t); } return h*AMP; }
const glf=v=>{ let s=String(v); if(!/[.e]/.test(s)) s+='.0'; return s; };
const GL_H=WAVES.map(w=>`${glf(w[0])}*sin(${glf(w[1])}*p.x+${glf(w[2])}*p.y+${glf(w[3])}*t)`).join('+');
const GL_D=WAVES.map(w=>`${glf(w[0])}*cos(${glf(w[1])}*p.x+${glf(w[2])}*p.y+${glf(w[3])}*t)*vec2(${glf(w[1])},${glf(w[2])})`).join('+');
function oceanGeo(N,s0,k){
  const n=2*N+1, pos=new Float32Array(n*n*3), idx=[];
  const c=i=>Math.sign(i)*(Math.abs(i)*s0+i*i*k);
  for(let j=0;j<n;j++) for(let i=0;i<n;i++){ const o=(j*n+i)*3; pos[o]=c(i-N); pos[o+2]=c(j-N); }
  for(let j=0;j<n-1;j++) for(let i=0;i<n-1;i++){ const a=j*n+i,b=a+1,cc=a+n,d=cc+1; idx.push(a,cc,b,b,cc,d); }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(pos,3)); g.setIndex(idx); return g;
}
const OCEAN_STEP=2.4;
const oceanMat=new THREE.ShaderMaterial({
  uniforms:{uTime:{value:0},uAmp:{value:1},uSun:{value:SUN_DIR},uSunCol:{value:PAL.sun},uZen:{value:PAL.zen},uHor:{value:PAL.hor},
    uDeep:{value:PAL.deep},uMid:{value:PAL.mid},uShallow:{value:PAL.shallow},uFoam:{value:PAL.foam},
    uFogNear:{value:FOG_NEAR},uFogFar:{value:FOG_FAR},
    uIsl:{value:Array.from({length:16},()=>new THREE.Vector3(1e5,1e5,0))},uIslN:{value:0}},
  vertexShader:`uniform float uTime,uAmp; varying vec3 vW; varying float vH;
    float waveH(vec2 p,float t){ return ${GL_H}; }
    void main(){ vec4 w=modelMatrix*vec4(position,1.0); float h=waveH(w.xz,uTime)*uAmp; w.y+=h; vW=w.xyz; vH=h; gl_Position=projectionMatrix*viewMatrix*w; }`,
  fragmentShader:`uniform float uTime,uAmp,uFogNear,uFogFar; uniform vec3 uSun,uSunCol,uZen,uHor,uDeep,uMid,uShallow,uFoam;
    uniform vec3 uIsl[16]; uniform int uIslN; varying vec3 vW; varying float vH;
    vec2 waveD(vec2 p,float t){ return ${GL_D}; }
    float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
    float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f);
      return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x),f.y); }
    void main(){
      vec3 tc=cameraPosition-vW; float dist=length(tc); vec3 V=tc/dist;
      vec2 p=vW.xz; float t=uTime;
      vec2 d=waveD(p,t)*uAmp;
      float near=1.0-smoothstep(40.0,260.0,dist);
      vec2 r=vec2(0.0);
      r+=vec2(0.8,0.6)*cos(dot(p,vec2(0.8,0.6))*0.85+t*2.0)*0.075;
      r+=vec2(-0.55,0.83)*cos(dot(p,vec2(-0.55,0.83))*1.37+t*2.6)*0.06;
      r+=vec2(0.96,-0.28)*cos(dot(p,vec2(0.96,-0.28))*2.21-t*3.0)*0.045;
      r+=vec2(-0.2,-0.98)*cos(dot(p,vec2(-0.2,-0.98))*3.53+t*3.7)*0.035;
      d+=r*(0.25+0.75*near);
      vec3 N=normalize(vec3(-d.x,1.0,-d.y));
      float shallow=0.0, surf=0.0;
      for(int i=0;i<16;i++){ if(i>=uIslN) break;
        vec3 is=uIsl[i]; float e=length(p-is.xy)-is.z;
        shallow=max(shallow,1.0-smoothstep(-2.0,44.0,e));
        float band=smoothstep(0.55,0.95,0.5+0.5*sin(e*1.25-t*1.8));
        surf=max(surf,(1.0-smoothstep(0.0,8.0,e))*band*0.75);
        surf=max(surf,1.0-smoothstep(-0.5,2.5,e));
      }
      float facing=clamp(dot(N,V),0.0,1.0);
      float fres=0.02+0.98*pow(1.0-facing,5.0);
      vec3 R=reflect(-V,N); R.y=abs(R.y);
      vec3 sky=mix(uHor*0.9,uZen,pow(clamp(R.y,0.0,1.0),0.4));
      float sd=max(dot(R,uSun),0.0);
      float spec=pow(sd,500.0)*6.0+pow(sd,60.0)*0.3;
      float crest=clamp(vH*0.42+0.5,0.0,1.2);
      vec3 body=mix(uDeep,uMid,0.2+0.55*crest);
      float sss=pow(clamp(dot(V,-uSun)*0.5+0.5,0.0,1.0),3.0)*smoothstep(0.55,1.05,crest);
      body+=uShallow*sss*0.3;
      body=mix(body,uShallow,shallow*0.8);
      vec3 col=mix(body,sky,fres*0.72);
      col*=0.84+0.24*max(dot(N,uSun),0.0);
      col+=uSunCol*spec;
      float fn=noise(p*0.25+vec2(t*0.15,t*0.1))*0.6+noise(p*0.9-vec2(t*0.3,0.0))*0.4;
      float fn2=noise(p*2.3+vec2(t*0.5,-t*0.2));
      float foam=smoothstep(0.97,1.12,crest+fn*0.18)*smoothstep(0.35,0.75,fn2)*0.5*near;
      foam=max(foam,surf*(0.5+0.5*fn));
      col=mix(col,uFoam,clamp(foam,0.0,1.0));
      col=mix(col,uHor,smoothstep(uFogNear,uFogFar,dist));
      gl_FragColor=vec4(col,1.0);
    }`
});
const ocean=new THREE.Mesh(oceanGeo(90,OCEAN_STEP,0.165),oceanMat);
ocean.frustumCulled=false; scene.add(ocean);
function updateOcean(t,px,pz){
  ocean.position.set(Math.round(px/OCEAN_STEP)*OCEAN_STEP,0,Math.round(pz/OCEAN_STEP)*OCEAN_STEP);
  oceanMat.uniforms.uTime.value=t;
}

/* ---------- textures ---------- */
function cvs(w,h){ const c=document.createElement('canvas'); c.width=w; c.height=h||w; return [c,c.getContext('2d')]; }
function blobTex(kind){
  const [c,x]=cvs(64);
  if(kind==='smoke'){
    for(let i=0;i<9;i++){ const px=18+Math.random()*28, py=18+Math.random()*28, r=12+Math.random()*12;
      const g=x.createRadialGradient(px,py,0,px,py,r); g.addColorStop(0,'rgba(255,255,255,0.55)'); g.addColorStop(1,'rgba(255,255,255,0)');
      x.fillStyle=g; x.fillRect(0,0,64,64); }
  }else if(kind==='fire'){
    const g=x.createRadialGradient(32,32,0,32,32,32); g.addColorStop(0,'rgba(255,250,220,1)'); g.addColorStop(0.3,'rgba(255,190,90,0.9)'); g.addColorStop(1,'rgba(255,90,20,0)');
    x.fillStyle=g; x.fillRect(0,0,64,64);
  }else if(kind==='spray'){
    const g=x.createRadialGradient(32,32,0,32,32,32); g.addColorStop(0,'rgba(255,255,255,1)'); g.addColorStop(0.4,'rgba(255,255,255,0.6)'); g.addColorStop(1,'rgba(255,255,255,0)');
    x.fillStyle=g; x.fillRect(0,0,64,64);
  }else{ // foam patch
    for(let i=0;i<70;i++){ const a=Math.random()*TAU, d=Math.pow(Math.random(),0.7)*26, px=32+Math.cos(a)*d, py=32+Math.sin(a)*d, r=2+Math.random()*5;
      x.fillStyle=`rgba(255,255,255,${0.25+Math.random()*0.5*(1-d/28)})`; x.beginPath(); x.arc(px,py,r,0,TAU); x.fill(); }
  }
  return new THREE.CanvasTexture(c);
}
const TEX={smoke:blobTex('smoke'),fire:blobTex('fire'),spray:blobTex('spray'),foam:blobTex('foam')};
function cloudTex(){
  const [c,x]=cvs(128);
  for(let i=0;i<16;i++){ const px=26+Math.random()*76, py=46+Math.random()*34, r=16+Math.random()*24;
    const g=x.createRadialGradient(px,py,0,px,py,r); g.addColorStop(0,'rgba(255,255,255,0.95)'); g.addColorStop(0.6,'rgba(255,255,255,0.6)'); g.addColorStop(1,'rgba(255,255,255,0)');
    x.fillStyle=g; x.fillRect(0,0,128,128); }
  x.globalCompositeOperation='source-atop';
  const gr=x.createLinearGradient(0,30,0,110); gr.addColorStop(0,'rgba(0,0,0,0)'); gr.addColorStop(1,'rgba(80,105,130,0.4)');
  x.fillStyle=gr; x.fillRect(0,0,128,128);
  return new THREE.CanvasTexture(c);
}
function plankTex(){
  const [c,x]=cvs(64,128);
  for(let i=0;i<8;i++){ const v=225+Math.floor(Math.random()*30); x.fillStyle=`rgb(${v},${v-14},${v-30})`; x.fillRect(i*8,0,8,128);
    x.fillStyle='rgba(60,40,20,0.45)'; x.fillRect(i*8,0,1,128);
    const j=Math.random()*128; x.fillRect(i*8,j,8,1); }
  for(let i=0;i<300;i++){ x.fillStyle=`rgba(90,60,30,${Math.random()*0.08})`; x.fillRect(Math.random()*64,Math.random()*128,1,4+Math.random()*10); }
  const t=new THREE.CanvasTexture(c); t.wrapS=t.wrapT=THREE.RepeatWrapping; return t;
}
const PLANK=plankTex();
function drawSkull(x,cx,cy,s,col,bg){
  x.strokeStyle=col; x.lineWidth=7*s; x.lineCap='round';
  x.beginPath(); x.moveTo(cx-22*s,cy+16*s); x.lineTo(cx+22*s,cy+40*s); x.moveTo(cx+22*s,cy+16*s); x.lineTo(cx-22*s,cy+40*s); x.stroke();
  x.fillStyle=col; x.beginPath(); x.arc(cx,cy,17*s,0,TAU); x.fill(); x.fillRect(cx-9*s,cy+8*s,18*s,12*s);
  x.fillStyle=bg; x.beginPath(); x.arc(cx-7*s,cy-1*s,4.5*s,0,TAU); x.arc(cx+7*s,cy-1*s,4.5*s,0,TAU); x.fill();
  x.fillRect(cx-5*s,cy+13*s,2*s,6*s); x.fillRect(cx-1*s,cy+13*s,2*s,6*s); x.fillRect(cx+3*s,cy+13*s,2*s,6*s);
}
function sailTex(kind,emblem){
  const [c,x]=cvs(128);
  const dark=kind==='player';
  x.fillStyle={player:'#2d2622',navy:'#f3eee2',merchant:'#dccaa2',galleon:'#efe6cf',ally:'#e4dcc6'}[kind]; x.fillRect(0,0,128,128);
  for(let i=0;i<500;i++){ x.fillStyle=dark?`rgba(255,235,210,${Math.random()*0.05})`:`rgba(90,70,40,${Math.random()*0.06})`; x.fillRect(Math.random()*128,Math.random()*128,2+Math.random()*7,1+Math.random()*3); }
  x.strokeStyle=dark?'rgba(0,0,0,0.4)':'rgba(90,70,40,0.22)'; x.lineWidth=1.3;
  for(let i=1;i<8;i++){ x.beginPath(); x.moveTo(i*16,0); x.lineTo(i*16,128); x.stroke(); }
  x.fillStyle=dark?'rgba(255,235,210,0.07)':'rgba(90,70,40,0.12)'; x.fillRect(0,20,128,3); x.fillRect(0,34,128,3);
  if(emblem==='skull') drawSkull(x,64,58,1.5,'#e8dcc0','#2d2622');
  if(emblem==='cross'){ x.fillStyle='rgba(44,79,138,0.55)'; x.fillRect(54,0,20,128); x.fillRect(0,54,128,20); }
  if(emblem==='burgundy'){ x.strokeStyle='rgba(175,35,30,0.75)'; x.lineWidth=12; x.lineCap='round'; x.beginPath(); x.moveTo(26,26); x.lineTo(102,102); x.moveTo(102,26); x.lineTo(26,102); x.stroke(); }
  if(emblem==='band'){ x.fillStyle='rgba(154,59,42,0.45)'; x.fillRect(0,86,128,18); }
  x.strokeStyle=dark?'rgba(0,0,0,0.55)':'rgba(70,50,25,0.4)'; x.lineWidth=5; x.strokeRect(0,0,128,128);
  const t=new THREE.CanvasTexture(c); t.anisotropy=4; return t;
}

/* ---------- islands & clouds ---------- */
const islands=[], clouds=[];
const lam=(c)=>new THREE.MeshPhongMaterial({shininess:6,specular:0x0b0b0b,color:c,flatShading:true});
const LAND=new THREE.MeshPhongMaterial({vertexColors:true,flatShading:true,shininess:4,specular:0x080808});
const M={trunk:lam(0x7a5a38),frond:lam(0x2f7a3a),frond2:lam(0x3d8c3c),rock:lam(0x7c7468)};
function jitter(geo,amt,seed){
  const p=geo.attributes.position;
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const k=(hash3(Math.round(x*100)+seed,Math.round(y*100),Math.round(z*100))-0.5)*amt;
    p.setXYZ(i,x*(1+k),y*(1+k*0.6),z*(1+k));
  }
  return geo;
}
const _a=new THREE.Vector3(),_b=new THREE.Vector3(),_c=new THREE.Vector3(),_n=new THREE.Vector3(),_e=new THREE.Vector3();
function tint(geo,fn){
  const g=geo.index?geo.toNonIndexed():geo; const p=g.attributes.position, cols=new Float32Array(p.count*3);
  for(let i=0;i<p.count;i+=3){
    _a.fromBufferAttribute(p,i); _b.fromBufferAttribute(p,i+1); _c.fromBufferAttribute(p,i+2);
    _n.subVectors(_b,_a).cross(_e.subVectors(_c,_a)).normalize();
    const col=fn(Math.abs(_n.y),(_a.y+_b.y+_c.y)/3);
    for(let k=0;k<3;k++){ cols[(i+k)*3]=col.r; cols[(i+k)*3+1]=col.g; cols[(i+k)*3+2]=col.b; }
  }
  g.setAttribute('color',new THREE.BufferAttribute(cols,3)); g.computeVertexNormals(); return g;
}
const C=h=>new THREE.Color(h);
const GREENS=[C(0x3a7d44),C(0x46894a),C(0x33703c),C(0x4f9049),C(0x3f8446)], ROCKS=[C(0x8a8566),C(0x7a765c),C(0x958f72)];
const SANDS=[C(0xe6d29c),C(0xdcc690),C(0xeedcaa)], WETSAND=C(0xc6ae7c), SCRUB=C(0x9aa566);
const pick=a=>a[Math.floor(Math.random()*a.length)];
function makePalm(rng){
  const g=new THREE.Group();
  const h=4.6+rng()*2.2, bend=0.25+rng()*0.35;
  for(let k=0;k<3;k++){ const seg=new THREE.Mesh(new THREE.CylinderGeometry(0.2,0.3,h/3+0.1,5),M.trunk);
    seg.position.set(Math.sin(bend*k/3)*h*0.18*k,h/6+k*h/3,0); seg.rotation.z=-bend*k/3; g.add(seg); }
  const top=new THREE.Vector3(Math.sin(bend)*h*0.36,h,0);
  g.rotation.y=rng()*TAU;
  const fm=rng()<0.5?M.frond:M.frond2;
  for(let i=0;i<7;i++){
    const geo=new THREE.ConeGeometry(0.55,3.8,3); geo.translate(0,1.9,0); geo.scale(1,1,0.35);
    const f=new THREE.Mesh(geo,fm); f.rotation.z=PI/2+0.45+rng()*0.25;
    const holder=new THREE.Group(); holder.position.copy(top); holder.rotation.y=i/7*TAU+rng()*0.3;
    holder.add(f); g.add(holder);
  }
  return g;
}
function makeIsland(x,z,r,rng,seed){
  const g=new THREE.Group(); g.position.set(x,0.9,z);
  const sand=new THREE.Mesh(tint(jitter(new THREE.CylinderGeometry(r,r*1.16,5,20,2),0.07,seed),(ny,y)=>y<-1.6?WETSAND:pick(SANDS)),LAND);
  sand.position.y=-1.6; sand.receiveShadow=true; g.add(sand);
  const hg=jitter(new THREE.IcosahedronGeometry(r*0.72,1),0.35,seed+7); hg.scale(1,0.35+rng()*0.4,1);
  const hill=new THREE.Mesh(tint(hg,(ny,y)=>y<0.4?SCRUB:ny<0.5?pick(ROCKS):pick(GREENS)),LAND);
  hill.position.y=0.9; hill.receiveShadow=true; hill.castShadow=true; g.add(hill);
  if(r>28){
    const pg=jitter(new THREE.IcosahedronGeometry(r*0.36,1),0.4,seed+3); pg.scale(1,1.5+rng()*0.5,1);
    const peak=new THREE.Mesh(tint(pg,(ny,y)=>ny<0.55||y>r*0.4?pick(ROCKS):pick(GREENS)),LAND);
    const a=rng()*TAU; peak.position.set(Math.sin(a)*r*0.2,2,Math.cos(a)*r*0.2); peak.castShadow=peak.receiveShadow=true; g.add(peak);
  }
  const rocks=2+Math.floor(rng()*4);
  for(let i=0;i<rocks;i++){
    const rk=new THREE.Mesh(new THREE.DodecahedronGeometry(1.2+rng()*2.4,0),M.rock);
    const a=rng()*TAU; rk.position.set(Math.sin(a)*r*1.08,-0.6,Math.cos(a)*r*1.08); rk.rotation.set(rng()*3,rng()*3,0); rk.castShadow=true; g.add(rk);
  }
  const palms=[], np=4+Math.floor(rng()*6);
  for(let i=0;i<np;i++){
    const p=makePalm(rng); const a=rng()*TAU, d=r*(0.76+rng()*0.16);
    p.position.set(Math.sin(a)*d,0.7,Math.cos(a)*d); p.traverse(o=>{ if(o.isMesh) o.castShadow=true; }); g.add(p); palms.push({g:p,a});
  }
  scene.add(g); islands.push({x,z,r:r*1.1,r0:r,group:g,palms});
}
(function genWorld(){
  const rng=mulberry(1717);
  let tries=0;
  while(islands.length<14 && tries<500){
    tries++;
    const a=rng()*TAU, d=120+rng()*820, r=14+rng()*34;
    const x=Math.sin(a)*d, z=Math.cos(a)*d;
    if(islands.some(i=>Math.hypot(i.x-x,i.z-z)<i.r+r+70)) continue;
    makeIsland(x,z,r,rng,islands.length*31);
  }
  islands.forEach((is,i)=>oceanMat.uniforms.uIsl.value[i].set(is.x,is.z,is.r0*1.06));
  oceanMat.uniforms.uIslN.value=islands.length;
  const ctex=cloudTex();
  for(let i=0;i<18;i++){
    const c=new THREE.Group(); const n=3+Math.floor(rng()*4);
    for(let j=0;j<n;j++){
      const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:ctex,transparent:true,depthWrite:false,fog:true,opacity:0.92}));
      const s=50+rng()*60; sp.scale.set(s*1.6,s,1); sp.position.set(j*34-n*15+rng()*10,rng()*10,rng()*30); sp.material.rotation=(rng()-0.5)*0.2; c.add(sp);
    }
    const a=rng()*TAU,d=80+rng()*500; c.position.set(Math.sin(a)*d,120+rng()*50,Math.cos(a)*d);
    scene.add(c); clouds.push(c);
  }
})();

/* ---------- port towns ---------- */
const GOODS=[{id:'sugar',name:'Sugar',base:12},{id:'tobacco',name:'Tobacco',base:16},{id:'cloth',name:'Cloth',base:14},{id:'rum',name:'Rum',base:20},{id:'spices',name:'Spices',base:30},{id:'silver',name:'Silver',base:45}];
const GOOD=Object.fromEntries(GOODS.map(g=>[g.id,g]));
const PORT_DEFS=[
  {name:'Port Ashwell',blurb:'Garrison town. Soldiers pay well for rum and spice, and sugar is cheap as sand.',mult:{sugar:.7,tobacco:.95,cloth:1,rum:1.45,spices:1.3,silver:1},bribe:140,roof:0xb5533c,wall:0xefe6d2,flag:0x2c4f8a},
  {name:'San Cordero',blurb:'Plantation port, starved of cloth and tobacco. Rum flows like water here.',mult:{sugar:1,tobacco:1.4,cloth:1.45,rum:.75,spices:1.05,silver:.9},bribe:140,roof:0xc98a3e,wall:0xf1dcc0,flag:0xc4432e},
  {name:'Bramble Cay',blurb:'Smugglers\' cove. Thin prices for most goods, but sugar sells and silence comes cheap.',mult:{sugar:1.35,tobacco:.85,cloth:.85,rum:.95,spices:.9,silver:1.25},bribe:55,roof:0x6d5a45,wall:0xcbbba0,flag:0x151515}
];
const ports=[];
(function buildPorts(){
  const byD=islands.slice().sort((a,b)=>Math.hypot(a.x,a.z)-Math.hypot(b.x,b.z));
  const chosen=[byD[0]];
  while(chosen.length<PORT_DEFS.length){
    let pick=null,bestS=-1;
    for(const i of byD){ if(chosen.includes(i)||Math.hypot(i.x,i.z)>780) continue;
      const sp=Math.min(...chosen.map(c=>Math.hypot(c.x-i.x,c.z-i.z))); if(sp>bestS){bestS=sp;pick=i;} }
    if(!pick) break; chosen.push(pick);
  }
  const plank=lam(0x7a5a38), post=lam(0x4a3420), stone=lam(0xa39a8a);
  chosen.forEach((isl,n)=>{
    const def=PORT_DEFS[n], r0=isl.r0;
    const a=Math.hypot(isl.x,isl.z)<1?0:Math.atan2(-isl.x,-isl.z);
    const fx=Math.sin(a), fz=Math.cos(a), tx=Math.cos(a), tz=-Math.sin(a);
    for(const pl of isl.palms) if(Math.abs(wrap(pl.a-a))<1.0) pl.g.visible=false;
    const g=new THREE.Group(); g.position.set(isl.x,0.9,isl.z); g.rotation.y=a; scene.add(g);
    // pier runs out from the shore along local +z
    const L=17;
    const pier=new THREE.Mesh(new THREE.BoxGeometry(3,0.35,L),plank); pier.position.set(0,1.1,r0+L/2-3); g.add(pier);
    for(let k=0;k<5;k++) for(const sx of [-1.4,1.4]){ const c=new THREE.Mesh(new THREE.CylinderGeometry(0.22,0.22,5,5),post); c.position.set(sx,-1.2,r0+k*(L/4)-3); g.add(c); }
    const wallM=lam(def.wall), roofM=lam(def.roof);
    const rng=mulberry(99+n*13);
    for(let k=0;k<7;k++){
      const ang=(k/6-0.5)*1.5, d=r0*(0.7+rng()*0.18);
      const w=2.6+rng()*2, h=2.2+rng()*1.8, dp=2.6+rng()*1.6;
      const house=new THREE.Group(); house.position.set(Math.sin(ang)*d,0.9,Math.cos(ang)*d); house.rotation.y=ang+rng()*0.4-0.2;
      const body=new THREE.Mesh(new THREE.BoxGeometry(w,h,dp),wallM); body.position.y=h/2; house.add(body);
      const roof=new THREE.Mesh(new THREE.ConeGeometry(Math.max(w,dp)*0.78,1.8,4),roofM); roof.position.y=h+0.9; roof.rotation.y=PI/4; house.add(roof);
      g.add(house);
    }
    // harbor fort
    const fa=0.95, fd=r0*0.82;
    const tower=new THREE.Mesh(new THREE.CylinderGeometry(2.6,3.1,7,8),stone); tower.position.set(Math.sin(fa)*fd,4.3,Math.cos(fa)*fd); g.add(tower);
    for(let k=0;k<8;k++){ const m=new THREE.Mesh(new THREE.BoxGeometry(0.9,0.9,0.9),stone); const ka=k/8*TAU; m.position.set(tower.position.x+Math.sin(ka)*2.4,8.2,tower.position.z+Math.cos(ka)*2.4); g.add(m); }
    const pole=new THREE.Mesh(new THREE.CylinderGeometry(0.1,0.1,5,5),post); pole.position.set(tower.position.x,10.4,tower.position.z); g.add(pole);
    const pf=new THREE.Mesh(new THREE.PlaneGeometry(2.2,1.3).translate(1.1,0,0),new THREE.MeshPhongMaterial({color:def.flag,side:THREE.DoubleSide})); pf.position.set(tower.position.x,12.2,tower.position.z); g.add(pf);
    g.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; } });
    const dock={x:isl.x+fx*(r0+L+4),z:isl.z+fz*(r0+L+4)};
    // berth sits beside the pier end, ship lies parallel to it facing out to sea
    ports.push(Object.assign({},def,{x:dock.x+tx*5,z:dock.z+tz*5,a,isl,flagMesh:pf,glut:Object.fromEntries(GOODS.map(g=>[g.id,1]))}));
  });
})();

/* ---------- gulls ---------- */
const gulls=[];
{ const GM=new THREE.MeshPhongMaterial({color:0xf3f1ea,side:THREE.DoubleSide,shininess:4,specular:0x080808});
  const WING=new THREE.BufferGeometry(); WING.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0.3, 0,0,-0.35, 1.7,0,-0.2],3)); WING.computeVertexNormals();
  const BODY=new THREE.ConeGeometry(0.17,1.1,4).rotateX(PI/2);
  const homes=ports.map(pt=>pt.isl).concat(islands.filter(i=>!ports.some(pt=>pt.isl===i)).slice(0,3));
  for(const h of homes) for(let i=0;i<4;i++){
    const g=new THREE.Group(), L=new THREE.Mesh(WING,GM), Rw=new THREE.Mesh(WING,GM); Rw.scale.x=-1; g.add(L,Rw,new THREE.Mesh(BODY,GM)); scene.add(g);
    gulls.push({g,L,R:Rw,cx:h.x,cz:h.z,r:h.r0+rand(6,30),hgt:rand(16,30),sp:rand(0.22,0.4)*(Math.random()<0.5?1:-1),ph:rand(0,TAU)});
  } }
function updateEnv(dt,t){
  const p=G.player;
  sky.position.copy(camera.position);
  sun.position.set(p.x+SUN_DIR.x*180,SUN_DIR.y*180,p.z+SUN_DIR.z*180); sun.target.position.set(p.x,0,p.z);
  flashLight.intensity*=Math.exp(-dt*11);
  updateWeather(dt);
  for(const q of gulls){ const a=q.ph+t*q.sp;
    q.g.position.set(q.cx+Math.sin(a)*q.r,q.hgt+Math.sin(t*0.7+q.ph)*2.5,q.cz+Math.cos(a)*q.r);
    q.g.rotation.y=a+(q.sp>0?PI/2:-PI/2); q.g.rotation.z=(q.sp>0?-1:1)*0.25;
    const fl=Math.sin(t*7+q.ph*3)*0.55*(0.6+0.4*Math.sin(t*0.9+q.ph)); q.L.rotation.z=fl; q.R.rotation.z=-fl; }
}

/* ---------- weather ---------- */
const BASE={zen:PAL.zen.clone(),hor:PAL.hor.clone(),deep:PAL.deep.clone(),mid:PAL.mid.clone(),shallow:PAL.shallow.clone(),sun:PAL.sun.clone()};
const STORMC={zen:C(0x46525c),hor:C(0x8a959a),deep:C(0x0a2630),mid:C(0x1d4652),shallow:C(0x3a8682),sun:C(0x77746c)};
const RAIN_N=MOBILE?450:800, rainPos=new Float32Array(RAIN_N*6);
for(let i=0;i<RAIN_N;i++){ const x=rand(-45,45),y=rand(0,40),z=rand(-45,45); rainPos.set([x,y,z,x,y-1.6,z],i*6); }
const rainGeo=new THREE.BufferGeometry(); rainGeo.setAttribute('position',new THREE.BufferAttribute(rainPos,3));
const rainMat=new THREE.LineBasicMaterial({color:0xd5dee2,transparent:true,opacity:0,depthWrite:false,fog:false});
const rain=new THREE.LineSegments(rainGeo,rainMat); rain.frustumCulled=false; rain.visible=false; scene.add(rain);
function updateWeather(dt){
  const Wx=G.wx; Wx.t-=dt; const live=G.running&&!G.over;
  if(Wx.t<=0 && !net.isClient()){
    if(Wx.phase==='fair'){ Wx.phase='brewing'; Wx.t=22; if(live) toast('The glass is falling. A storm is coming: shorten sail or risk the rigging.',4); }
    else if(Wx.phase==='brewing'){ Wx.phase='storm'; Wx.t=rand(65,90); }
    else if(Wx.phase==='storm'){ Wx.phase='clearing'; Wx.t=20; if(live) toast('The storm is blowing itself out.',2.6); }
    else { Wx.phase='fair'; Wx.t=rand(220,340); }
  }
  const tgt=Wx.phase==='storm'?1:Wx.phase==='brewing'?0.35*(1-Wx.t/22):0;
  G.storm+=(tgt-G.storm)*Math.min(1,dt*0.25);
  const st=G.storm;
  for(const k in BASE) PAL[k].copy(BASE[k]).lerp(STORMC[k],st);
  scene.fog.color.copy(PAL.hor); scene.fog.near=FOG_NEAR*(1-0.65*st); scene.fog.far=FOG_FAR*(1-0.55*st);
  oceanMat.uniforms.uFogNear.value=scene.fog.near; oceanMat.uniforms.uFogFar.value=scene.fog.far;
  AMP=1+1.3*st; oceanMat.uniforms.uAmp.value=AMP;
  sun.intensity=1.05*(1-0.72*st); hemi.intensity=0.62*(1-0.25*st)+G.bolt*1.8;
  for(const c of clouds) for(const sp of c.children) sp.material.color.setScalar(1-0.5*st);
  if(st>0.7){ G.boltT-=dt; if(G.boltT<=0){ G.boltT=rand(5,13); G.bolt=1; setTimeout(()=>noiseHit(0.55,420,50,2.6),rand(300,1400)); } }
  G.bolt*=Math.exp(-dt*7); $('bolt').style.opacity=(G.bolt*0.5).toFixed(3);
  rain.visible=st>0.05;
  if(rain.visible){
    rainMat.opacity=st*0.5; rain.position.set(camera.position.x,camera.position.y-20,camera.position.z);
    const sx=Math.sin(G.wind)*0.5, sz=Math.cos(G.wind)*0.5, dy=55*dt;
    for(let i=0;i<RAIN_N;i++){ const o=i*6; let y=rainPos[o+1]-dy, x=rainPos[o]+sx*dy*0.2, z=rainPos[o+2]+sz*dy*0.2;
      if(y<0){ y+=40; x=rand(-45,45); z=rand(-45,45); }
      if(x>45)x-=90; if(x<-45)x+=90; if(z>45)z-=90; if(z<-45)z+=90;
      rainPos[o]=x; rainPos[o+1]=y; rainPos[o+2]=z; rainPos[o+3]=x-sx; rainPos[o+4]=y-1.7; rainPos[o+5]=z-sz; }
    rainGeo.attributes.position.needsUpdate=true;
  }
}

/* ---------- flags ---------- */
function flagTex(kind){
  const c=document.createElement('canvas'); c.width=128; c.height=80; const x=c.getContext('2d');
  if(kind==='player'){
    x.fillStyle='#111'; x.fillRect(0,0,128,80);
    x.strokeStyle='#f2e5c4'; x.lineWidth=7; x.lineCap='round';
    x.beginPath(); x.moveTo(42,48); x.lineTo(86,72); x.moveTo(86,48); x.lineTo(42,72); x.stroke();
    x.fillStyle='#f2e5c4'; x.beginPath(); x.arc(64,32,17,0,TAU); x.fill(); x.fillRect(55,40,18,12);
    x.fillStyle='#111'; x.beginPath(); x.arc(57,31,4.5,0,TAU); x.arc(71,31,4.5,0,TAU); x.fill();
    x.fillRect(59,45,2,6); x.fillRect(63,45,2,6); x.fillRect(67,45,2,6);
  }else if(kind==='galleon'){
    x.fillStyle='#f4f1e6'; x.fillRect(0,0,128,80);
    x.strokeStyle='#b52a22'; x.lineWidth=11; x.lineCap='round'; x.beginPath(); x.moveTo(14,10); x.lineTo(114,70); x.moveTo(114,10); x.lineTo(14,70); x.stroke();
  }else if(kind==='ally'){
    x.fillStyle='#f4f1e6'; x.fillRect(0,0,128,80);
    x.fillStyle='#c0302a'; x.fillRect(0,32,128,16); x.fillRect(56,0,16,80);
  }else if(kind==='navy'){
    x.fillStyle='#f4f1e6'; x.fillRect(0,0,128,80);
    x.fillStyle='#2c4f8a'; x.fillRect(0,32,128,16); x.fillRect(40,0,16,80);
  }else{
    for(let i=0;i<5;i++){x.fillStyle=i%2?'#efe2c0':'#a8432f'; x.fillRect(0,i*16,128,16);}
  }
  const t=new THREE.CanvasTexture(c); return t;
}
const FLAG={player:flagTex('player'),navy:flagTex('navy'),merchant:flagTex('merchant'),galleon:flagTex('galleon'),ally:flagTex('ally')};

/* ---------- ships ---------- */
const STYLE={
  player:{top:0x2a211b,stripe:0xa8843a,bot:0x241b15,deck:0x9a7a55,maxHull:100,maxSpeed:16,emblem:'skull'},
  navy:{top:0x5a3b22,stripe:0x2c4f8a,bot:0xa8623a,deck:0xb8946a,maxHull:110,maxSpeed:12.5,emblem:'cross'},
  merchant:{top:0x7d5d3c,stripe:0x9a3b2a,bot:0x5a4433,deck:0xc0a07a,maxHull:70,maxSpeed:10,emblem:'band'},
  galleon:{top:0x6e4a2e,stripe:0xc19a35,bot:0x8a5a34,deck:0xb89468,maxHull:260,maxSpeed:9,emblem:'burgundy'},
  ally:{top:0x4e3a28,stripe:0x2f6b3f,bot:0x3a2c20,deck:0xa98a62,maxHull:120,maxSpeed:13,emblem:'band'}
};
const SAILMAT={};
for(const k of ['player','navy','merchant','galleon','ally']){
  const mk=tex=>new THREE.MeshPhongMaterial({map:tex,side:THREE.DoubleSide,shininess:3,specular:0x080808,emissive:k==='player'?0x0c0a09:0x4a4434,emissiveMap:tex});
  SAILMAT[k]={plain:mk(sailTex(k)),main:mk(sailTex(k,STYLE[k].emblem))};
}
const HULL_Z0=-6.4, HULL_Z1=7.4;
const sm01=x=>{x=clamp(x,0,1);return x*x*(3-2*x);};
const hullT=z=>clamp((z-HULL_Z0)/(HULL_Z1-HULL_Z0),0,1);
function halfBeam(t){ if(t<0.42) return 1.85+0.5*sm01(t/0.42); const u=(t-0.42)/0.58; return 2.35*Math.pow(Math.max(0,1-u*u),0.62); }
function sheerY(t){ return 1.55+0.95*Math.pow(Math.max(0,0.3-t)/0.3,1.5)+0.8*Math.pow(Math.max(0,t-0.72)/0.28,2); }
function keelY(t){ return -1.25+1.7*Math.pow(Math.max(0,t-0.74)/0.26,2)+0.25*Math.max(0,0.12-t)/0.12; }
const deckY=z=>sheerY(hullT(z))-0.38;
function gunY(z){ const t=hullT(z), ys=sheerY(t), yk=keelY(t); return ys+(yk-ys)*0.22; }
const PROF=[[0.92,0],[1,0.16],[1.01,0.4],[0.95,0.58],[0.8,0.74],[0.52,0.88],[0.22,0.97],[0,1]];
function hullGeo(cTop,cStripe,cBot){
  const S=18, st=[];
  for(let i=0;i<=S;i++){ const t=i/S, z=HULL_Z0+(HULL_Z1-HULL_Z0)*t, hb=halfBeam(t), ys=sheerY(t), yk=keelY(t);
    st.push(PROF.map(([xf,yn])=>[hb*xf,ys+(yk-ys)*yn,z,yn])); }
  const pos=[], col=[];
  const tri=(a,b,c)=>{ const yn=(a[3]+b[3]+c[3])/3, ym=(a[1]+b[1]+c[1])/3;
    const cc=ym<0.05?cBot:(yn>0.12&&yn<0.3?cStripe:cTop);
    for(const v of [a,b,c]){ pos.push(v[0],v[1],v[2]); col.push(cc.r,cc.g,cc.b); } };
  const mir=v=>[-v[0],v[1],v[2],v[3]];
  for(let i=0;i<S;i++) for(let j=0;j<PROF.length-1;j++){
    const a=st[i][j],b=st[i+1][j],c=st[i][j+1],d=st[i+1][j+1];
    tri(a,b,c); tri(b,d,c); tri(mir(a),mir(c),mir(b)); tri(mir(b),mir(c),mir(d));
  }
  const s0=st[0], last=PROF.length-1, ctr=[0,(s0[0][1]+s0[last][1])/2,HULL_Z0,0];
  for(let j=0;j<last;j++){ tri(ctr,s0[j+1],s0[j]); tri(ctr,mir(s0[j]),mir(s0[j+1])); }
  tri(ctr,s0[0],mir(s0[0]));
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
  g.computeVertexNormals(); return g;
}
function deckGeo(){
  const S=18, pos=[], uv=[];
  const row=i=>{ const t=i/S, z=HULL_Z0+(HULL_Z1-HULL_Z0)*t; return [halfBeam(t)*0.93,sheerY(t)-0.38,z]; };
  for(let i=0;i<S;i++){ const [w0,y0,z0]=row(i), [w1,y1,z1]=row(i+1);
    for(const v of [[-w0,y0,z0],[-w1,y1,z1],[w0,y0,z0],[w0,y0,z0],[-w1,y1,z1],[w1,y1,z1]]){ pos.push(...v); uv.push(v[0]/1.3,v[2]/3.4); } }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.computeVertexNormals(); return g;
}
const HULLGEO={}, DECKGEO=deckGeo(), DECKMAT={};
for(const k in STYLE){ const s=STYLE[k]; HULLGEO[k]=hullGeo(C(s.top),C(s.stripe),C(s.bot));
  DECKMAT[k]=new THREE.MeshPhongMaterial({map:PLANK,color:s.deck,shininess:5,specular:0x0a0a0a}); }
const HULLMAT=new THREE.MeshPhongMaterial({vertexColors:true,flatShading:true,side:THREE.DoubleSide,shininess:12,specular:0x161210});
const WOOD=lam(0x4a3420), DARKWOOD=lam(0x2e2117), GLOW=new THREE.MeshBasicMaterial({color:0xffc96e});
const RIGLINE=new THREE.LineBasicMaterial({color:0x2a1f16,transparent:true,opacity:0.8});
const _m4=new THREE.Matrix4(), _eu=new THREE.Euler();
function placed(geo,x,y,z,rx,ry,rz){ const g=geo.clone(); _m4.makeRotationFromEuler(_eu.set(rx||0,ry||0,rz||0)); _m4.setPosition(x,y,z); g.applyMatrix4(_m4); return g; }
function merge(parts){
  const gs=parts.map(g=>g.index?g.toNonIndexed():g); let n=0; for(const g of gs) n+=g.attributes.position.array.length;
  const pos=new Float32Array(n); let o=0; for(const g of gs){ pos.set(g.attributes.position.array,o); o+=g.attributes.position.array.length; }
  const out=new THREE.BufferGeometry(); out.setAttribute('position',new THREE.BufferAttribute(pos,3)); out.computeVertexNormals(); return out;
}
const MASTS=[{z:2.4,top:13.5,w:5.8},{z:-1.6,top:15,w:6.4}], MIZZEN={z:-4.6,top:10.8};
const BOWSPRIT_TIP=new THREE.Vector3(0,2.75+3.2*Math.sin(0.32),8.5+3.2*Math.cos(0.32));
function squareSail(w,h,mat){
  const geo=new THREE.PlaneGeometry(w,h,6,4); geo.translate(0,-h/2,0);
  const m=new THREE.Mesh(geo,mat); m.userData={type:'sq',w,h,base:Float32Array.from(geo.attributes.position.array)}; return m;
}
function buildShip(kind){
  const st=STYLE[kind]; const g=new THREE.Group(); g.rotation.order='YXZ';
  const hull=new THREE.Mesh(HULLGEO[kind],HULLMAT); g.add(hull);
  const deck=new THREE.Mesh(DECKGEO,DECKMAT[kind]); g.add(deck);
  // static spars and fittings, merged into one mesh
  const W=[];
  for(const m of MASTS){ const dy=deckY(m.z); W.push(placed(new THREE.CylinderGeometry(0.16,0.28,m.top-dy,7),0,(m.top+dy)/2,m.z)); }
  { const dy=deckY(MIZZEN.z); W.push(placed(new THREE.CylinderGeometry(0.13,0.22,MIZZEN.top-dy,7),0,(MIZZEN.top+dy)/2,MIZZEN.z)); }
  W.push(placed(new THREE.CylinderGeometry(0.11,0.2,6.4,6),0,2.75,8.5,PI/2-0.32));
  W.push(placed(new THREE.CylinderGeometry(0.8,0.6,0.55,10),0,11.3,-1.6));
  W.push(placed(new THREE.CylinderGeometry(0.65,0.65,0.16,8),0,9.6,2.4));
  W.push(placed(new THREE.BoxGeometry(1.3,0.3,1.3),0,deckY(0.6)+0.15,0.6));
  W.push(placed(new THREE.BoxGeometry(1.1,0.3,1.1),0,deckY(4.4)+0.15,4.4));
  W.push(placed(new THREE.CylinderGeometry(0.34,0.42,0.6,8),0,deckY(-3.4)+0.3,-3.4));
  W.push(placed(new THREE.BoxGeometry(0.16,0.9,0.16),0,deckY(-5.4)+0.45,-5.4));
  W.push(placed(new THREE.CylinderGeometry(0.55,0.55,0.08,12),0,deckY(-5.4)+1.0,-5.25,PI/2));
  W.push(placed(new THREE.CylinderGeometry(0.05,0.05,0.8,4),0,sheerY(0)+0.35,HULL_Z0+0.35));
  const spars=new THREE.Mesh(merge(W),WOOD); g.add(spars);
  const lights=new THREE.Mesh(merge([
    placed(new THREE.BoxGeometry(0.55,0.5,0.06),-0.95,sheerY(0)-0.75,HULL_Z0-0.03),
    placed(new THREE.BoxGeometry(0.55,0.5,0.06),0,sheerY(0)-0.75,HULL_Z0-0.03),
    placed(new THREE.BoxGeometry(0.55,0.5,0.06),0.95,sheerY(0)-0.75,HULL_Z0-0.03),
    placed(new THREE.SphereGeometry(0.26,6,4),0,sheerY(0)+0.85,HULL_Z0+0.35)]),GLOW); g.add(lights);
  // standing rigging
  const L=[];
  const line=(a,b)=>L.push(a[0],a[1],a[2],b[0],b[1],b[2]);
  for(const m of [...MASTS,MIZZEN]){ const ay=m.top*0.72;
    for(const sd of [1,-1]) for(const k of [-1,0,1]){ const z=m.z-0.7+k*0.75, t=hullT(z); line([0,ay,m.z],[sd*halfBeam(t)*0.95,sheerY(t),z]); } }
  line([0,MASTS[0].top,MASTS[0].z],[BOWSPRIT_TIP.x,BOWSPRIT_TIP.y,BOWSPRIT_TIP.z]);
  line([0,MASTS[1].top,MASTS[1].z],[0,deckY(2.4)+1.2,2.4]);
  line([0,MIZZEN.top,MIZZEN.z],[0,sheerY(0),HULL_Z0+0.2]);
  line([0,MIZZEN.top-0.5,MIZZEN.z],[0,MASTS[1].top-1.5,MASTS[1].z]);
  const lg=new THREE.BufferGeometry(); lg.setAttribute('position',new THREE.Float32BufferAttribute(L,3));
  g.add(new THREE.LineSegments(lg,RIGLINE));
  // square sails on yards
  const rigs=[], sails=[], cloth=[];
  MASTS.forEach((m,mi)=>{
    const rig=new THREE.Group(); rig.position.set(0,0,m.z); g.add(rig); rigs.push(rig);
    [[m.top-0.8,m.w*0.78,3.4],[m.top-4.6,m.w,4.4]].forEach(([yy,ww,hh],si)=>{
      rig.add(placedMesh(new THREE.CylinderGeometry(0.09,0.11,ww+0.7,5),WOOD,0,yy,0,0,0,PI/2));
      const sail=squareSail(ww,hh,mi===1&&si===1?SAILMAT[kind].main:SAILMAT[kind].plain);
      sail.position.set(0,yy-0.1,0.18); rig.add(sail); sails.push(sail); cloth.push(sail);
    });
  });
  // jib
  { const H=new THREE.Vector3(0,12.3,2.75), T=new THREE.Vector3(0,3.75,11.1), Cl=new THREE.Vector3(0,3.4,6.2), n=5, pos=[], uv=[], wt=[], idx=[];
    const id=(i,j)=>{ let k=0; for(let a=0;a<i;a++) k+=n-a+1; return k+j; };
    for(let i=0;i<=n;i++) for(let j=0;j<=n-i;j++){ const u=i/n, v=j/n, w=1-u-v;
      const p=new THREE.Vector3().copy(H).addScaledVector(_a.subVectors(T,H),u).addScaledVector(_b.subVectors(Cl,H),v).sub(H);
      pos.push(p.x,p.y,p.z); uv.push((p.z+0.5)/9,(p.y+9)/9.5); wt.push(Math.min(1,27*u*v*w*1.2)); }
    for(let i=0;i<n;i++) for(let j=0;j<n-i;j++){ idx.push(id(i,j),id(i+1,j),id(i,j+1)); if(j<n-i-1) idx.push(id(i+1,j),id(i+1,j+1),id(i,j+1)); }
    const geo=new THREE.BufferGeometry(); geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2)); geo.setIndex(idx); geo.computeVertexNormals();
    const jib=new THREE.Mesh(geo,SAILMAT[kind].plain); jib.position.copy(H);
    jib.userData={type:'fa',base:Float32Array.from(pos),wt,uniform:true}; g.add(jib); sails.push(jib); cloth.push(jib); }
  // spanker on a swinging boom
  const boom=new THREE.Group(); boom.position.set(0,MIZZEN.top-0.6,MIZZEN.z); g.add(boom);
  { const geo=new THREE.PlaneGeometry(4.2,5.2,5,5); geo.rotateY(-PI/2); geo.translate(0,-2.6,-2.25);
    const p=geo.attributes.position, wt=[]; for(let i=0;i<p.count;i++){ const z=(p.getZ(i)+2.25)/2.1, y=(p.getY(i)+2.6)/2.6; wt.push((1-z*z)*(1-y*y)); }
    const sp=new THREE.Mesh(geo,SAILMAT[kind].plain); sp.userData={type:'fa',base:Float32Array.from(p.array),wt}; boom.add(sp); sails.push(sp); cloth.push(sp);
    boom.add(placedMesh(new THREE.CylinderGeometry(0.07,0.08,4.6,5),WOOD,0,0.05,-2.2,PI/2));
    boom.add(placedMesh(new THREE.CylinderGeometry(0.08,0.09,4.8,5),WOOD,0,-5.25,-2.3,PI/2)); }
  // ensign
  const flagPivot=new THREE.Group(); flagPivot.position.set(0,MASTS[1].top+0.2,MASTS[1].z); g.add(flagPivot);
  const fgeo=new THREE.PlaneGeometry(2.4,1.5,6,2); fgeo.translate(1.2,0,0);
  const flag=new THREE.Mesh(fgeo,new THREE.MeshPhongMaterial({shininess:4,specular:0x0b0b0b,map:FLAG[kind],side:THREE.DoubleSide}));
  flag.userData.base=Float32Array.from(fgeo.attributes.position.array); flagPivot.add(flag);
  g.traverse(o=>{ if(o.isMesh && o.material!==GLOW){ o.castShadow=true; o.receiveShadow=true; } });
  flag.castShadow=false;
  scene.add(g);
  const mesh={group:g,rigs,sails,cloth,boom,flagPivot,flag,cannons:[]};
  setCannons(mesh,3);
  return mesh;
}
function placedMesh(geo,mat,x,y,z,rx,ry,rz){ const m=new THREE.Mesh(geo,mat); m.position.set(x,y,z); m.rotation.set(rx||0,ry||0,rz||0); return m; }
const CANNON_GEO=new THREE.CylinderGeometry(0.19,0.26,1.15,7).rotateZ(PI/2), PORT_GEO=new THREE.BoxGeometry(0.12,0.56,0.66), CANNON_MAT=lam(0x1a1714);
function gunOffsets(n){ if(n<=1) return [0]; const out=[]; for(let i=0;i<n;i++) out.push(3.4-i*6.8/(n-1)); return out; }
function setCannons(mesh,n){
  for(const c of mesh.cannons){ mesh.group.remove(c); c.geometry.dispose(); } mesh.cannons.length=0;
  const parts=[];
  for(const sd of [1,-1]) for(const z of gunOffsets(n)){ const hb=halfBeam(hullT(z))*1.004, y=gunY(z);
    parts.push(placed(PORT_GEO,sd*(hb+0.02),y,z)); parts.push(placed(CANNON_GEO,sd*(hb+0.3),y,z)); }
  const m=new THREE.Mesh(merge(parts),CANNON_MAT); m.castShadow=true; mesh.group.add(m); mesh.cannons.push(m);
}
function animateCloth(s,dt,t,rel,eff){
  const m=s.mesh;
  if(s.fill==null) s.fill=0;
  s.fill+=(s.sailFrac*(eff*1.15-0.2)-s.fill)*Math.min(1,dt*2);
  const luff=clamp(1-eff*1.8,0,1)*s.sailFrac, side=Math.sin(rel)>=0?1:-1, fa=Math.abs(s.fill)*0.85+0.1;
  for(const sl of m.cloth){
    const u=sl.userData, p=sl.geometry.attributes.position, b=u.base, a=p.array;
    if(u.type==='sq'){ const hw=u.w/2;
      for(let i=0,o=0;i<p.count;i++,o+=3){ const x=b[o],y=b[o+1], fx=x/hw, bel=(1-fx*fx)*Math.sin(-y/u.h*PI);
        a[o+2]=b[o+2]+bel*(s.fill*0.95+luff*0.22*Math.sin(t*12+x*1.6+y*2.1)); }
    }else{
      for(let i=0,o=0;i<p.count;i++,o+=3){ const w=u.wt[i]; a[o]=b[o]+w*(side*fa+luff*0.3*Math.sin(t*12+b[o+1]*1.9+b[o+2]*1.3)); }
    }
    p.needsUpdate=true; sl.geometry.computeVertexNormals();
  }
  const fp=m.flag.geometry.attributes.position, fb=m.flag.userData.base;
  for(let i=0,o=0;i<fp.count;i++,o+=3){ const x=fb[o]; fp.array[o+2]=Math.sin(t*9-x*2.2+s.x)*0.2*(x/2.4); }
  fp.needsUpdate=true;
}
function rollCargo(kind){
  if(kind==='galleon') return {silver:Math.round(rand(10,16)),spices:Math.round(rand(2,5))};
  const c={}; const pick=kind==='navy'?['rum','spices','tobacco']:['sugar','tobacco','cloth','rum','spices'];
  const types=kind==='navy'?1+Math.floor(Math.random()*2):2+Math.floor(Math.random()*2);
  let total=kind==='navy'?Math.round(rand(2,6)):Math.round(rand(7,15));
  for(let i=0;i<types&&total>0;i++){ const id=pick[Math.floor(Math.random()*pick.length)]; const n=i===types-1?total:Math.max(1,Math.round(total*rand(.3,.6))); c[id]=(c[id]||0)+n; total-=n; }
  return c;
}
function makeShip(kind,x,z,h){
  const st=STYLE[kind];
  const s={kind,x,z,h,y:0,speed:0,turn:0,sailFrac:kind==='player'?0:1,maxSpeed:st.maxSpeed,hull:st.maxHull,maxHull:st.maxHull,
    mesh:buildShip(kind),reload:{'1':0,'-1':0},sinking:0,struck:false,looted:false,dead:false,
    sideBias:Math.random()<0.5?1:-1,wp:null,bumpCd:0,foamT:0,sprayT:0,lastHit:-99,guns:3,reloadT:2.2,turnMul:1,bowReload:0,fill:null,
    coin:kind==='navy'?Math.round(rand(60,120)):kind==='galleon'?Math.round(rand(380,560)):kind==='ally'?0:Math.round(rand(15,35)),cargo:kind==='player'||kind==='ally'?{}:rollCargo(kind),sc:1};
  if(kind==='galleon'){ s.guns=6; setCannons(s.mesh,6); s.sc=1.3; s.mesh.group.scale.setScalar(1.3); }
  if(kind==='ally'){ s.guns=4; setCannons(s.mesh,4); }
  animateCloth(s,1,0,0.8,0.9);
  return s;
}
function removeShip(s){ scene.remove(s.mesh.group); s.mesh.group.traverse(o=>{ if(o.geometry && o.geometry!==DECKGEO && !Object.values(HULLGEO).includes(o.geometry)) o.geometry.dispose(); }); }

/* ---------- particles ---------- */
function makePool(n,factory,opts){
  const arr=[];
  for(let i=0;i<n;i++){ const m=factory(); m.visible=false; scene.add(m); arr.push({m,life:0,max:1,vx:0,vy:0,vz:0,s0:1,s1:1,grav:0,spin:0}); }
  return Object.assign({arr,next:0,mul:1},opts);
}
const spr=(tex,color,op,blend)=>()=>new THREE.Sprite(new THREE.SpriteMaterial({map:tex,color,transparent:true,opacity:op,depthWrite:false,fog:true,blending:blend||THREE.NormalBlending}));
const WOOD_GEO=new THREE.BoxGeometry(0.25,0.25,0.9), WOOD_MAT=lam(0x6a4a2c), FOAM_GEO=new THREE.PlaneGeometry(2,2).rotateX(-PI/2);
const pools={
  smoke:makePool(150,spr(TEX.smoke,0xeee9df,.6),{fade:.6,mul:2.4}),
  trail:makePool(100,spr(TEX.smoke,0xf2eee6,.5),{fade:.5,mul:2.2}),
  splash:makePool(130,spr(TEX.spray,0xf4fbfc,.9),{fade:.9,mul:1.9}),
  wood:makePool(60,()=>new THREE.Mesh(WOOD_GEO,WOOD_MAT),{fade:0}),
  foam:makePool(130,()=>new THREE.Mesh(FOAM_GEO,new THREE.MeshBasicMaterial({map:TEX.foam,color:0xf4fbfb,transparent:true,opacity:.55,depthWrite:false,fog:true})),{fade:.55,water:true}),
  fire:makePool(90,spr(TEX.fire,0xffb060,1,THREE.AdditiveBlending),{fade:1,mul:2.6})
};
function emit(pool,x,y,z,vx,vy,vz,life,s0,s1,grav,spin){
  const p=pool.arr[pool.next]; pool.next=(pool.next+1)%pool.arr.length;
  p.m.position.set(x,y,z); p.vx=vx;p.vy=vy;p.vz=vz; p.life=p.max=life; p.s0=s0;p.s1=s1;p.grav=grav||0;p.spin=spin||0;
  p.m.scale.setScalar(s0*pool.mul); p.m.visible=true; if(pool.fade) p.m.material.opacity=pool.fade;
  if(p.m.isSprite) p.m.material.rotation=Math.random()*TAU; else if(pool.water) p.m.rotation.y=Math.random()*TAU;
}
function updatePools(dt,t){
  for(const k in pools){ const pool=pools[k];
    for(const p of pool.arr){ if(p.life<=0) continue;
      p.life-=dt; if(p.life<=0){p.m.visible=false;continue;}
      const f=1-p.life/p.max; p.vy-=p.grav*dt;
      p.m.position.x+=p.vx*dt; p.m.position.z+=p.vz*dt;
      if(pool.water) p.m.position.y=waveH(p.m.position.x,p.m.position.z,t)+0.18; else p.m.position.y+=p.vy*dt;
      p.m.scale.setScalar((p.s0+(p.s1-p.s0)*f)*pool.mul);
      if(p.spin){p.m.rotation.x+=p.spin*dt;p.m.rotation.y+=p.spin*dt*0.7;}
      else if(p.m.isSprite) p.m.material.rotation+=dt*0.25;
      if(pool.fade) p.m.material.opacity=pool.fade*(1-f)*(pool.water?1:Math.min(1,f*12+0.2));
      if(!pool.water && p.grav && p.m.position.y<waveH(p.m.position.x,p.m.position.z,t)-0.5){p.life=0;p.m.visible=false;}
    }
  }
}
function splashAt(x,z,t,big){
  const y=waveH(x,z,t); const n=big?14:8;
  for(let i=0;i<n;i++) emit(pools.splash,x+rand(-.5,.5),y,z+rand(-.5,.5),rand(-2,2),rand(6,big?13:10),rand(-2,2),1.1,1,0.4,22);
  emit(pools.foam,x,y,z,0,0,0,1.4,0.6,3);
}

/* ---------- audio ---------- */
let ac=null,master=null,noiseBuf=null,muted=false;
try{ muted=localStorage.getItem('sc-muted')==='1'; }catch(e){}
function initAudio(){
  if(ac) { if(ac.state==='suspended') ac.resume(); return; }
  try{
    ac=new (window.AudioContext||window.webkitAudioContext)();
    master=ac.createGain(); master.gain.value=muted?0:0.55; master.connect(ac.destination);
    noiseBuf=ac.createBuffer(1,ac.sampleRate*2,ac.sampleRate);
    const d=noiseBuf.getChannelData(0); for(let i=0;i<d.length;i++) d[i]=Math.random()*2-1;
    const sea=ac.createBufferSource(); sea.buffer=noiseBuf; sea.loop=true;
    const lp=ac.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=420;
    const sg=ac.createGain(); sg.gain.value=0.07;
    const lfo=ac.createOscillator(); lfo.frequency.value=0.13; const lg=ac.createGain(); lg.gain.value=0.04; lfo.connect(lg).connect(sg.gain); lfo.start();
    sea.connect(lp).connect(sg).connect(master); sea.start();
  }catch(e){ ac=null; }
}
function noiseHit(vol,f0,f1,dur){
  if(!ac||vol<=0.01) return; const t=ac.currentTime;
  const s=ac.createBufferSource(); s.buffer=noiseBuf;
  const f=ac.createBiquadFilter(); f.type='lowpass'; f.frequency.setValueAtTime(f0,t); f.frequency.exponentialRampToValueAtTime(f1,t+dur*0.8);
  const g=ac.createGain(); g.gain.setValueAtTime(vol,t); g.gain.exponentialRampToValueAtTime(0.001,t+dur);
  s.connect(f).connect(g).connect(master); s.start(t,Math.random()); s.stop(t+dur+0.05);
}
function boom(vol){
  if(!ac) return; noiseHit(vol,1100,110,1.2);
  const t=ac.currentTime; const o=ac.createOscillator(); o.type='sine'; o.frequency.setValueAtTime(85,t); o.frequency.exponentialRampToValueAtTime(32,t+0.5);
  const g=ac.createGain(); g.gain.setValueAtTime(vol*0.9,t); g.gain.exponentialRampToValueAtTime(0.001,t+0.6); o.connect(g).connect(master); o.start(t); o.stop(t+0.65);
}
const crack=v=>noiseHit(v,3200,400,0.35);
const plop=v=>noiseHit(v*0.5,1600,300,0.5);
function setMuted(m){ muted=m; $('mute').textContent=m?'Sound off':'Sound on'; if(master) master.gain.value=m?0:0.55; try{localStorage.setItem('sc-muted',m?'1':'0');}catch(e){} }
setMuted(muted);
$('mute').addEventListener('click',()=>{ initAudio(); setMuted(!muted); });

/* ---------- game state ---------- */
const G={t:0,wind:0.6,gold:0,sunk:0,boarded:0,notoriety:0,running:false,over:false,overT:0,
  enemies:[],balls:[],pending:[],player:null,spawnT:0,board:0,toastT:0,hudT:0,mapT:0,shake:0,repairing:false,lastCombat:-99,warned:false,
  hold:{},up:{hull:0,guns:0,powder:0,rig:0,hold:0},crates:[],kegs:3,kegList:[],aim:0,aimSide:1,aimBlend:0,docked:null,portTab:'market',hailed:null,fullT:0,safe:false,
  crew:32,morale:70,stores:40,day:1,dayT:0,lastPrizeDay:1,lastMutinyDay:-9,cache:null,galleon:null,stuck:0,paused:false,rigDmg:0,gustT:6,mobT:20,
  storm:0,bolt:0,boltT:8,chartT:0,wx:{phase:'fair',t:170},canLand:null,reefAway:0,saveT:12,disguise:false,letter:false,knighted:false,lodged:0,
  lastAshwellDay:1,ally:null,allyQuest:false,lastAllyDay:0,draque:false};
let best=0; try{ best=+localStorage.getItem('sc-best')||0; }catch(e){}
const BALL_V=60, GRAV=18, BALL_DMG=9, BOW_RELOAD=2.8, BOW_DMG=8, MAX_KEGS=6, KEG_COST=30;
const UP={
  hull:{name:'Oak hull plating',vals:[100,130,165,200],fmt:v=>`${v} hull`},
  guns:{name:'Gun deck',vals:[3,4,5,6],fmt:v=>`${v} guns a side`},
  powder:{name:'Powder crew',vals:[2.2,1.85,1.55,1.3],fmt:v=>`${v.toFixed(2)} s reload`},
  rig:{name:'Rigging & canvas',vals:[16,17.5,19,20.5],fmt:v=>`${(v*0.85).toFixed(1)} kn top speed`},
  hold:{name:'Cargo hold',vals:[20,35,55,80],fmt:v=>`${v} crates`}
};
const UP_COST=[160,380,750];
const capacity=()=>UP.hold.vals[G.up.hold];
const BALLAST=8;
const holdCount=()=>Object.values(G.hold).reduce((a,b)=>a+b,0)-Math.min(G.hold.silver||0,BALLAST);
function applyStats(fresh){
  const p=G.player, mh=UP.hull.vals[G.up.hull];
  if(fresh) p.hull=mh; else p.hull=Math.min(mh,p.hull+Math.max(0,mh-p.maxHull));
  p.maxHull=mh; p.guns=UP.guns.vals[G.up.guns]; p.reloadT=UP.powder.vals[G.up.powder];
  p.maxSpeed=UP.rig.vals[G.up.rig]; p.turnMul=1+G.up.rig*0.08;
  setCannons(p.mesh,p.guns);
}
function stow(cargo){ // returns units left behind
  let room=capacity()-holdCount(), got=0, lost=0;
  for(const id in cargo){ const n=cargo[id], free=id==='silver'?Math.max(0,BALLAST-(G.hold.silver||0)):0, take=Math.max(0,Math.min(n,room+free));
    if(take){ G.hold[id]=(G.hold[id]||0)+take; room-=Math.max(0,take-free); got+=take; } lost+=n-take; }
  return {got,lost};
}
function nearestPort(x,z){ let b=null,bd=1e9; for(const pt of ports){ const d=Math.hypot(pt.x-x,pt.z-z); if(d<bd){bd=d;b=pt;} } return [b,bd]; }
const priceAt=(pt,id)=>Math.max(1,Math.round(GOOD[id].base*pt.mult[id]*pt.glut[id]));

function effOfOff(off){ // off: degrees off the wind (0 = straight into it)
  const P=[[0,.1],[34,.12],[45,.5],[70,.85],[110,1],[150,.9],[180,.78]];
  for(let i=1;i<P.length;i++) if(off<=P[i][0]){ const [a,va]=P[i-1],[b,vb]=P[i]; return va+(vb-va)*(off-a)/(b-a); }
  return .78;
}
function offWind(h){ return Math.abs(wrap(h-(G.wind+PI)))*180/PI; }
function pointOfSail(off){ return off<35?'In irons':off<70?'Close-hauled':off<115?'Beam reach':off<155?'Broad reach':'Running'; }
const SAIL_NAMES=['Furled','Battle sails','Full sail'];
let sailLevel=0;

function toast(msg,dur){ const el=$('toast'); el.textContent=msg; el.classList.add('show'); G.toastT=dur||2.6; }

function freeSpot(minD,maxD){
  const p=net.spawnCenter()||G.player;
  for(let i=0;i<40;i++){
    const a=rand(0,TAU), d=rand(minD,maxD), x=p.x+Math.sin(a)*d, z=p.z+Math.cos(a)*d;
    if(Math.hypot(x,z)>1050) continue;
    if(islands.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+22)) continue;
    if(ports.some(pt=>Math.hypot(pt.x-x,pt.z-z)<170)) continue;
    return {x,z};
  }
  return {x:p.x+300,z:p.z};
}
function spawnEnemy(kind){
  if(net.isClient()) return null; // the host runs the world's ships
  const s=freeSpot(240,380); const e=makeShip(kind,s.x,s.z,rand(0,TAU)); e.speed=e.maxSpeed*0.6; G.enemies.push(e); return e;
}

function startGame(sv){
  setTimeout(()=>{ // one-time mouse tip for PC captains
    if(!G.running||G.over||!document.body.classList.contains('desk')) return;
    try{ if(localStorage.getItem('sc-mouse-tip')) return; localStorage.setItem('sc-mouse-tip','1'); }catch(e){}
    toast('Hold right-click on either side of the ship to aim, release to fire. Left-click fires at once. Scroll to set sail.',6);
  },7000);
  for(const e of G.enemies) removeShip(e); if(G.player) removeShip(G.player);
  for(const b of G.balls) scene.remove(b.m);
  G.enemies=[];G.balls=[];G.pending=[];
  for(const c of G.crates) scene.remove(c.m); G.crates=[];
  for(const k of G.kegList) scene.remove(k.m); G.kegList=[];
  sv=sv||null;
  G.gold=sv?sv.gold:0; G.sunk=sv?sv.sunk:0; G.boarded=sv?sv.boarded:0;
  G.hold=Object.assign({},sv&&sv.hold||{}); G.up=Object.assign({hull:0,guns:0,powder:0,rig:0,hold:0},sv&&sv.up||{});
  G.kegs=sv&&sv.kegs!=null?sv.kegs:3; G.notoriety=sv?sv.notoriety||0:0;
  G.crew=sv?sv.crew:32; G.morale=sv?sv.morale:70; G.day=sv?sv.day:1; G.dayT=sv?sv.dayT||0:0;
  G.lastPrizeDay=sv?sv.lastPrizeDay:1; G.lastMutinyDay=sv?sv.lastMutinyDay:-9; G.cache=sv&&sv.cache!=null?sv.cache:null;
  G.letter=!!(sv&&sv.letter); G.knighted=!!(sv&&sv.knighted); G.lodged=sv&&sv.lodged||0; G.lastAshwellDay=sv&&sv.lastAshwellDay||1;
  G.lastAllyDay=sv&&sv.lastAllyDay||0; G.draque=!!(sv&&sv.draque);
  G.stores=sv?sv.stores:storesCap()*0.6;
  islands.forEach((i,k)=>{ i.charted=sv&&sv.charted?!!sv.charted[k]:i.kind==='port'; i.landed=sv&&sv.landed?!!sv.landed[k]:false; if(i.kind==='port') i.charted=true; });
  ports.forEach((pt,k)=>{ for(const id in pt.glut) pt.glut[id]=sv&&sv.glut&&sv.glut[k]&&sv.glut[k][id]||1; });
  G.over=false; G.overT=0; G.board=0; G.warned=false; G.docked=null; G.hailed=null; G.aim=0; G.paused=false; G.stuck=0; G.rigDmg=0;
  G.galleon=null; G.ally=null; G.allyQuest=false; G.disguise=false; G.saveT=12; G.leftPort=null;
  const sp=net.spawnPoint(); G.player=makeShip('player',sv?sv.x:sp.x,sv?sv.z:sp.z,sv?sv.h:G.wind+PI/2); applyStats(!sv);
  if(sv) G.player.hull=Math.min(G.player.maxHull,sv.hull);
  sailLevel=sv?sv.sail:2; setSail(sailLevel); G.player.sailFrac=sailLevel/2; G.player.speed=sv?3:8;
  camPos.set(G.player.x-Math.sin(G.player.h)*30,14,G.player.z-Math.cos(G.player.h)*30);
  spawnEnemy('merchant'); spawnEnemy('merchant'); spawnEnemy('navy');
  G.running=true;
  $('overlay').hidden=true; $('event').hidden=true; $('port').hidden=true;
  if(sv) toast(`Day ${G.day}. ${G.crew} hands aboard and stores for ${plural(storeDays(),'day','days')}. Welcome back, captain.`,3.6);
  else toast(`Day 1. ${G.crew} hands aboard and stores for ${storeDays()} days. Merchant sails on the horizon; ${ports[0].name} lies close by.`,4.2);
  saveGame();
}

/* ---------- firing ---------- */
const ballGeo=new THREE.SphereGeometry(0.38,6,5), ballMat=new THREE.MeshPhongMaterial({shininess:6,specular:0x0b0b0b,color:0x151515});
function fire(ship,side){
  if(ship.reload[side]>0||ship.sinking||ship.struck) return false;
  let sur=false;
  if(ship.kind==='player'){ ship.reload[side]=ship.reloadT*reloadMul(); if(G.disguise){ sur=true; setDisguise(false); toast('Up goes the black flag. A surprise broadside!',2.2); } }
  else ship.reload[side]=rand(3,4.2);
  gunOffsets(ship.guns).forEach((z,i)=>G.pending.push({at:G.t+i*0.09+rand(0,.05),ship,side,z,sur}));
  if(ship.kind!=='player') G.lastCombat=G.t;
  if(ship===G.player) net.playerFired(side,sur,ship.guns); else if(ship.netId!=null) net.aiFired(ship,side);
  return true;
}
// Replays a broadside or bow shot from another peer: no reload, no flag change.
function remoteFire(ship,side,sur){ gunOffsets(ship.guns).forEach((z,i)=>G.pending.push({at:G.t+i*0.09+rand(0,.05),ship,side,z,sur})); }
function remoteBow(ship){ G.pending.push({at:G.t,ship,bow:true,z:0.55},{at:G.t+0.11,ship,bow:true,z:-0.55}); }
function launch(ship,side,zOff,sur){
  if(ship.sinking) return;
  const h=ship.h, fx=Math.sin(h), fz=Math.cos(h), px=Math.cos(h)*side, pz=-Math.sin(h)*side;
  const x=ship.x+fx*zOff+px*2.9, z=ship.z+fz*zOff+pz*2.9, y=ship.y+1.4;
  const spread=(ship.kind==='player'?0.04:0.09)+G.storm*0.05;
  const vx=px*BALL_V+fx*(ship.speed+rand(-1,1))+rand(-spread,spread)*BALL_V, vz=pz*BALL_V+fz*(ship.speed+rand(-1,1))+rand(-spread,spread)*BALL_V;
  const m=new THREE.Mesh(ballGeo,ballMat); m.position.set(x,y,z); scene.add(m);
  G.balls.push({m,x,y,z,vx,vy:rand(6.5,8),vz,from:ship.capId,credit:ship.ownerCap,owner:ship.remote||(ship.puppet&&ship.kind==='ally')?'remote':ship.kind==='player'||ship.kind==='ally'?'player':'enemy',life:4,dmg:sur?BALL_DMG*2:0,sur,ally:ship.kind==='ally'});
  for(let i=0;i<4;i++) emit(pools.smoke,x+px*rand(0,2),y+rand(0,.6),z+pz*rand(0,2),px*rand(2,6)+rand(-1,1),rand(.6,1.6),pz*rand(2,6)+rand(-1,1),rand(1.6,2.4),rand(.8,1.3),rand(2.6,4));
  emit(pools.fire,x+px*.6,y,z+pz*.6,px*3,0,pz*3,0.18,0.9,1.8);
  const dist=Math.hypot(ship.x-G.player.x,ship.z-G.player.z);
  if(dist<160){ flashLight.position.set(x+px,y+0.6,z+pz); flashLight.distance=34; flashLight.intensity=Math.max(flashLight.intensity,2.4); }
  boom(ship===G.player?0.6/Math.sqrt(ship.guns/3):clamp(0.7-dist/300,0,0.6));
  if(ship===G.player) G.shake=Math.max(G.shake,0.35);
}
function fireBow(ship){
  if(ship.bowReload>0||ship.sinking) return false;
  ship.bowReload=BOW_RELOAD;
  if(ship.kind==='player'&&G.disguise){ setDisguise(false); toast('The black flag goes up.',1.6); }
  G.pending.push({at:G.t,ship,bow:true,z:0.55},{at:G.t+0.11,ship,bow:true,z:-0.55});
  if(ship===G.player) net.playerFired('bow',false,ship.guns);
  return true;
}
function launchBow(ship,xOff){
  if(ship.sinking) return;
  const h=ship.h, fx=Math.sin(h), fz=Math.cos(h), px=Math.cos(h), pz=-Math.sin(h);
  const x=ship.x+fx*8.6+px*xOff, z=ship.z+fz*8.6+pz*xOff, y=ship.y+2;
  const v=BALL_V*1.08+ship.speed;
  const m=new THREE.Mesh(ballGeo,ballMat); m.position.set(x,y,z); scene.add(m);
  G.balls.push({m,x,y,z,vx:fx*v+rand(-1,1),vy:rand(5.5,6.5),vz:fz*v+rand(-1,1),from:ship.capId,owner:ship.remote?'remote':'player',life:4,dmg:BOW_DMG});
  for(let i=0;i<3;i++) emit(pools.smoke,x+fx*rand(0,2),y+rand(0,.5),z+fz*rand(0,2),fx*rand(2,5)+rand(-1,1),rand(.6,1.4),fz*rand(2,5)+rand(-1,1),rand(1.4,2),.8,3);
  emit(pools.fire,x+fx*.6,y,z+fz*.6,fx*3,0,fz*3,0.16,0.8,1.6);
  const mine=ship===G.player, bd=Math.hypot(ship.x-G.player.x,ship.z-G.player.z);
  boom(mine?0.45:clamp(0.6-bd/300,0,0.45)); if(mine) G.shake=Math.max(G.shake,0.25);
  if(bd<160) flashLight.position.set(x+fx,y+0.6,z+fz); flashLight.distance=30; flashLight.intensity=Math.max(flashLight.intensity,2);
}
const KEG_GEO=new THREE.CylinderGeometry(0.9,0.9,1.6,10), KEG_BAND=new THREE.CylinderGeometry(0.95,0.95,0.18,10);
const KEG_MAT=lam(0x6b4423), KEG_BAND_MAT=lam(0x2a2622);
function dropKeg(){
  initAudio();
  if(!G.running||G.over||G.docked||G.paused) return;
  if(G.kegs<=0){ toast('Out of powder kegs. Buy more from a harbormaster.',2.2); return; }
  const p=G.player; if(G.kegList.length && G.t-G.kegList[G.kegList.length-1].born<0.6) return;
  G.kegs--;
  const k=makeKeg(p.x-Math.sin(p.h)*8.5,p.z-Math.cos(p.h)*8.5);
  k.kid=net.newId(); net.kegDropped(k);
  plop(0.4);
}
function makeKeg(x,z){
  const g=new THREE.Group();
  g.add(new THREE.Mesh(KEG_GEO,KEG_MAT));
  for(const y of [-0.5,0.5]){ const b=new THREE.Mesh(KEG_BAND,KEG_BAND_MAT); b.position.y=y; g.add(b); }
  const fuse=new THREE.Mesh(new THREE.SphereGeometry(0.22,6,4),new THREE.MeshBasicMaterial({color:0xff5a2a})); fuse.position.y=0.95; g.add(fuse);
  g.position.set(x,waveH(x,z,G.t),z); scene.add(g);
  const k={m:g,fuse,x,z,arm:1.4,life:45,born:G.t}; G.kegList.push(k); return k;
}
// Another captain's keg: it only goes off when its owner says so.
function addRemoteKeg(kid,x,z,owner){ if(G.kegList.some(k=>k.kid===kid)) return; const k=makeKeg(x,z); k.kid=kid; k.remote=true; k.owner=owner; }
function remoteKegBoom(kid){ const i=G.kegList.findIndex(k=>k.kid===kid); if(i<0) return; const k=G.kegList[i]; explodeKeg(k,G.t); scene.remove(k.m); G.kegList.splice(i,1); }
function explodeKeg(k,t){
  const y=waveH(k.x,k.z,t)+0.5;
  for(let i=0;i<26;i++) emit(pools.fire,k.x+rand(-1.5,1.5),y+rand(0,2),k.z+rand(-1.5,1.5),rand(-9,9),rand(4,14),rand(-9,9),rand(.35,.6),1.4,3.4,8);
  for(let i=0;i<10;i++) emit(pools.smoke,k.x+rand(-3,3),y+rand(0,3),k.z+rand(-3,3),rand(-2,2),rand(2,5),rand(-2,2),rand(2.5,3.5),2,6);
  splashAt(k.x,k.z,t,true); splashAt(k.x+2,k.z-2,t,true);
  flashLight.position.set(k.x,y+3,k.z); flashLight.distance=90; flashLight.intensity=7;
  const p=G.player, dp=Math.hypot(k.x-p.x,k.z-p.z);
  boom(clamp(1.1-dp/350,0.1,1)); noiseHit(clamp(0.8-dp/300,0,0.8),5000,200,1.4);
  G.shake=Math.max(G.shake,clamp(1.1-dp/80,0,1));
  if(!k.remote){
    net.kegBoom(k);
    for(const e of G.enemies){ if(e.sinking) continue; const d=Math.hypot(e.x-k.x,e.z-k.z); if(d<16) damage(e,Math.round(14+38*(1-d/16)),e.x,e.y+1.5,e.z); }
    if(!G.over && dp<12) damage(p,Math.round(28*(1-dp/12)),p.x,p.y+1.5,p.z);
  }else if(!G.over && dp<12 && net.pvp()){ net.hitBy(k.owner); damage(p,Math.round(28*(1-dp/12)),p.x,p.y+1.5,p.z); }
}
function updateKegs(dt,t){
  for(let i=G.kegList.length-1;i>=0;i--){
    const k=G.kegList[i]; k.arm-=dt; k.life-=dt;
    k.m.position.set(k.x,waveH(k.x,k.z,t)+0.2,k.z); k.m.rotation.z=Math.sin(t*1.7+i)*0.2; k.m.rotation.x=Math.cos(t*1.3+i)*0.15;
    k.fuse.visible=k.arm>0 ? true : (Math.floor(t*(k.life<6?8:3))%2===0);
    if(k.remote){ if(k.life<-10){ scene.remove(k.m); G.kegList.splice(i,1); } continue; } // its owner decides when it blows
    let boomNow=k.life<=0;
    if(!boomNow && k.arm<=0) for(const e of G.enemies){ if(!e.sinking && Math.hypot(e.x-k.x,e.z-k.z)<10.5){ boomNow=true; break; } }
    if(!boomNow && k.arm<=0 && net.pvp() && net.captainNear(k.x,k.z,10.5)) boomNow=true;
    if(boomNow){ explodeKeg(k,t); scene.remove(k.m); G.kegList.splice(i,1); }
  }
}

function hitTest(s,bx,by,bz){
  if(s.sinking) return false;
  const dx=bx-s.x, dz=bz-s.z, c=Math.cos(s.h), sn=Math.sin(s.h);
  const lx=dx*c-dz*sn, lz=dx*sn+dz*c, k=s.sc||1;
  return Math.abs(lx)<2.9*k && lz>-6.6*k && lz<7.6*k && by<s.y+4.2*k;
}
function damage(s,amt,bx,by,bz,sur){
  if(!G.running) return;
  s.hull-=amt; s.lastHit=G.t;
  for(let i=0;i<7;i++) emit(pools.wood,bx,by,bz,rand(-5,5),rand(4,10),rand(-5,5),1.4,1,1,20,rand(4,9));
  for(let i=0;i<2;i++) emit(pools.smoke,bx,by,bz,rand(-1,1),rand(1,2),rand(-1,1),1.6,.6,2.2);
  const dist=Math.hypot(s.x-G.player.x,s.z-G.player.z); crack(clamp(0.7-dist/250,0,0.7));
  if(s.puppet){ s.hull+=amt; G.lastCombat=G.t; net.reportHit(s,amt,bx,by,bz,sur); return; } // the host decides
  if(s.kind==='player'){
    G.lastCombat=G.t; const f=$('flash'); f.style.opacity='1'; setTimeout(()=>f.style.opacity='0',140); G.shake=Math.max(G.shake,0.5);
    if(Math.random()<0.3) loseCrew(1);
    if(s.hull<=0 && !G.over) gameOver();
    return;
  }
  G.lastCombat=G.t;
  if(s.fireship){ if(s.hull<=0) fireshipBlow(s); return; }
  if(s.hull<=0){ sinkShip(s,false); return; }
  if(s.kind==='ally'||s.released) return;
  if(!s.struck && (s.hull<=s.maxHull*0.25 || (sur && s.kind!=='navy' && s.hull<=s.maxHull*0.65))){
    s.struck=true; s.mesh.flag.visible=false;
    if(!net.struckBy(s,sur)) toast(({navy:'The navy frigate',merchant:'The merchant',galleon:'The treasure galleon'}[s.kind])+(sur?' is caught with her guns cold and strikes at once!':' strikes her colors.')+' Come alongside slowly to board.',3.4);
  }
}
function sinkShip(s,looted){
  if(s.sinking) return; s.sinking=0.001;
  if(s===G.galleon) G.galleon=null;
  if(net.claimSink(s)) return; // another captain fired the last shot
  if(s.kind==='ally'){ if(s.ownerCap!=null) return; if(s===G.ally){ G.ally=null; G.allyQuest=false; } addMorale(-5); toast('The Swallow goes down with all hands.',2.8); return; }
  if(s.released){ G.notoriety+=0.3; return; }
  G.notoriety+=({navy:1,merchant:0.55,galleon:2}[s.kind])*(G.letter&&s.kind!=='navy'?0.5:1);
  if(s.coin>0){ G.lastPrizeDay=G.day; addMorale(4); }
  if(looted){
    G.boarded++; G.gold+=s.coin;
    const {got,lost}=stow(s.cargo);
    G.player.hull=Math.min(G.player.maxHull,G.player.hull+15);
    toast(`Plundered · +${s.coin} doubloons, ${got} crates stowed`+(lost?` (${lost} left, hold full)`:''),3.2);
  }else{
    G.sunk++; const c=Math.round(s.coin*0.6); G.gold+=c; s.coin=0;
    // part of her cargo floats free
    let adrift=0;
    for(const id in s.cargo){ let n=Math.round(s.cargo[id]*0.45); while(n>0){ const u=Math.min(n,1+Math.floor(Math.random()*3)); spawnCrate(s.x+rand(-6,6),s.z+rand(-6,6),id,u); n-=u; adrift++; } }
    toast(`${({navy:'Frigate',merchant:'Merchant',galleon:'Treasure galleon'})[s.kind]} sunk · +${c} doubloons`+(adrift?'. Cargo adrift.':''),2.8);
  }
}
const CRATE_GEO=new THREE.BoxGeometry(1.4,1.1,1.4), CRATE_MAT=lam(0x9a6d3c);
function spawnCrate(x,z,id,units,cid,vx,vz){
  const m=new THREE.Mesh(CRATE_GEO,CRATE_MAT); m.rotation.y=rand(0,TAU); scene.add(m);
  const c={m,x,z,id,units,life:75,vx:vx??rand(-.6,.6),vz:vz??rand(-.6,.6),cid:cid??net.newId()};
  G.crates.push(c); if(cid==null) net.crateSpawned(c); return c;
}
// Another captain took some or all of a crate.
function setCrateUnits(cid,units){ const i=G.crates.findIndex(c=>c.cid===cid); if(i<0) return; const c=G.crates[i]; c.units=units; if(units<=0){ scene.remove(c.m); G.crates.splice(i,1); } }
function updateCrates(dt,t){
  const p=G.player;
  for(let i=G.crates.length-1;i>=0;i--){
    const c=G.crates[i]; c.life-=dt; c.x+=c.vx*dt; c.z+=c.vz*dt;
    c.m.position.set(c.x,waveH(c.x,c.z,t)+0.15,c.z); c.m.rotation.y+=dt*0.5; c.m.rotation.z=Math.sin(t*1.3+i)*0.15;
    let gone=c.life<=0;
    if(!gone && !G.over && Math.hypot(c.x-p.x,c.z-p.z)<7.5){
      const room=capacity()-holdCount();
      if(room>0){ const take=Math.min(room,c.units); G.hold[c.id]=(G.hold[c.id]||0)+take; c.units-=take; toast(`+${take} ${GOOD[c.id].name}`,1.4); plop(0.3); net.crateTaken(c); if(c.units<=0) gone=true; }
      else if(G.t-G.fullT>4){ G.fullT=G.t; toast('Hold full. Sell cargo in port.',2); }
    }
    if(gone){ scene.remove(c.m); G.crates.splice(i,1); }
  }
}
function gameOver(){
  if(G.over) return;
  G.over=true; G.overT=0; G.player.sinking=0.001; G.aim=0; net.captainSunk();
  if(G.gold>best){ best=G.gold; try{localStorage.setItem('sc-best',String(best));}catch(e){} }
  legacy.best=Math.max(legacy.best,G.gold); legacy.careers=(legacy.careers||0)+1; saveLegacy(); clearSave();
}
function showGameOver(){
  $('ovTitle').textContent='Gone to the deep';
  const n=holdCount(), why=G.crew<=0?'with no one left to sail her':`on day ${G.day}`+(n?` with ${n} crates in the hold`:'');
  $('ovBody').textContent=`Your ship went down ${why}. Her coin, her cargo and her upgrades are on the bottom now. Drake himself was buried at sea off Portobelo in 1596, in a lead coffin.`;
  const st=$('ovStats'); st.hidden=false;
  st.innerHTML=`<div><span class="lbl">Doubloons</span><strong>${G.gold}</strong></div><div><span class="lbl">Days</span><strong>${G.day}</strong></div><div><span class="lbl">Prizes</span><strong>${G.sunk+G.boarded}</strong></div><div><span class="lbl">Best</span><strong>${legacy.best}</strong></div>`;
  const lg=$('ovLegacy'); lg.hidden=false;
  lg.textContent=legacy.strongbox?`The Crown still holds ${legacy.strongbox.toLocaleString()} doubloons for your next captain at Port Ashwell.`:'Next time, lodge coin with the Crown at Port Ashwell. It survives a sinking.';
  $('newBtn').hidden=true;
  $('startBtn').textContent='Sign on a new captain';
  $('overlay').hidden=false; $('startBtn').focus();
}

/* ---------- input ---------- */
const keys={}; let helmAngle=0, helmHeld=false; const HELM_MAX=240;
addEventListener('keydown',e=>{
  if(e.repeat) { keys[e.code]=true; return; }
  keys[e.code]=true;
  if(G.paused){ const m=/^(?:Digit|Numpad)([1-4])$/.exec(e.code); if(m) chooseEvent(+m[1]-1); return; }
  if(!G.running||G.over) return;
  if(G.docked){ if(e.code==='Escape') castOff(); return; }
  if(e.code==='KeyW'||e.code==='ArrowUp') setSail(sailLevel+1);
  if(e.code==='KeyS'||e.code==='ArrowDown') setSail(sailLevel-1);
  if(e.code==='KeyQ') startAim(1);
  if(e.code==='KeyE') startAim(-1);
  if(e.code==='Space'){ e.preventDefault(); playerBow(); }
  if(e.code==='KeyX') dropKeg();
  if(e.code==='KeyF' && !$('dockBtn').hidden) dockOrLand();
  if(e.code==='KeyC') toggleColors();
});
addEventListener('keyup',e=>{ keys[e.code]=false; if(e.code==='KeyQ') releaseAim(1); if(e.code==='KeyE') releaseAim(-1); });
// ---- Mouse (PC): hold right-click on a side to aim, release to fire; left-click fires that side at once;
// middle-click fires the bow chasers; the scroll wheel sets sail.
const seaEl=$('sea');
let mouseAim=0, wheelT=0;
const sideAt=e=>e.clientX<innerWidth/2?1:-1; // camera rides astern, so the left of the screen is port
seaEl.addEventListener('contextmenu',e=>e.preventDefault());
seaEl.addEventListener('pointerdown',e=>{
  if(e.pointerType!=='mouse') return;
  initAudio();
  if(!G.running||G.over||G.docked||G.paused) return;
  if(e.button===2){ e.preventDefault(); mouseAim=sideAt(e); startAim(mouseAim); try{seaEl.setPointerCapture(e.pointerId);}catch(_){} }
  else if(e.button===0){ if(mouseAim){ const s=mouseAim; mouseAim=0; releaseAim(s); } else playerFire(sideAt(e)); }
  else if(e.button===1){ e.preventDefault(); playerBow(); }
});
seaEl.addEventListener('pointerup',e=>{ if(e.pointerType==='mouse'&&e.button===2&&mouseAim){ const s=mouseAim; mouseAim=0; releaseAim(s); } });
seaEl.addEventListener('pointercancel',()=>{ if(mouseAim&&G.aim===mouseAim) G.aim=0; mouseAim=0; });
seaEl.addEventListener('wheel',e=>{
  e.preventDefault();
  if(!G.running||G.over||G.docked||G.paused||performance.now()<wheelT||!e.deltaY) return;
  wheelT=performance.now()+180; setSail(sailLevel+(e.deltaY<0?1:-1));
},{passive:false});
function setSail(l){ sailLevel=clamp(l,0,2); $('sailTxt').textContent=SAIL_NAMES[sailLevel]; }
function playerFire(side){ initAudio(); if(G.running&&!G.over&&!G.docked&&!G.paused) fire(G.player,side); }
$('sailUp').addEventListener('pointerdown',e=>{e.preventDefault(); initAudio(); setSail(sailLevel+1);});
$('sailDown').addEventListener('pointerdown',e=>{e.preventDefault(); initAudio(); setSail(sailLevel-1);});
function startAim(side){ initAudio(); if(!G.running||G.over||G.docked||G.paused) return; G.aim=side; G.aimSide=side; }
function releaseAim(side){ if(G.aim!==side) return; G.aim=0; playerFire(side); }
function playerBow(){ initAudio(); if(G.running&&!G.over&&!G.docked&&!G.paused) fireBow(G.player); }
for(const [id,side] of [['portBtn',1],['stbdBtn',-1]]){
  const el=$(id);
  el.addEventListener('pointerdown',e=>{ e.preventDefault(); try{el.setPointerCapture(e.pointerId);}catch(_){} startAim(side); });
  el.addEventListener('pointerup',e=>{ e.preventDefault(); releaseAim(side); });
  el.addEventListener('pointercancel',()=>{ if(G.aim===side) G.aim=0; });
}
$('bowBtn').addEventListener('pointerdown',e=>{ e.preventDefault(); playerBow(); });
$('kegBtn').addEventListener('pointerdown',e=>{ e.preventDefault(); dropKeg(); });
$('bowBtn').addEventListener('click',e=>{ if(e.detail===0) playerBow(); });
$('kegBtn').addEventListener('click',e=>{ if(e.detail===0) dropKeg(); });
$('colorsBtn').addEventListener('pointerdown',e=>{ e.preventDefault(); toggleColors(); });
$('colorsBtn').addEventListener('click',e=>{ if(e.detail===0) toggleColors(); });
for(const id of ['sailUp','sailDown','portBtn','stbdBtn','bowBtn','kegBtn','colorsBtn']) $(id).addEventListener('keydown',e=>{ if(e.code==='Enter'||e.code==='Space'){ e.stopPropagation(); }});
$('sailUp').addEventListener('click',e=>{ if(e.detail===0) setSail(sailLevel+1); });
$('sailDown').addEventListener('click',e=>{ if(e.detail===0) setSail(sailLevel-1); });
$('portBtn').addEventListener('click',e=>{ if(e.detail===0) playerFire(1); });
$('stbdBtn').addEventListener('click',e=>{ if(e.detail===0) playerFire(-1); });
(function helm(){
  const el=$('helm'); let id=null, x0=0;
  const spokes=$('spokes'); for(let i=0;i<8;i++){ const a=i/8*TAU; const l=document.createElementNS('http://www.w3.org/2000/svg','line');
    l.setAttribute('x1',Math.sin(a)*9); l.setAttribute('y1',Math.cos(a)*9); l.setAttribute('x2',Math.sin(a)*44); l.setAttribute('y2',Math.cos(a)*44); spokes.appendChild(l); }
  // the wheel turns like a real helm: track the finger's angle around the hub and accumulate it
  let last=null;
  const angAt=e=>{ const r=el.getBoundingClientRect(), cx=r.left+r.width/2, cy=r.top+r.height/2, dx=e.clientX-cx, dy=e.clientY-cy;
    return {a:Math.atan2(dy,dx), d:Math.hypot(dx,dy)}; };
  el.addEventListener('pointerdown',e=>{ e.preventDefault(); initAudio(); id=e.pointerId; helmHeld=true; last=angAt(e); try{el.setPointerCapture(id);}catch(_){} });
  el.addEventListener('pointermove',e=>{ if(e.pointerId!==id) return; const n=angAt(e);
    if(n.d>14 && last.d>14){ helmAngle=clamp(helmAngle+wrap(n.a-last.a)*180/PI,-HELM_MAX,HELM_MAX); }
    last=n; });
  const end=e=>{ if(e.pointerId!==id) return; id=null; helmHeld=false; };
  el.addEventListener('pointerup',end); el.addEventListener('pointercancel',end);
})();
function renderTitle(){
  const sv=loadSave(), sb=$('startBtn'), nb=$('newBtn');
  if(sv){ sb.textContent=`Continue · Day ${sv.day} · ${Number(sv.gold).toLocaleString()} doubloons`; nb.hidden=false; nb.textContent='New voyage'; nb.dataset.armed=''; }
  else { sb.textContent='Set sail'; nb.hidden=true; }
  const lg=$('ovLegacy'); lg.hidden=!legacy.strongbox; lg.textContent=legacy.strongbox?`The Crown holds ${legacy.strongbox.toLocaleString()} doubloons for you at Port Ashwell.`:'';
}
$('startBtn').addEventListener('click',()=>{ initAudio(); startGame(G.over?null:loadSave()); });
$('newBtn').addEventListener('click',()=>{ const nb=$('newBtn');
  if(!nb.dataset.armed){ nb.dataset.armed='1'; nb.textContent='Tap again to abandon your saved voyage'; return; }
  initAudio(); clearSave(); startGame(null); });
const encodeSave=o=>btoa(unescape(encodeURIComponent(JSON.stringify(o))));
const decodeSave=c=>JSON.parse(decodeURIComponent(escape(atob(c.trim()))));
$('copySave').addEventListener('click',()=>{
  const sv=loadSave(), msg=$('codeMsg'), ta=$('saveCode');
  if(!sv){ msg.textContent='No voyage is saved yet. Set sail first.'; return; }
  const code=encodeSave(sv); ta.value=code;
  const fallback=()=>{ ta.focus(); ta.select(); msg.textContent='Select the code in the box and copy it somewhere safe.'; };
  try{ navigator.clipboard.writeText(code).then(()=>{ msg.textContent='Save code copied. Paste it somewhere safe.'; },fallback); }catch(e){ fallback(); }
});
$('loadCode').addEventListener('click',()=>{
  const msg=$('codeMsg'); let sv=null;
  try{ sv=decodeSave($('saveCode').value); }catch(e){}
  if(!sv||sv.v!==1||typeof sv.gold!=='number'){ msg.textContent='That code could not be read. Paste the whole code and try again.'; return; }
  saveJSON(SAVE_KEY,sv); msg.textContent=''; initAudio(); startGame(sv);
});

/* ---------- port screen ---------- */
function dock(pt){
  if(!pt||G.docked) return;
  G.docked=pt; G.canDock=null; $('dockBtn').hidden=true; $('boardWrap').hidden=true; G.toastT=0; $('toast').classList.remove('show');
  G.rigDmg=0; G.aim=0; addMorale(5); if(G.disguise) setDisguise(false);
  let pil='';
  if(G.morale<45 && holdCount()>0 && Math.random()<0.4){ let n=0; for(const id in G.hold){ const k=Math.floor(G.hold[id]*0.15); G.hold[id]-=k; n+=k; if(G.hold[id]<=0) delete G.hold[id]; }
    if(n) pil=`${n} crates walked ashore into the taverns before you could sell them. A happier crew steals less.`; }
  // the navy gives the harbor a wide berth
  for(let i=G.enemies.length-1;i>=0;i--){ const e=G.enemies[i]; if(e.kind==='navy' && !e.sinking && Math.hypot(e.x-pt.x,e.z-pt.z)<260){ removeShip(e); G.enemies.splice(i,1); } }
  for(let i=G.pending.length-1;i>=0;i--) if(G.pending[i].ship!==G.player) G.pending.splice(i,1);
  $('portName').textContent=pt.name; $('portBlurb').textContent=pt.blurb;
  G.portTab=holdCount()?'market':'yard'; renderPort();
  $('port').hidden=false; $('castOff').focus();
  if(pil) setTimeout(()=>toast(pil,3.6),50);
  if(pt===ports[0]){ if(G.letter && G.day-G.lastAshwellDay>=12) setTimeout(queenEvent,60); G.lastAshwellDay=G.day; }
  saveGame(true);
}
function castOff(){
  if(!G.docked) return; const pt=G.docked; G.docked=null; $('port').hidden=true;
  const p=G.player; p.x=pt.x; p.z=pt.z; p.h=pt.a; setSail(1); G.hailed=pt; G.leftPort=pt; G.lastCombat=G.t-10; saveGame(true);
}
function sell(id,n){
  const pt=G.docked; let got=0;
  for(let k=0;k<n && (G.hold[id]||0)>0;k++){ got+=priceAt(pt,id); G.hold[id]--; pt.glut[id]*=0.985; }
  if(!G.hold[id]) delete G.hold[id];
  if(G.letter){ got=Math.round(got*0.9); }
  G.gold+=got; if(got) noiseHit(0.25,5000,2000,0.12);
  return got;
}
function renderPort(){
  const pt=G.docked, p=G.player, body=$('portBody');
  $('portGold').textContent=G.gold.toLocaleString();
  $('portHold').textContent=`${holdCount()}/${capacity()}`;
  $('portHull').textContent=`${Math.round(p.hull/p.maxHull*100)}%`;
  document.querySelectorAll('.tabs button').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===G.portTab)));
  let h='';
  if(G.portTab==='market'){
    h+=`<div class="mrow head"><span>Cargo</span><span class="num">Held</span><span class="num">Price</span><span></span></div>`;
    let total=0;
    for(const g of GOODS){
      const q=G.hold[g.id]||0, pr=priceAt(pt,g.id), m=pt.mult[g.id]*pt.glut[g.id];
      const tag=m>=1.2?['up','In demand here']:m<=0.85?['down','Poor market']:['','Fair price'];
      for(let k=0,gl=pt.glut[g.id];k<q;k++){ total+=Math.max(1,Math.round(g.base*pt.mult[g.id]*gl)); gl*=0.985; }
      h+=`<div class="mrow"><div class="gname"><strong>${g.name}</strong><small class="${tag[0]}">${tag[1]}</small></div><div class="num">${q}</div><div class="num price">${pr}</div>
        <div class="acts"><button type="button" class="pbtn" data-sell="${g.id}" data-n="1" ${q?'':'disabled'}>Sell 1</button><button type="button" class="pbtn" data-sell="${g.id}" data-n="999" ${q?'':'disabled'}>All</button></div></div>`;
    }
    h+=`<button type="button" class="pbtn gold wide" data-sellall="1" ${holdCount()?'':'disabled'}>Sell whole hold · +${total} doubloons</button>`;
    h+=`<p class="note">Prices drop as you flood a market and recover over time. Silver rides as ballast: the first ${BALLAST} bars take no room in the hold.${G.letter?' Under your letter of reprisal the Crown takes a tenth of every sale.':''}</p>`;
  }else if(G.portTab==='yard'){
    for(const id of ['hull','guns','powder','rig','hold']){
      const u=UP[id], lv=G.up[id], max=lv>=3, cost=max?0:UP_COST[lv];
      const pips=[1,2,3].map(i=>`<i class="${i<=lv?'on':''}"></i>`).join('');
      h+=`<div class="urow"><div class="uinfo"><strong>${u.name}</strong><div class="pips">${pips}</div><span>${max?u.fmt(u.vals[lv]):`${u.fmt(u.vals[lv])} → ${u.fmt(u.vals[lv+1])}`}</span></div>
        <button type="button" class="pbtn ${!max&&G.gold>=cost?'gold':''}" data-up="${id}" ${max||G.gold<cost?'disabled':''}>${max?'Finest':`Buy · ${cost}`}</button></div>`;
    }
    h+=`<p class="note">Upgrades stay with your ship until she sinks.</p>`;
  }else if(G.portTab==='harbor'){
    const miss=Math.ceil(p.maxHull-p.hull), cost=Math.ceil(miss*0.8);
    const can=Math.min(miss,Math.floor(G.gold/0.8));
    h+=`<div class="urow"><div class="uinfo"><strong>Repair the hull</strong><span>${miss?`${miss} points of damage · 0.8 doubloons a point`:'Sound and watertight'}</span></div>
      <button type="button" class="pbtn ${miss&&G.gold>=cost?'gold':''}" data-repair="1" ${!miss||can<=0?'disabled':''}>${!miss?'Done':G.gold>=cost?`Repair · ${cost}`:`Patch ${can} · ${Math.ceil(can*0.8)}`}</button></div>`;
    h+=`<div class="urow"><div class="uinfo"><strong>Powder kegs</strong><span>You carry ${G.kegs} of ${MAX_KEGS}. Drop astern; they blow when a ship comes near.</span></div>
      <button type="button" class="pbtn ${G.kegs<MAX_KEGS&&G.gold>=KEG_COST?'gold':''}" data-keg="1" ${G.kegs>=MAX_KEGS||G.gold<KEG_COST?'disabled':''}>${G.kegs>=MAX_KEGS?'Full':`Buy · ${KEG_COST}`}</button></div>`;
    const sk=Math.floor(G.notoriety+0.5), bc=Math.round(pt.bribe*(1+Math.max(0,sk-1))*(G.knighted?0.5:1));
    h+=`<div class="urow"><div class="uinfo"><strong>Lie low</strong><span>${sk?`Pay off the harbormaster to lose one skull of notoriety. You carry ${sk}.`:'Nobody is hunting you. Yet.'}</span></div>
      <button type="button" class="pbtn ${sk&&G.gold>=bc?'gold':''}" data-bribe="${bc}" ${!sk||G.gold<bc?'disabled':''}>${sk?`Bribe · ${bc}`:'Clean'}</button></div>`;
    if(pt===ports[0]){
      h+=`<div class="urow"><div class="uinfo"><strong>Letter of reprisal</strong><span>${G.letter?'You sail as a privateer. Spanish prizes cost half the notoriety, and the Crown takes a tenth of every sale.':'Sail as a privateer, not a pirate: Spanish prizes cost half the notoriety, but the Crown takes a tenth of every sale. Needed for a knighthood.'}</span></div>
        <button type="button" class="pbtn ${!G.letter&&G.gold>=LETTER_COST?'gold':''}" data-letter="1" ${G.letter||G.gold<LETTER_COST?'disabled':''}>${G.letter?'Held':`Buy · ${LETTER_COST}`}</button></div>`;
      const cut=Math.round(crownCut()*100);
      h+=`<div class="urow"><div class="uinfo"><strong>The Crown's strongbox</strong><span>Holds ${legacy.strongbox.toLocaleString()}. Lodged coin survives a sinking; the Crown keeps ${cut}% of each deposit. ${G.knighted?'You are a knight of the realm.':`Lodge ${KNIGHT_SUM.toLocaleString()} in total while holding a letter to be knighted (${G.lodged.toLocaleString()} so far).`}</span></div>
        <div class="acts"><button type="button" class="pbtn" data-deposit="1" ${G.gold<10?'disabled':''}>Lodge all</button><button type="button" class="pbtn" data-withdraw="1" ${legacy.strongbox<=0?'disabled':''}>Withdraw</button></div></div>`;
      h+=`<p class="note">The Sea Dogs raided under letters of reprisal, which let Elizabeth I deny them whenever Spain complained. Her share of Drake's plunder was greater than the Crown's income for a whole year.</p>`;
    }else h+=`<p class="note">Notoriety brings more navy frigates. ${pt.name==='Bramble Cay'?'Silence is cheap in this cove.':'Bramble Cay sells silence for less.'} Port Ashwell sells letters of reprisal and keeps the Crown's strongbox.</p>`;
  }else{
    const mc=maxCrew(), wage=pt.name==='Bramble Cay'?8:12, n=Math.min(5,mc-G.crew), cost=n*wage;
    h+=`<div class="urow"><div class="uinfo"><strong>Sign on hands</strong><span>${G.crew} of ${mc} berths filled. Your guns want ${crewNeeded()} hands to fire at full speed; boarding a galleon takes 16.</span></div>
      <button type="button" class="pbtn ${n>0&&G.gold>=cost?'gold':''}" data-recruit="${n}" data-cost="${cost}" ${n<=0||G.gold<cost?'disabled':''}>${n<=0?'Full':`Sign ${n} · ${cost}`}</button></div>`;
    const share=Math.max(1,Math.ceil(G.gold*0.1));
    h+=`<div class="urow"><div class="uinfo"><strong>Pay out shares</strong><span>A tenth of the purse, split among the crew. Morale is ${Math.round(G.morale)}% (${moraleWord(G.morale).toLowerCase()}); this adds 25.</span></div>
      <button type="button" class="pbtn ${G.gold>=50&&G.morale<95?'gold':''}" data-share="${share}" ${G.gold<50||G.morale>=95?'disabled':''}>Pay · ${share}</button></div>`;
    const rc=G.crew*2;
    h+=`<div class="urow"><div class="uinfo"><strong>Stand the crew a round</strong><span>Cheaper than shares. Morale +12.</span></div>
      <button type="button" class="pbtn" data-round="${rc}" ${G.gold<rc||G.morale>=95?'disabled':''}>Buy · ${rc}</button></div>`;
    const capS=storesCap(), miss=Math.max(0,Math.ceil(capS-G.stores)), units=Math.min(miss,Math.floor(G.gold/1.5)), sc=Math.ceil(units*1.5);
    h+=`<div class="urow"><div class="uinfo"><strong>Provisions</strong><span>Biscuit, salt beef and water for ${plural(storeDays(),'day','days')} (${Math.floor(G.stores)} of ${capS} casks). Run out and scurvy follows.</span></div>
      <button type="button" class="pbtn ${units>0?'gold':''}" data-stores="${units}" data-cost="${sc}" ${units<=0?'disabled':''}>${miss<=0?'Full':units<miss?`Buy ${units} · ${sc}`:`Fill · ${sc}`}</button></div>`;
    h+=`<div class="urow"><div class="uinfo"><strong>A pilot's rumor</strong><span>${G.galleon?'A treasure galleon is already at sea. Check your chart.':'A Spanish pilot in his cups swears a treasure galleon is due through these waters. His sober price is 60 doubloons.'}</span></div>
      <button type="button" class="pbtn" data-rumor="1" ${G.galleon||G.gold<60?'disabled':''}>Buy · 60</button></div>`;
    h+=`<p class="note">Drake's crews rarely died of scurvy, unusual for the time, and every man got a share of the plunder. He was also quick to make an example of anyone who challenged him.</p>`;
  }
  body.innerHTML=h;
}
document.querySelector('.tabs').addEventListener('click',e=>{ const b=e.target.closest('button[data-tab]'); if(!b) return; G.portTab=b.dataset.tab; renderPort(); $('portBody').scrollTop=0; });
$('portBody').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b||b.disabled||!G.docked) return;
  if(b.dataset.sell) sell(b.dataset.sell,+b.dataset.n);
  else if(b.dataset.sellall){ for(const g of GOODS) if(G.hold[g.id]) sell(g.id,999); }
  else if(b.dataset.up){ const id=b.dataset.up, lv=G.up[id]; if(lv<3 && G.gold>=UP_COST[lv]){ G.gold-=UP_COST[lv]; G.up[id]++; applyStats(false); noiseHit(0.3,2500,600,0.25); } }
  else if(b.dataset.repair){ const p=G.player, miss=Math.ceil(p.maxHull-p.hull), n=Math.min(miss,Math.floor(G.gold/0.8)); if(n>0){ G.gold-=Math.ceil(n*0.8); p.hull=Math.min(p.maxHull,p.hull+n); } }
  else if(b.dataset.keg){ if(G.kegs<MAX_KEGS && G.gold>=KEG_COST){ G.gold-=KEG_COST; G.kegs++; } }
  else if(b.dataset.bribe){ const c=+b.dataset.bribe; if(G.gold>=c){ G.gold-=c; G.notoriety=Math.max(0,G.notoriety-1); } }
  else if(b.dataset.letter){ if(!G.letter&&G.gold>=LETTER_COST){ G.gold-=LETTER_COST; G.letter=true; } }
  else if(b.dataset.deposit){ const amt=G.gold; legacy.strongbox+=Math.floor(amt*(1-crownCut())); G.lodged+=amt; G.gold=0; saveLegacy();
    if(!G.knighted && G.letter && G.lodged>=KNIGHT_SUM){ renderPort(); saveGame(); knightEvent(); return; } }
  else if(b.dataset.withdraw){ G.gold+=legacy.strongbox; legacy.strongbox=0; saveLegacy(); }
  else if(b.dataset.recruit){ const n=+b.dataset.recruit, c=+b.dataset.cost; if(n>0&&G.gold>=c){ G.gold-=c; G.crew+=n; } }
  else if(b.dataset.share){ const c=+b.dataset.share; if(G.gold>=c){ G.gold-=c; addMorale(25); } }
  else if(b.dataset.round){ const c=+b.dataset.round; if(G.gold>=c){ G.gold-=c; addMorale(12); } }
  else if(b.dataset.stores){ const n=+b.dataset.stores, c=+b.dataset.cost; if(n>0&&G.gold>=c){ G.gold-=c; G.stores+=n; } }
  else if(b.dataset.rumor){ if(!G.galleon&&G.gold>=60){ G.gold-=60; spawnGalleon(); } }
  renderPort(); saveGame();
});
$('castOff').addEventListener('click',castOff);
function dockOrLand(){ initAudio(); if(G.paused) return; if(G.canDock) dock(G.canDock); else if(G.canLand) landEvent(G.canLand); }
$('dockBtn').addEventListener('click',dockOrLand);

/* ---------- voyage: crew, stores, morale, days, saving ---------- */
const DAY_LEN=50, SAVE_KEY='sc-save-v1', LEGACY_KEY='sc-legacy-v1';
const maxCrew=()=>50+10*G.up.hull;
const crewNeeded=()=>6+(G.player?G.player.guns:3)*4;
const storesCap=()=>30+15*G.up.hold;
const eatRate=()=>Math.max(1,G.crew)*0.05;
const storeDays=()=>Math.floor(G.stores/eatRate());
const moraleWord=m=>m>=70?'Eager':m>=45?'Steady':m>=25?'Grumbling':'Mutinous';
const plural=(n,a,b)=>`${n} ${n===1?a:b}`;
function addMorale(v){ G.morale=clamp(G.morale+v,0,100); }
function loseCrew(n){ n=Math.min(Math.max(0,Math.round(n)),G.crew); if(n<=0) return 0; G.crew-=n; addMorale(-1.5*n); return n; }
function reloadMul(){ return clamp(crewNeeded()/Math.max(1,G.crew),1,2.5)*(G.morale<25?1.15:1); }
function dayTick(){
  G.day++;
  G.stores=Math.max(0,G.stores-eatRate());
  addMorale(-2-(G.day-G.lastPrizeDay>3?3:0)-(G.storm>0.5?3:0));
  if(G.stores<=0){
    const n=loseCrew(Math.max(1,G.crew*0.07)); addMorale(-10);
    toast(`Scurvy in the forecastle. ${plural(n,'hand','hands')} lost. Find fresh stores.`,3.4);
  }else if(storeDays()<=3) toast(`Stores for ${plural(storeDays(),'day','days')}. Make for port or a spring.`,3);
}
function enemyNear(r){ const p=G.player; return G.enemies.some(e=>!e.sinking&&!e.struck&&!e.released&&!e.fireship&&(e.kind==='navy'||e.kind==='galleon')&&Math.hypot(e.x-p.x,e.z-p.z)<r); }
function nearestWarship(s,range){ let b=null,bd=range; for(const e of G.enemies){ if(e===s||e.sinking||e.struck||e.released||e.fireship||(e.kind!=='navy'&&e.kind!=='galleon')) continue; const d=Math.hypot(e.x-s.x,e.z-s.z); if(d<bd){bd=d;b=e;} } return b; }

function loadJSON(k){ try{ const s=localStorage.getItem(k); return s?JSON.parse(s):null; }catch(e){ return null; } }
function saveJSON(k,v){ try{ localStorage.setItem(k,JSON.stringify(v)); return true; }catch(e){ return false; } }
const legacy=Object.assign({strongbox:0,best:0,careers:0},loadJSON(LEGACY_KEY)||{});
legacy.best=Math.max(legacy.best||0,best);
function saveLegacy(){ saveJSON(LEGACY_KEY,legacy); }
function serialize(){ const p=G.player; return {v:1,at:Date.now(),gold:G.gold,sunk:G.sunk,boarded:G.boarded,hold:G.hold,up:G.up,kegs:G.kegs,notoriety:G.notoriety,
  crew:G.crew,morale:Math.round(G.morale),stores:G.stores,day:G.day,dayT:G.dayT,lastPrizeDay:G.lastPrizeDay,lastMutinyDay:G.lastMutinyDay,cache:G.cache,
  hull:p.hull,x:p.x,z:p.z,h:p.h,sail:sailLevel,charted:islands.map(i=>i.charted?1:0),landed:islands.map(i=>i.landed?1:0),glut:ports.map(pt=>pt.glut),letter:G.letter,knighted:G.knighted,lodged:G.lodged,lastAshwellDay:G.lastAshwellDay,lastAllyDay:G.lastAllyDay,draque:G.draque}; }
function saveGame(loud){
  if(!G.running||G.over||!G.player) return;
  if(saveJSON(SAVE_KEY,serialize()) && loud){ const el=$('saveTag'); el.classList.add('show'); clearTimeout(saveGame.t); saveGame.t=setTimeout(()=>el.classList.remove('show'),1400); }
}
function loadSave(){ const s=loadJSON(SAVE_KEY); return s&&s.v===1?s:null; }
function clearSave(){ try{ localStorage.removeItem(SAVE_KEY); }catch(e){} }
addEventListener('pagehide',()=>saveGame());
document.addEventListener('visibilitychange',()=>{ if(document.hidden) saveGame(); });

/* ---------- islands: names, charting, landing ---------- */
const ISLE_NAMES=['Halfmoon Key','Gull Rock','Thimble Isle','Widow\'s Reef','Fortune\'s Rest','Saltmarsh Key','Corsair\'s Tooth','Turtle Bank','Sorrow Cay','Isla Verde','Cape Lantern','Bitter Shoal'];
(function nameIslands(){
  const rng=mulberry(4242); let n=0;
  const kinds=['spring','islanders','wreck','spring','fever','wreck','islanders','cimarron'];
  islands.forEach((isl,i)=>{ isl.idx=i; const pt=ports.find(q=>q.isl===isl);
    if(pt){ isl.name=pt.name; isl.kind='port'; } else { isl.name=ISLE_NAMES[n++%ISLE_NAMES.length]; isl.kind=kinds[Math.floor(rng()*kinds.length)]; }
    isl.charted=isl.kind==='port'; isl.landed=false; });
})();
function chartNearest(from,n){
  const list=islands.filter(i=>!i.charted).sort((a,b)=>Math.hypot(a.x-from.x,a.z-from.z)-Math.hypot(b.x-from.x,b.z-from.z)).slice(0,n);
  list.forEach(i=>i.charted=true); return list.length;
}

/* ---------- ship's log: dilemmas ---------- */
let evOpts=[];
function openEvent(ev){
  G.paused=true; G.aim=0; helmHeld=false; G.board=0;
  $('evKicker').textContent=ev.kicker||`Day ${G.day} · Ship's log`;
  $('evTitle').textContent=ev.title; $('evBody').textContent=ev.body;
  const n=$('evNote'); n.hidden=!ev.note; n.querySelector('span').textContent=ev.note||'';
  const box=$('evOpts'); box.innerHTML=''; evOpts=ev.options;
  ev.options.forEach((o,i)=>{ const b=document.createElement('button'); b.type='button'; b.className='eopt'; b.disabled=!!o.disabled;
    b.innerHTML='<strong></strong><small></small>'; b.querySelector('strong').textContent=`${i+1}. ${o.label}`; b.querySelector('small').textContent=o.hint||'';
    b.addEventListener('click',()=>chooseEvent(i)); box.appendChild(b); });
  $('evDone').hidden=true; $('event').hidden=false;
  setTimeout(()=>{ const f=box.querySelector('button:not(:disabled)'); if(f) f.focus(); },30);
}
function chooseEvent(i){
  const o=evOpts[i]; if(!o||o.disabled) return;
  evOpts=[];
  const out=o.fn?o.fn():null;
  if(out){ $('evBody').textContent=out; $('evOpts').innerHTML=''; $('evNote').hidden=true; $('evDone').hidden=false; $('evDone').focus(); }
  else closeEvent();
}
function closeEvent(){ $('event').hidden=true; G.paused=false; last=performance.now(); saveGame(true); }
$('evDone').addEventListener('click',closeEvent);

function mutinyEvent(){
  G.lastMutinyDay=G.day;
  const pay=G.crew*6, recent=G.day-G.lastPrizeDay<=2, odds=recent?65:40;
  openEvent({title:'Mutterings below decks',
    body:`A boatswain's mate named Haskett has the crew saying you will drown them all for nothing. ${G.crew} hands are watching to see what you do.`,
    note:'At Port San Julián in 1578 Drake had Thomas Doughty tried for mutiny and beheaded, then told the crew that gentlemen must haul and draw with the mariners.',
    options:[
      {label:'Try him and hang him',hint:'Lose 1 hand. Morale steadies at 55%.',fn:()=>{ G.crew=Math.max(0,G.crew-1); G.morale=Math.max(G.morale,55);
        return 'The trial is short. Haskett hangs from the main yard at dawn and the grumbling stops. Nobody quite meets your eye.'; }},
      {label:'Pay them off',hint:`${pay} doubloons. Morale +35.`,disabled:G.gold<pay,fn:()=>{ G.gold-=pay; addMorale(35);
        return 'Coin passes from hand to hand. Tonight the crew cheers your name. Tomorrow they will expect more.'; }},
      {label:'Rally them on deck',hint:`About ${odds}% chance${recent?' (a recent prize helps)':''}. Fail and the malcontents take a boat and part of the chest.`,fn:()=>{
        if(Math.random()<odds/100){ addMorale(30); return 'You call every hand aft and swear the next prize will make them rich. Haskett is shouted down by his own mess.'; }
        const n=Math.max(2,Math.round(G.crew*0.3)), g=Math.round(G.gold*0.3); G.crew-=n; G.gold-=g; G.morale=50;
        return `The speech falls flat. In the night ${n} men slip away in the longboat with ${g} doubloons. The ones who stayed are loyal, for now.`; }}
    ]});
}

function agroundEvent(){
  const p=G.player; p.speed=0; p.turn=0;
  const hc=holdCount();
  openEvent({title:'Hard aground',
    body:'The keel strikes coral with a shudder that throws men off their feet. She is stuck fast and heeling, and every wave grinds her timbers on the reef.',
    note:'In January 1580 the Golden Hind ran onto a reef near the Spice Islands. Drake had three tons of cloves, two cannon and some provisions thrown over the side; a shift in the wind floated her off.',
    options:[
      {label:'Jettison half the cargo',hint:hc?`Lose ${Math.ceil(hc/2)} crates. Float free now.`:'Your hold is empty.',disabled:!hc,fn:()=>{
        for(const id in G.hold){ G.hold[id]-=Math.ceil(G.hold[id]/2); if(G.hold[id]<=0) delete G.hold[id]; }
        addMorale(-4); p.h=G.reefAway; return 'Crates go over the side one after another. Lightened, she lifts on the next swell and slides off the coral.'; }},
      {label:G.up.guns>0?'Heave guns overboard':'Dump the powder kegs',
        hint:G.up.guns>0?`Lose a gun-deck upgrade (${UP.guns.vals[G.up.guns]} → ${UP.guns.vals[G.up.guns-1]} guns a side). Float free now.`:G.kegs?`Lose all ${G.kegs} kegs. Float free now.`:'Nothing heavy left to throw.',
        disabled:G.up.guns<=0&&G.kegs<=0,fn:()=>{ p.h=G.reefAway;
          if(G.up.guns>0){ G.up.guns--; applyStats(false); return 'Iron guns go over the rail one by one. She floats free, lighter and weaker.'; }
          G.kegs=0; return 'The powder goes over the side. She floats free on the next swell.'; }},
      {label:'Wait for the tide',hint:'Keep everything, but sit stuck for about 35 seconds while the reef chews the hull. Anyone nearby will find you.',fn:()=>{
        G.stuck=35; if(G.notoriety>0.8) spawnEnemy('navy');
        return 'You sound the well, run out a kedge anchor and wait. The hull groans with every wave.'; }}
    ]});
}

function landEvent(isl){
  isl.landed=true; const p=G.player, cap=storesCap(); p.speed=0;
  if(G.cache===isl.idx){
    G.cache=null; const g=Math.round(rand(350,600));
    openEvent({title:'The X on the chart',body:`Paces counted from a split rock lead your men to soft sand on ${isl.name}. Six feet down, a spade rings on iron.`,
      note:'In 1573 Drake\'s raiders took the gold from a Spanish mule train near Nombre de Dios but had to leave the silver behind, because it was too heavy to carry.',
      options:[{label:'Dig it up',hint:'Whatever is in the chest.',fn:()=>{ G.gold+=g; addMorale(15); G.lastPrizeDay=G.day;
        return `An iron-bound chest holding ${g} doubloons in Spanish coin. The crew sings all the way back to the boats.`; }}]});
    return;
  }
  if(isl.kind==='spring') openEvent({title:`A spring on ${isl.name}`,
    body:'The landing party finds a clear spring under the palms, wild fruit, and turtles hauled up on the beach.',
    note:'At Nova Albion in 1579 Drake\'s crew spent about five weeks ashore, repairing the Golden Hind and resting before the long crossing of the Pacific.',
    options:[
      {label:'Fill the casks',hint:'Stores full. Morale +6.',fn:()=>{ G.stores=cap; addMorale(6); return 'Every cask is filled with sweet water and the boats come back heaped with fruit.'; }},
      {label:'Rest the crew ashore',hint:'Stores full, morale +20, hull +15%. A day passes'+(G.notoriety>1?' and the navy may find you.':'.'),fn:()=>{
        G.stores=cap; addMorale(20); G.day++; p.hull=Math.min(p.maxHull,p.hull+p.maxHull*0.15); if(G.notoriety>1) spawnEnemy('navy');
        return 'A day of turtle roasts and sleep in the shade. The carpenter patches what he can. The crew comes back aboard a different company.'; }}
    ]});
  else if(isl.kind==='cimarron') cimarronEvent(isl);
  else if(isl.kind==='islanders'){ const cloth=G.hold.cloth||0; openEvent({title:`Islanders on ${isl.name}`,
    body:'People from a village above the beach come down to meet your boats, curious and wary. They have food and water to spare, and they know these waters well.',
    note:'At Nova Albion in 1579 the local Coast Miwok people met Drake\'s men; the English traded with them and wrote down what they saw of their ceremonies.',
    options:[
      {label:'Trade cloth',hint:cloth>=3?'3 cloth for full stores and morale +8. Their pilots may sketch nearby islands.':'Needs 3 cloth in the hold.',disabled:cloth<3,fn:()=>{
        G.hold.cloth-=3; if(!G.hold.cloth) delete G.hold.cloth; G.stores=cap; addMorale(8); const n=chartNearest(isl,2);
        return 'The cloth is admired and the trade is fair. Your casks are filled'+(n?`, and their pilots sketch ${plural(n,'island','islands')} you had not charted.`:'.'); }},
      {label:'Offer coin',hint:'20 doubloons to fill half your casks.',disabled:G.gold<20,fn:()=>{ G.gold-=20; G.stores=Math.min(cap,G.stores+cap*0.5);
        return 'Spanish coin is a curiosity here, but they take it and send down baskets of yams and fish.'; }},
      {label:'Leave them in peace',hint:'Nothing gained, nothing lost.',fn:()=>null}
    ]}); }
  else if(isl.kind==='wreck') openEvent({title:`A wreck off ${isl.name}`,
    body:'A Spanish merchantman lies broken on the reef, her stern above water and her hold flooded. Sharks circle in the shallows.',
    options:[
      {label:'Send divers down',hint:'Gold and cargo, if the reef and the sharks allow it.',fn:()=>{
        if(Math.random()<0.6){ const g=Math.round(rand(80,180)); G.gold+=g; const {got}=stow({[pick(['rum','spices','tobacco'])]:Math.round(rand(2,5))}); addMorale(6);
          return `The divers come up blue with cold and grinning: ${g} doubloons and ${plural(got,'crate','crates')} of sound cargo.`; }
        const n=loseCrew(Math.random()<0.5?1:2); return `A shark takes the first diver before he reaches the hatch. You lose ${plural(n,'man','men')} and nothing comes up.`; }},
      {label:'Strip her timbers',hint:'Repair 30% of your hull.',fn:()=>{ p.hull=Math.min(p.maxHull,p.hull+p.maxHull*0.3);
        return 'Her oak is still sound above the waterline. Your carpenter has new planks by nightfall.'; }},
      {label:'Leave her to the sea',hint:'Nothing gained.',fn:()=>null}
    ]});
  else openEvent({title:`A silent shore on ${isl.name}`,
    body:'Mangrove and black water. The air is thick with insects, and the landing party says nothing here is worth eating.',
    note:'Drake himself died of dysentery off Portobelo in 1596 and was buried at sea in a lead coffin.',
    options:[
      {label:'Forage anyway',hint:'Fill half your casks. Fever may take hands.',fn:()=>{ G.stores=Math.min(cap,G.stores+cap*0.5);
        if(Math.random()<0.5){ const n=loseCrew(Math.max(1,G.crew*0.12)); return `The foragers bring back roots and brackish water, and a fever. Within the week ${plural(n,'man is','men are')} sewn into their hammocks.`; }
        return 'Roots, crabs and brackish water. Not much, but no one falls sick.'; }},
      {label:'Back to the ship',hint:'Nothing gained.',fn:()=>null}
    ]});
}

/* ---------- prizes, fireships, treasure galleon ---------- */
const SHIP_NAME={navy:'the frigate',merchant:'the merchantman',galleon:'the treasure galleon'};
function takePrize(s,nm){
  G.gold+=s.coin; const {got,lost}=stow(s.cargo); G.boarded++; G.lastPrizeDay=G.day;
  addMorale({navy:12,merchant:8,galleon:25}[s.kind]*(nm<1?0.6:1));
  G.notoriety+=({navy:1,merchant:0.55,galleon:2}[s.kind])*nm*(G.letter&&s.kind!=='navy'?0.5:1);
  G.player.hull=Math.min(G.player.maxHull,G.player.hull+15);
  if(s===G.galleon) G.galleon=null;
  toast(`+${s.coin} doubloons, ${got} crates stowed`+(lost?`, ${lost} left behind`:''),3);
  s.coin=0; s.cargo={};
}
function boardEvent(s){
  const lossR={navy:[3,7],merchant:[0,2],galleon:[5,10]}[s.kind];
  const lost=loseCrew(rand(lossR[0],lossR[1]));
  const cargoN=Object.values(s.cargo).reduce((a,b)=>a+b,0), room=Math.max(0,capacity()-holdCount());
  const lines=[`${SHIP_NAME[s.kind].replace(/^t/,'T')} is yours.`,
    lost?`The fight on her deck cost you ${plural(lost,'hand','hands')}.`:'Her crew threw down their arms without a fight.',
    `She carries ${s.coin} doubloons and ${cargoN} crates of cargo. You have room for ${room}.`];
  if(!G.galleon && s.kind!=='galleon' && Math.random()<0.25){ spawnGalleon(true); lines.push('In her captain\'s cabin: sailing orders for a Spanish treasure galleon. She is marked on your chart.'); }
  if(G.cache==null && Math.random()<0.2){ const c=islands.filter(i=>i.kind!=='port'&&!i.landed); if(c.length){ G.cache=pick(c).idx; lines.push('Rolled in oilcloth: a map with an X drawn on an island. It is marked on your chart.'); } }
  if(Math.random()<0.35){ const n=chartNearest(G.player,3); if(n) lines.push(`Her chart room holds Spanish rutters; ${plural(n,'island is','islands are')} now on your chart.`); }
  const tgt=nearestWarship(s,380);
  const note=s.kind==='galleon'?'In March 1579 Drake ran down the Spanish treasure ship nicknamed Cacafuego off the Pacific coast of South America. She carried gold, jewels and about 26 tons of silver.'
    :cargoN>room?'In 1573 Drake\'s raiders took the gold from a Spanish mule train near Nombre de Dios but had to leave the silver behind, because it was too heavy to carry.'
    :tgt?'In 1588 the English sent eight fireships among the Spanish Armada anchored off Calais, scattering it before the Battle of Gravelines.':null;
  const mo={navy:12,merchant:8,galleon:25}[s.kind];
  openEvent({kicker:`Day ${G.day} · Prize taken`,title:s.kind==='galleon'?'The San Ysidro strikes':'She strikes her colors',body:lines.join(' '),note,
    options:[
      {label:'Strip her and burn her',hint:`All coin and cargo. Morale +${mo}. Notoriety rises.`,fn:()=>{ takePrize(s,1); s.sinking=0.001; net.prize(s,'burn'); return null; }},
      {label:'Take the cargo and let her sail',hint:'All coin and cargo, half the notoriety, less glory. A few of her sailors may sign on.',fn:()=>{
        takePrize(s,0.5); const r=Math.max(0,Math.min(maxCrew()-G.crew,Math.round(rand(2,5)))); G.crew+=r; s.released=true; net.prize(s,'release');
        if(r) setTimeout(()=>toast(`${plural(r,'sailor','sailors')} from her crew sign on with you.`,2.6),3100); return null; }},
      tgt?{label:'Fit her as a fireship',hint:`No plunder. Fill her with pitch and powder and send her burning into ${SHIP_NAME[tgt.kind]} nearby.`,fn:()=>{ makeFireship(s); net.prize(s,'fireship'); return null; }}:null
    ].filter(Boolean)});
}
function makeFireship(s){ s.struck=false; s.fireship=true; s.burn=0; s.maxSpeed=14; s.sailFrac=1; s.coin=0; s.cargo={}; addMorale(4); G.notoriety+=0.3;
  if(s===G.galleon) G.galleon=null; toast('Fireship away! Keep clear of her.',2.6); }
function fireshipBlow(e){ if(e.sinking) return; e.fireship=false; e.sinking=0.001; e.hull=0; explodeAt(e.x,e.z,G.t,24,70,e); }
function explodeAt(x,z,t,R,dmg,skip){
  const y=waveH(x,z,t)+0.5;
  for(let i=0;i<34;i++) emit(pools.fire,x+rand(-3,3),y+rand(0,4),z+rand(-3,3),rand(-12,12),rand(5,16),rand(-12,12),rand(.4,.7),1.6,4,8);
  for(let i=0;i<14;i++) emit(pools.smoke,x+rand(-4,4),y+rand(0,4),z+rand(-4,4),rand(-2,2),rand(2,5),rand(-2,2),rand(2.5,4),2.5,7);
  splashAt(x,z,t,true); splashAt(x+3,z-2,t,true);
  flashLight.position.set(x,y+4,z); flashLight.distance=120; flashLight.intensity=8;
  const p=G.player, dp=Math.hypot(x-p.x,z-p.z);
  boom(clamp(1.2-dp/350,0.1,1)); noiseHit(clamp(0.9-dp/300,0,0.9),5000,180,1.6); G.shake=Math.max(G.shake,clamp(1.2-dp/90,0,1));
  for(const e of G.enemies){ if(e===skip||e.sinking) continue; const d=Math.hypot(e.x-x,e.z-z); if(d<R*(e.sc||1)) damage(e,Math.round(14+dmg*(1-d/(R*(e.sc||1)))),e.x,e.y+1.5,e.z); }
  if(!G.over && dp<R*0.7) damage(p,Math.round(dmg*0.5*(1-dp/(R*0.7))),p.x,p.y+1.5,p.z);
}
function spawnGalleon(quiet){
  if(G.galleon) return;
  const s=freeSpot(330,430), p=G.player, g=makeShip('galleon',s.x,s.z,0);
  g.h=Math.atan2(g.x-p.x,g.z-p.z); g.speed=6; G.enemies.push(g); G.galleon=g;
  const esc=makeShip('navy',g.x+rand(-30,30),g.z+rand(-30,30),g.h); esc.speed=6; G.enemies.push(esc);
  net.share(g); net.share(esc);
  if(!quiet) toast('The pilot names her: the San Ysidro, a treasure galleon with an escort. She is marked on your chart.',4);
}

/* ---------- false colors ---------- */
function setDisguise(on){
  G.disguise=on; const m=G.player.mesh;
  m.flag.material.map=on?FLAG.merchant:FLAG.player; m.flag.material.needsUpdate=true;
  for(const sl of m.cloth){ if(!sl.userData.orig) sl.userData.orig=sl.material; sl.material=on?SAILMAT.merchant.plain:sl.userData.orig; }
}
function toggleColors(){
  initAudio(); if(!G.running||G.over||G.docked||G.paused) return;
  if(G.disguise){ setDisguise(false); toast('The black flag goes up.',1.8); return; }
  if(enemyNear(140)){ toast('Too late for a disguise. They have already seen you.',2.2); return; }
  setDisguise(true);
  toast(G.notoriety>=3?'False merchant colors raised. Your ship is well known now; warships will see through it up close.':'False merchant colors raised. Ships will take you for a trader until you fire.',3.2);
}
const recognize=()=>G.notoriety>=3?95:45;

/* ---------- crown, letters, knighthood ---------- */
const LETTER_COST=250, KNIGHT_SUM=1500;
function crownCut(){ return G.knighted?0.1:0.2; }
function knightEvent(){
  G.knighted=true;
  openEvent({kicker:`Day ${G.day} · Port Ashwell`,title:'Arise, Sir Captain',
    body:`Your lodgings in the Crown's strongbox have passed ${KNIGHT_SUM.toLocaleString()} doubloons. The Queen comes aboard your ship in person, before the French ambassador and half the court, and lays a sword on your shoulder.`,
    note:'In April 1581 Elizabeth I had Drake knighted aboard the Golden Hind. He was later made mayor of Plymouth and sat in Parliament.',
    options:[{label:'Kneel',hint:'The Crown now keeps only a tenth of deposits, bribes cost half, and your notoriety fades three times faster.',fn:()=>{ addMorale(20);
      return 'The crew roars as you rise. Merchants who would not meet your eye last month now send you invitations to dine.'; }}]});
}
function queenEvent(){
  const alive=Math.random()<0.85;
  openEvent({kicker:`Day ${G.day} · Home waters`,title:'Is the Queen still alive?',
    body:`You have been away ${G.day-G.lastAshwellDay} days. As a fishing boat comes alongside off Port Ashwell, you shout down the question every privateer asks first: is the Queen still alive? Your letter of reprisal is worth nothing if she is not.`,
    note:'Coming home in 1580, the first thing Drake asked a passing boat was whether Elizabeth was still alive. A new monarch might have treated him as a pirate.',
    options:[{label:'Wait for the answer',hint:'',fn:()=>{
      if(alive){ G.notoriety=Math.max(0,G.notoriety-1); addMorale(10); return 'She lives, and she has heard of you. You come ashore to a hero\'s welcome, and the harbormaster forgets a few of your sins.'; }
      G.letter=false; G.notoriety+=1;
      return 'The old Queen is dead. Her successor wants peace with Spain and has revoked every letter of reprisal. As of today you are simply a pirate.'; }}]});
}

/* ---------- the ally in trouble ---------- */
function allyEvent(){
  const p=G.player, s=freeSpot(210,260);
  const a=makeShip('ally',s.x,s.z,rand(0,TAU)); a.speed=4; G.enemies.push(a); G.ally=a; G.allyQuest=true; G.lastAllyDay=G.day; net.share(a);
  for(let i=0;i<2;i++){ const n=makeShip('navy',a.x+rand(-60,60),a.z+rand(-60,60),rand(0,TAU)); n.quest=true; n.speed=6; G.enemies.push(n); net.share(n); }
  openEvent({title:'Signal guns to leeward',
    body:'Through the glass you make out the Swallow, an English privateer you have shared a tavern with, boxed in by two navy frigates. Her captain is flying a signal for help. You could reach her in a few minutes, or be over the horizon by then.',
    note:'At San Juan de Ulúa in 1568, a Spanish fleet trapped his cousin John Hawkins in the harbor. Drake sailed for England. Hawkins limped home accusing him of desertion.',
    options:[
      {label:'Stand and fight beside her',hint:'Two frigates. If the Swallow survives, her captain pays well and his men will remember.',fn:()=>{ toast('The Swallow is marked in green. Keep her afloat.',3); return null; }},
      {label:'Leave her to it',hint:'No risk to your ship. Morale -8; the crew sees what kind of captain you are.',fn:()=>{ addMorale(-8); G.allyQuest=false;
        return 'You put the helm over and the gunfire fades astern. Nobody says anything at supper.'; }}
    ]});
}

/* ---------- cimarrons ---------- */
function cimarronEvent(isl){
  openEvent({title:`A free settlement on ${isl.name}`,
    body:'High in the hills above the beach your landing party is met by Cimarrons, Africans who escaped Spanish slavery and built a settlement of their own. They hate the Spanish as much as you do, and their scouts watch every treasure route on this coast.',
    note:'In 1573 Drake allied with the Cimarrons of Panama, who had escaped Spanish slavery. Their scouts led him to the silver mule train near Nombre de Dios. A runaway named Diego, who joined his crew, made the alliance possible.',
    options:[
      {label:'Offer powder and arms',hint:G.kegs>=2?'2 powder kegs for an alliance: news of a treasure galleon, three islands charted, and full stores.':'Needs 2 powder kegs.',disabled:G.kegs<2,fn:()=>{
        G.kegs-=2; G.stores=storesCap(); const n=chartNearest(isl,3); addMorale(10); spawnGalleon(true);
        return `The alliance is sealed. Their scouts mark ${plural(n,'island','islands')} on your chart and tell you where a Spanish treasure galleon will pass. She is marked for you.`; }},
      {label:'Offer coin',hint:'80 doubloons for food, water and two islands charted.',disabled:G.gold<80,fn:()=>{ G.gold-=80; G.stores=storesCap(); const n=chartNearest(isl,2);
        return `They take the coin and fill your casks${n?`, and sketch ${plural(n,'island','islands')} you had not charted`:''}.`; }},
      {label:'Leave them in peace',hint:'Nothing gained.',fn:()=>null}
    ]});
}

/* ---------- simulation ---------- */
function moveShip(s,dt,isPlayer){
  const t=G.t;
  if(s.sinking){
    s.sinking+=dt; s.speed*=Math.exp(-dt*1.2);
    s.x+=Math.sin(s.h)*s.speed*dt; s.z+=Math.cos(s.h)*s.speed*dt;
    const g=s.mesh.group; const w=waveH(s.x,s.z,t);
    s.y=w-s.sinking*1.1; g.position.set(s.x,s.y,s.z);
    g.rotation.y=s.h; g.rotation.x=Math.min(0.9,s.sinking*0.12); g.rotation.z=Math.min(0.5,s.sinking*0.06)*s.sideBias;
    if(Math.random()<dt*6) emit(pools.smoke,s.x+rand(-2,2),Math.max(s.y+2,w),s.z+rand(-3,3),rand(-.5,.5),rand(1,2),rand(-.5,.5),2.4,1.2,3.6);
    if(Math.random()<dt*8) emit(pools.foam,s.x+rand(-4,4),0,s.z+rand(-6,6),0,0,0,1.6,1,3);
    return;
  }
  const eff=effOfOff(offWind(s.h));
  const e2=isPlayer?eff:0.55+0.45*eff;
  const target=s.maxSpeed*s.sailFrac*e2*(1+0.2*G.storm)*(isPlayer&&G.rigDmg>0?0.75:1);
  s.speed+=(target-s.speed)*(1-Math.exp(-dt*(target>s.speed?0.55:0.8)));
  const stuck=isPlayer&&G.stuck>0; if(stuck) s.speed=0;
  const rate=(isPlayer?0.95:0.7)*(s.turnMul||1)*(0.3+0.7*Math.min(1,s.speed/8));
  if(!stuck) s.h=wrap(s.h+s.turn*rate*dt);
  s.x+=Math.sin(s.h)*s.speed*dt; s.z+=Math.cos(s.h)*s.speed*dt;
  // islands
  s.bumpCd-=dt;
  for(const i of islands){
    const dx=s.x-i.x, dz=s.z-i.z, d=Math.hypot(dx,dz), min=i.r+4;
    if(d<min){ s.x=i.x+dx/d*min; s.z=i.z+dz/d*min;
      if(s.speed>4 && s.bumpCd<=0){ s.bumpCd=1;
        if(isPlayer){
          if(s.speed>7 && G.running && !G.over && !G.paused && !G.stuck){ damage(s,Math.round(s.speed*1.2),s.x,s.y+1,s.z); G.reefAway=Math.atan2(dx,dz); if(!G.over) agroundEvent(); }
          else { damage(s,Math.round(s.speed*0.7),s.x,s.y+1,s.z); toast('Scraped the reef! Come in slower.',1.8); }
        }
        s.speed*=0.3; }
    }
  }
  // world edge
  const r=Math.hypot(s.x,s.z);
  if(r>1100){ s.x*=1100/r; s.z*=1100/r; if(isPlayer&&!G.warned){ G.warned=true; toast('Uncharted waters. Turn back.',2.4);} }
  else if(isPlayer && r<1000) G.warned=false;
  poseShip(s,dt,eff);
  shipFx(s,dt,isPlayer);
  for(const k of ['1','-1']) if(s.reload[k]>0) s.reload[k]-=dt;
  if(s.bowReload>0) s.bowReload-=dt;
}
// Bow spray and wake particles.
function shipFx(s,dt,isPlayer){
  const t=G.t, fx=Math.sin(s.h), fz=Math.cos(s.h), px=Math.cos(s.h), pz=-Math.sin(s.h);
  // bow spray
  s.sprayT-=dt;
  if(s.speed>6 && s.sprayT<=0 && Math.hypot(s.x-camera.position.x,s.z-camera.position.z)<110){
    s.sprayT=0.16-Math.min(0.1,s.speed*0.005);
    for(const sd of [1,-1]){ const bx=s.x+fx*6.4+px*sd*1.6, bz=s.z+fz*6.4+pz*sd*1.6;
      emit(pools.splash,bx,waveH(bx,bz,t)+0.3,bz,px*sd*rand(2,4)+fx*s.speed*0.5,rand(2.5,4.5),pz*sd*rand(2,4)+fz*s.speed*0.5,0.7,0.5,1.0,12);
      emit(pools.foam,bx,0,bz,px*sd*1.2,0,pz*sd*1.2,1.6,0.5,1.4); }
  }
  // wake
  s.foamT-=dt;
  if(s.speed>3 && s.foamT<=0){ s.foamT=isPlayer?0.07:0.14; emit(pools.foam,s.x-fx*6.5+rand(-.6,.6),0,s.z-fz*6.5+rand(-.6,.6),-fx*1+rand(-.4,.4),0,-fz*1+rand(-.4,.4),1.8,0.45,1.5+s.speed*0.05); }
}
// Positions, tilts and rigs a ship mesh from s.x/z/h/speed/sailFrac/turn.
// Shared by local physics (moveShip) and remote captains (net/mp.js).
function poseShip(s,dt,eff){
  const t=G.t;
  if(eff==null) eff=effOfOff(offWind(s.h));
  const g=s.mesh.group, fx=Math.sin(s.h), fz=Math.cos(s.h), px=Math.cos(s.h), pz=-Math.sin(s.h);
  const hb=waveH(s.x+fx*6,s.z+fz*6,t), hs=waveH(s.x-fx*6,s.z-fz*6,t), hp=waveH(s.x+px*3,s.z+pz*3,t), hst=waveH(s.x-px*3,s.z-pz*3,t);
  s.y=(hb+hs+hp+hst)/4*0.85;
  g.position.set(s.x,s.y,s.z); g.rotation.y=s.h;
  g.rotation.x=-Math.atan2(hb-hs,12)*0.8;
  const heel=-s.turn*s.speed*0.011 + s.sailFrac*0.05*Math.sin(wrap(G.wind-s.h));
  g.rotation.z=Math.atan2(hp-hst,6)*0.7+heel;
  // rig
  const rel=wrap(G.wind-s.h);
  const trim=clamp(rel,-0.7,0.7)*0.5;
  for(const rg of s.mesh.rigs) rg.rotation.y=trim;
  const bm=s.mesh.boom; bm.rotation.y+=(clamp(wrap(rel-PI)*0.6,-1.1,1.1)-bm.rotation.y)*Math.min(1,dt*1.5);
  const sk=0.08+0.92*s.sailFrac;
  for(const sl of s.mesh.sails){ if(sl.userData.uniform) sl.scale.setScalar(sl.scale.x+(sk-sl.scale.x)*Math.min(1,dt*3)); else sl.scale.y+=(sk-sl.scale.y)*Math.min(1,dt*3); }
  s.mesh.flagPivot.rotation.y=rel-PI/2+Math.sin(t*6+s.x)*0.12;
  if(Math.hypot(s.x-camera.position.x,s.z-camera.position.z)<300) animateCloth(s,dt,t,rel,eff);
}

function enemyAI(e,dt){
  if(e.sinking) return;
  let p=G.player;
  let desired=e.h;
  if(e.fireship){
    const tg=nearestWarship(e,600); e.burn+=dt;
    if(tg){ desired=Math.atan2(tg.x-e.x,tg.z-e.z); e.sailFrac=1; if(Math.hypot(tg.x-e.x,tg.z-e.z)<11*(tg.sc||1)){ fireshipBlow(e); return; } } else e.sailFrac=0.4;
    if(e.burn>45){ fireshipBlow(e); return; }
    e.turn=clamp(wrap(desired-e.h)*2,-1,1);
    if(Math.random()<dt*16) emit(pools.fire,e.x+rand(-2,2),e.y+rand(2,9),e.z+rand(-4,4),rand(-1,1),rand(2,5),rand(-1,1),rand(.4,.8),1.2,2.6,-2);
    if(Math.random()<dt*8) emit(pools.smoke,e.x+rand(-2,2),e.y+rand(5,10),e.z+rand(-3,3),rand(-1,1),rand(2,4),rand(-1,1),2.6,1.5,4.5);
    return;
  }
  if(e.struck&&!e.released){ e.sailFrac=0; e.turn=0; return; }
  const tc=net.aiTarget(e); if(tc) p=tc.s;
  const isMe=p===G.player;
  // navy may engage the allied Swallow if she is nearer than you
  let T=p;
  if(e.kind==='navy'){ for(const a of G.enemies){ if(a.kind==='ally'&&!a.sinking&&!a.released&&Math.hypot(a.x-e.x,a.z-e.z)<Math.hypot(T.x-e.x,T.z-e.z)) T=a; } }
  if(e.kind==='ally'){ const tg=nearestWarship(e,320); if(tg) T=tg; }
  const dx=T.x-e.x, dz=T.z-e.z, dist=Math.hypot(dx,dz), ang=Math.atan2(dx,dz);
  const pd=Math.hypot(p.x-e.x,p.z-e.z), seen=!(isMe?G.disguise:tc.disguised)||pd<recognize()||G.t-G.lastCombat<4;
  const alive=isMe?G.running&&!G.over&&((T!==p)||(!G.safe&&!G.docked&&seen)):((T!==p)||(!tc.docked&&!tc.safe&&seen));
  if(e.released){ e.sailFrac=0.8; desired=Math.atan2(e.x-p.x,e.z-p.z); }
  else if(e.kind==='ally'){
    if(T!==p){ e.sailFrac=1; if(dist>70) desired=ang+0.3; else desired=ang+(dist<30?2.1:PI/2); const rel=wrap(ang-e.h); if(dist<80){ if(Math.abs(rel-PI/2)<0.32) fire(e,1); else if(Math.abs(rel+PI/2)<0.32) fire(e,-1); } }
    else { e.sailFrac=0.4; desired=Math.atan2(p.x-e.x,p.z-e.z)+0.6; }
  }
  else if(e.kind==='galleon' && alive && pd<260){
    e.sailFrac=1; desired=Math.atan2(e.x-p.x,e.z-p.z)+Math.sin(G.t*0.3)*0.4;
    if(pd<90){ const rel=wrap(Math.atan2(p.x-e.x,p.z-e.z)-e.h); if(Math.abs(rel-PI/2)<0.35) fire(e,1); else if(Math.abs(rel+PI/2)<0.35) fire(e,-1); }
  }
  else if(e.kind==='navy' && alive && dist<320*(1-0.55*G.storm)){
    e.sailFrac=1;
    if(dist>75) desired=ang+e.sideBias*0.35;
    else { let off=PI/2; if(dist<28) off+=0.55; else if(dist>52) off-=0.4; desired=ang+e.sideBias*off; }
    if(dist<80){
      const rel=wrap(ang-e.h);
      if(Math.abs(rel-PI/2)<0.32) fire(e,1); else if(Math.abs(rel+PI/2)<0.32) fire(e,-1);
    }
  }else if(e.kind==='merchant' && alive && (dist<150 || e.hull<e.maxHull)){
    e.sailFrac=1; desired=ang+PI+Math.sin(G.t*0.4+e.sideBias)*0.5;
  }else{
    e.sailFrac=0.6;
    if(!e.wp || Math.hypot(e.wp.x-e.x,e.wp.z-e.z)<30){ const a=rand(0,TAU),d=rand(150,500); e.wp={x:clamp(e.x+Math.sin(a)*d,-950,950),z:clamp(e.z+Math.cos(a)*d,-950,950)}; }
    desired=Math.atan2(e.wp.x-e.x,e.wp.z-e.z);
  }
  // avoid islands
  const ax=e.x+Math.sin(e.h)*28, az=e.z+Math.cos(e.h)*28;
  for(const i of islands){
    if(Math.hypot(ax-i.x,az-i.z)<i.r+14 || Math.hypot(e.x-i.x,e.z-i.z)<i.r+12){
      const away=Math.atan2(e.x-i.x,e.z-i.z);
      const a1=away+PI/2, a2=away-PI/2;
      desired=Math.abs(wrap(a1-e.h))<Math.abs(wrap(a2-e.h))?a1:a2; break;
    }
  }
  if(Math.hypot(e.x,e.z)>1000) desired=Math.atan2(-e.x,-e.z);
  e.turn=clamp(wrap(desired-e.h)*1.6,-1,1);
}

function separate(a,b){
  if(a.sinking||b.sinking) return;
  const dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz)||0.01,min=3.5*((a.sc||1)+(b.sc||1));
  if(d<min){ const k=(min-d)/2; a.x-=dx/d*k;a.z-=dz/d*k;b.x+=dx/d*k;b.z+=dz/d*k; }
}

function update(dt){
  if(G.paused) return;
  G.t+=dt; const t=G.t, p=G.player;
  G.wind=0.6+0.9*Math.sin(t*0.012)+0.25*Math.sin(t*0.047)+G.storm*0.5*Math.sin(t*0.21);
  if(!p) return;
  for(const pt of ports) for(const id in pt.glut) pt.glut[id]+=(1-pt.glut[id])*Math.min(1,dt*0.012);
  for(const pt of ports) pt.flagMesh.rotation.y=wrap(G.wind-pt.a)-PI/2+Math.sin(t*5+pt.x)*0.1;
  if(G.docked){
    const pt=G.docked; p.speed=0; p.turn=0; sailLevel=0; p.sailFrac+=(0-p.sailFrac)*Math.min(1,dt*2);
    p.x+=(pt.x-p.x)*Math.min(1,dt*2); p.z+=(pt.z-p.z)*Math.min(1,dt*2); p.h=wrap(p.h+wrap(pt.a-p.h)*Math.min(1,dt*2));
    moveShip(p,dt,true);
    if(G.toastT>0){ G.toastT-=dt; if(G.toastT<=0) $('toast').classList.remove('show'); }
    updatePools(dt,t); updateCrates(dt,t); updateOcean(t,p.x,p.z); updateCamera(dt); updateEnv(dt,t);
    G.hudT-=dt; if(G.hudT<=0){ G.hudT=0.1; updateHUD(); }
    updateMarkers(); updateKegs(dt,t);
    return;
  }
  const [np,nd]=nearestPort(p.x,p.z);
  G.safe=nd<115;
  if(G.running&&!G.over){
    if(nd<120 && G.hailed!==np){ G.hailed=np; toast(`${np.name} ahead. Furl sails and ease in to dock.`,3); }
    if(nd>260 && G.hailed===np) G.hailed=null;
  }
  if(G.leftPort && (G.leftPort!==np || nd>60)) G.leftPort=null;
  G.canDock=(G.running&&!G.over&&nd<42&&p.speed<5&&G.leftPort!==np)?np:null;
  G.canLand=null;
  if(!G.canDock&&G.running&&!G.over&&p.speed<4&&!G.stuck) for(const isl of islands){ if(isl.kind!=='port'&&isl.charted&&!isl.landed&&Math.hypot(isl.x-p.x,isl.z-p.z)<isl.r0+34){ G.canLand=isl; break; } }
  const db=$('dockBtn'); db.hidden=!(G.canDock||G.canLand);
  if(G.canDock) db.textContent=`Dock at ${np.name}`; else if(G.canLand) db.textContent=G.cache===G.canLand.idx?`Dig for the treasure on ${G.canLand.name}`:`Send a landing party to ${G.canLand.name}`;
  if(G.running&&!G.over){
    G.dayT+=dt; if(G.dayT>=DAY_LEN){ G.dayT-=DAY_LEN; dayTick();
      if(G.crew>0 && G.day>=4 && !G.allyQuest && G.day-G.lastAllyDay>=7 && G.storm<0.3 && !enemyNear(200) && Math.random()<0.35){ allyEvent(); return; } }
    if(G.crew<=0){ gameOver(); }
    G.chartT-=dt;
    if(G.chartT<=0){ G.chartT=0.5;
      for(const isl of islands) if(!isl.charted && Math.hypot(isl.x-p.x,isl.z-p.z)<isl.r0+90){ isl.charted=true; addMorale(3); toast(`Charted ${isl.name}. Ease in close and slow to send a landing party.`,3); } }
    if(G.stuck>0){ G.stuck-=dt; p.hull-=0.25*dt; if(p.hull<=0) gameOver(); else if(G.stuck<=0){ G.stuck=0; p.h=G.reefAway; toast('The tide lifts her off the reef.',2.4); } }
    if(G.storm>0.6){
      if(sailLevel===2){ G.gustT-=dt; if(G.gustT<=0){ G.gustT=rand(5,9); if(Math.random()<0.55){ G.rigDmg=60; damage(p,8,p.x,p.y+8,p.z); addMorale(-3); toast('A gust carries away the fore-topsail! Shorten sail.',2.6); } } }
      G.mobT-=dt; if(G.mobT<=0){ G.mobT=rand(18,30); if(Math.random()<(sailLevel===0?0.25:0.5)&&loseCrew(1)) toast('Man overboard! Lost in the storm.',2.2); }
    }
    if(G.rigDmg>0) G.rigDmg-=dt;
    if(!G.draque && G.notoriety>=4){ G.draque=true; toast('Spain now calls you El Draque, the dragon, and has posted a ransom on your head. Hunters are coming.',4.2); spawnEnemy('navy'); spawnEnemy('navy'); }
    if(G.morale<25 && G.day-G.lastMutinyDay>=2 && G.storm<0.4 && !G.stuck && !enemyNear(160)){ mutinyEvent(); return; }
    if(G.allyQuest){
      const a=G.ally;
      if(!a||a.sinking) G.allyQuest=false;
      else if(!G.enemies.some(e=>e.quest&&!e.sinking&&!e.struck&&Math.hypot(e.x-a.x,e.z-a.z)<450)){
        G.allyQuest=false; const g=Math.round(rand(150,260)), r=Math.max(0,Math.min(3,maxCrew()-G.crew));
        G.gold+=g; G.crew+=r; addMorale(15); a.released=true; net.prize(a,'release'); G.ally=null;
        toast(`The Swallow's captain sends over ${g} doubloons${r?` and ${r} volunteers`:''}. Your crew walks taller.`,3.6);
      }
    }
    G.saveT-=dt; if(G.saveT<=0){ G.saveT=12; saveGame(); }
  }
  if(!G.over){
    const kSteer=(keys.KeyD||keys.ArrowRight?1:0)-(keys.KeyA||keys.ArrowLeft?1:0);
    if(!helmHeld) helmAngle*=Math.exp(-dt*5);
    const steer=clamp(kSteer+helmAngle/HELM_MAX,-1,1);
    p.turn+=(-steer-p.turn)*Math.min(1,dt*6);
    p.sailFrac+=(sailLevel/2-p.sailFrac)*Math.min(1,dt*1.5);
    $('wheel').style.transform=`rotate(${helmHeld?helmAngle:steer*HELM_MAX}deg)`;
    // crew repairs when sails furled and out of combat
    G.repairing=sailLevel===0 && t-G.lastCombat>5 && p.hull<p.maxHull && !G.stuck;
    if(G.repairing) p.hull=Math.min(p.maxHull,p.hull+4*dt*clamp(G.crew/30,0.3,1.3));
  }else{
    p.turn=0; G.overT+=dt; if(G.overT>2.6 && $('overlay').hidden) showGameOver();
  }
  moveShip(p,dt,true);
  for(const e of G.enemies){ if(e.puppet){ net.posePuppet(e,dt); continue; } enemyAI(e,dt); moveShip(e,dt,false); }
  const all=[p,...G.enemies];
  for(let i=0;i<all.length;i++) for(let j=i+1;j<all.length;j++) separate(all[i],all[j]);
  // pending broadside shots
  for(let i=G.pending.length-1;i>=0;i--){ const q=G.pending[i]; if(t>=q.at){ G.pending.splice(i,1); if(q.bow) launchBow(q.ship,q.z); else launch(q.ship,q.side,q.z,q.sur); } }
  // balls
  for(let i=G.balls.length-1;i>=0;i--){
    const b=G.balls[i]; b.vy-=GRAV*dt; b.x+=b.vx*dt; b.y+=b.vy*dt; b.z+=b.vz*dt; b.life-=dt; b.m.position.set(b.x,b.y,b.z);
    if(Math.random()<dt*22) emit(pools.trail,b.x,b.y,b.z,rand(-.3,.3),rand(.2,.6),rand(-.3,.3),0.8,0.18,0.7);
    let done=false;
    if(b.owner==='remote' && b.from!=null && !G.over && net.pvp() && hitTest(p,b.x,b.y,b.z)){ net.hitBy(b.from); damage(p,6,b.x,b.y,b.z); done=true; }
    else if(b.owner==='remote'){ for(const e of G.enemies){ if(e.kind!=='ally'&&hitTest(e,b.x,b.y,b.z)){ for(let k=0;k<6;k++) emit(pools.wood,b.x,b.y,b.z,rand(-5,5),rand(4,10),rand(-5,5),1.4,1,1,20,rand(4,9)); done=true; break; } } }
    else if(b.owner==='player'){
      for(const e of G.enemies){ if(e.kind==='ally'||(b.ally&&e.released)) continue; if(hitTest(e,b.x,b.y,b.z)){ net.withCredit(b.credit,()=>damage(e,b.dmg||BALL_DMG,b.x,b.y,b.z,b.sur)); done=true; break; } }
      // other captains: their own screen decides whether it hurt; here it just stops and splinters
      if(!done){ const rs=net.captainHit(b.x,b.y,b.z,hitTest); if(rs){ for(let k=0;k<6;k++) emit(pools.wood,b.x,b.y,b.z,rand(-5,5),rand(4,10),rand(-5,5),1.4,1,1,20,rand(4,9)); if(net.pvp()) crack(0.5); done=true; } }
    }
    else if(!G.over && hitTest(p,b.x,b.y,b.z)){ damage(p,6,b.x,b.y,b.z); done=true; }
    else { for(const a of G.enemies){ if(a.kind==='ally'&&!a.puppet&&hitTest(a,b.x,b.y,b.z)){ damage(a,6,b.x,b.y,b.z); done=true; break; } } }
    if(!done && b.y<waveH(b.x,b.z,t)){ splashAt(b.x,b.z,t,false); const d=Math.hypot(b.x-p.x,b.z-p.z); plop(clamp(0.5-d/200,0,0.5)); done=true; }
    if(done||b.life<=0){ scene.remove(b.m); G.balls.splice(i,1); }
  }
  // boarding
  let target=null;
  if(!G.over) for(const e of G.enemies){ if(e.struck&&!e.released&&!e.sinking&&Math.hypot(e.x-p.x,e.z-p.z)<15*(e.sc||1)){ target=e; break; } }
  const fewHands=target&&G.crew<(target.kind==='galleon'?16:10);
  if(target && p.speed<6 && !fewHands){ G.board+=dt/2.4*clamp(G.crew/30,0.5,1.5); if(G.board>=1){ G.board=0; boardEvent(target); return; } }
  else G.board=Math.max(0,G.board-dt);
  $('boardWrap').hidden=!(target);
  $('boardRing').style.setProperty('--p',G.board.toFixed(3));
  $('boardWrap').querySelector('.lbl').textContent=fewHands?'Too few hands to board':(target&&p.speed>=6&&G.board<=0)?'Ease off sail':'Hold alongside';
  // cleanup & spawning
  for(let i=G.enemies.length-1;i>=0;i--){
    const e=G.enemies[i]; if(e.puppet) continue;
    const d=net.captainDist(e.x,e.z) ?? Math.hypot(e.x-p.x,e.z-p.z);
    if((e.sinking&&e.sinking>7)||d>(e===G.galleon||e.ownerCap!=null?1000:800)||(e.released&&d>380)){
      if(e===G.galleon&&!e.sinking){ G.galleon=null; toast('The treasure galleon slipped over the horizon.',2.8); }
      if(e===G.ally){ G.ally=null; G.allyQuest=false; }
      removeShip(e); G.enemies.splice(i,1); }
  }
  G.notoriety=Math.max(0,G.notoriety-dt*0.012*(G.knighted?3:1));
  G.spawnT-=dt;
  const want=Math.round((3+Math.min(3,Math.floor(net.maxNotoriety(G.notoriety)))+net.extraShips())*(1-0.5*G.storm));
  if(((G.running && !G.over) || net.hostingOthers()) && G.spawnT<=0 && G.enemies.filter(e=>!e.sinking&&!e.released&&e.kind!=='ally'&&e.kind!=='galleon').length<want){
    G.spawnT=5; spawnEnemy(Math.random()<Math.min(0.75,0.3+G.notoriety*0.12)?'navy':'merchant');
  }
  updateCrates(dt,t); updateKegs(dt,t);
  // clouds drift
  for(const c of clouds){ c.position.x+=Math.sin(G.wind)*dt*2; c.position.z+=Math.cos(G.wind)*dt*2;
    if(c.position.x-p.x>520) c.position.x-=1040; if(c.position.x-p.x<-520) c.position.x+=1040;
    if(c.position.z-p.z>520) c.position.z-=1040; if(c.position.z-p.z<-520) c.position.z+=1040; }
  if(G.toastT>0){ G.toastT-=dt; if(G.toastT<=0) $('toast').classList.remove('show'); }
  updatePools(dt,t);
  updateOcean(t,p.x,p.z);
  updateCamera(dt); updateEnv(dt,t);
  G.hudT-=dt; if(G.hudT<=0){ G.hudT=0.1; updateHUD(); }
  G.mapT-=dt; if(G.mapT<=0){ G.mapT=0.066; drawMap(); }
  updateMarkers();
}

/* ---------- camera ---------- */
const zoneMat=new THREE.MeshBasicMaterial({color:0xffe6a0,transparent:true,opacity:0.2,depthWrite:false,depthTest:false,side:THREE.DoubleSide});
const zoneGeo=new THREE.PlaneGeometry(60,10,1,1).rotateX(-PI/2).translate(4+30,0,0.4);
const zone=new THREE.Mesh(zoneGeo,zoneMat); zone.renderOrder=10; zone.visible=false; scene.add(zone);
const camPos=new THREE.Vector3(0,12,-26), camLook=new THREE.Vector3();
function updateCamera(dt){
  const p=G.player; const fx=Math.sin(p.h), fz=Math.cos(p.h);
  const port=innerWidth<innerHeight;
  const back=G.over?36:(port?30:24)+p.speed*0.25, up=G.over?17:(port?13:10);
  G.aimBlend+=((G.aim&&!G.over?1:0)-G.aimBlend)*(1-Math.exp(-dt*5));
  const b=G.aimBlend, sd=G.aimSide, dx=Math.cos(p.h)*sd, dz=-Math.sin(p.h)*sd;
  // aiming: camera hangs off the quarter on the aiming side and looks out to sea
  const ax=p.x+dx*4-fx*13, az=p.z+dz*4-fz*13, ay=10;
  const tx=p.x-fx*back, tz=p.z-fz*back, ty=up+Math.max(0,p.y);
  const k=1-Math.exp(-dt*(b>0.05?4:2.6));
  camPos.x+=(tx+(ax-tx)*b-camPos.x)*k; camPos.y+=(ty+(ay-ty)*b-camPos.y)*k; camPos.z+=(tz+(az-tz)*b-camPos.z)*k;
  const lx=p.x+fx*8, lz=p.z+fz*8, l2x=p.x+dx*46+fx*8, l2z=p.z+dz*46+fz*8;
  camLook.set(lx+(l2x-lx)*b,2.5-2.5*b,lz+(l2z-lz)*b);
  zone.visible=b>0.05; if(zone.visible){ zone.position.set(p.x,1.3,p.z); zone.rotation.y=p.h; zone.scale.x=sd; zoneMat.opacity=0.2*b; }
  G.shake=Math.max(0,G.shake-dt*1.6);
  const sh=G.shake*G.shake*0.8;
  camera.position.set(camPos.x+rand(-sh,sh),camPos.y+rand(-sh,sh),camPos.z+rand(-sh,sh));
  camera.lookAt(camLook);
}

/* ---------- HUD ---------- */
const skullSVG='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C7 2 3.5 5.6 3.5 10.2c0 2.7 1.2 4.6 3 5.8V19a1 1 0 0 0 1 1h1.5v-2h1.5v2h3v-2h1.5v2h1.5a1 1 0 0 0 1-1v-3c1.8-1.2 3-3.1 3-5.8C20.5 5.6 17 2 12 2zM8.5 13.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm7 0a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>';
$('skulls').innerHTML=skullSVG.repeat(5);
const skullEls=$('skulls').querySelectorAll('svg');
function inArc(side){
  const p=G.player; let hot=false;
  for(const e of G.enemies){ if(e.sinking||e.released||e.fireship||e.kind==='ally') continue;
    const dx=e.x-p.x,dz=e.z-p.z,d=Math.hypot(dx,dz); if(d>72*(e.sc||1)) continue;
    const rel=wrap(Math.atan2(dx,dz)-p.h);
    if(side===0 ? Math.abs(rel)<0.2 && d<70 : Math.abs(rel-side*PI/2)<0.42){hot=true;break;}
  }
  return hot;
}
function updateHUD(){
  const p=G.player;
  $('gold').textContent=G.gold.toLocaleString();
  const hp=Math.max(0,Math.round(p.hull/p.maxHull*100));
  $('hullTxt').textContent=`Hull ${hp}%`;
  const hf=$('hullFill'); hf.style.width=hp+'%'; hf.classList.toggle('low',hp<35);
  const off=offWind(p.h);
  $('nav').textContent=`${(p.speed*0.85).toFixed(1)} kn · ${pointOfSail(off)}`;
  $('status').textContent=G.over||G.docked?'':G.stuck>0?`Aground · the tide turns in ${Math.ceil(G.stuck)} s`:G.storm>0.5?(sailLevel===2?'Storm! Full sail risks the rigging':'Riding out the storm'):G.rigDmg>0?'Topsail carried away · speed down':G.disguise?'Flying false merchant colors':G.repairing?'Crew repairing the hull':G.safe?'Under the harbor guns':(sailLevel===0&&p.hull<p.maxHull?'Repairs start once the fighting stops':'');
  const ct=$('crewTxt'); ct.textContent=`${G.crew} crew · ${moraleWord(G.morale)} ${Math.round(G.morale)}%`; ct.classList.toggle('warn',G.morale<30||G.crew<crewNeeded());
  const sd=storeDays(), dy=$('dayTxt'); dy.textContent=`Day ${G.day} · Stores ${plural(sd,'day','days')}`; dy.classList.toggle('warn',sd<=3);
  $('colorsBtn').classList.toggle('on',G.disguise); $('colorsTxt').textContent=G.disguise?'False':'Colors';
  const hc=holdCount(), cap=capacity(), ht=$('holdTxt'); ht.textContent=`Hold ${hc}/${cap} crates`; ht.classList.toggle('full',hc>=cap);
  for(let i=0;i<5;i++) skullEls[i].classList.toggle('on',G.notoriety>=i+0.5);
  for(const [id,side] of [['portBtn',1],['stbdBtn',-1]]){
    const el=$(id); const r=p.reload[String(side)];
    el.style.setProperty('--p',(r>0?1-r/(p.reloadT*reloadMul()):1).toFixed(3));
    el.classList.toggle('hot',r<=0 && inArc(side));
    el.classList.toggle('aiming',G.aim===side);
  }
  $('bowBtn').style.setProperty('--p',(p.bowReload>0?1-p.bowReload/BOW_RELOAD:1).toFixed(3));
  $('bowBtn').classList.toggle('hot',p.bowReload<=0 && inArc(0));
  $('kegN').textContent=G.kegs; $('kegBtn').classList.toggle('empty',G.kegs<=0); $('kegBtn').style.setProperty('--p',G.kegs>0?1:0);
}
const markColor=e=>e.fireship?'#ff8a3d':e.kind==='ally'?'#7fd18b':e.struck?'#f2e5c4':e.kind==='galleon'?'#ffd76a':e.kind==='navy'?'#e0533b':'#e8b84a';
const mkEls=[], v3=new THREE.Vector3();
function mkEl(i){
  if(!mkEls[i]){ const d=document.createElement('div'); d.className='mk';
    d.innerHTML='<div class="ar"></div><div class="hb"><i></i></div><div class="d"></div>'; $('markers').appendChild(d);
    mkEls[i]={el:d,ar:d.children[0],hb:d.children[1],bar:d.children[1].firstChild,d:d.children[2]}; }
  return mkEls[i];
}
function updateMarkers(){
  const W=innerWidth,H=innerHeight,p=G.player; let n=0;
  const top=Math.min(170,H*0.3), bot=Math.max(top+60,H-(W<700?260:200)), left=24, right=W-24;
  if(G.running&&!G.over&&!G.docked) for(const e of G.enemies){
    if(e.sinking||e.released) continue; const dist=Math.hypot(e.x-p.x,e.z-p.z); if(dist>(e.kind==='galleon'?650:280)) continue;
    v3.set(e.x,e.y+16*(e.sc||1),e.z).project(camera);
    const behind=v3.z>1; const sx=(v3.x+1)/2*W, sy=(1-v3.y)/2*H;
    const m=mkEl(n++); m.el.hidden=false;
    m.el.style.setProperty('--c',markColor(e));
    if(!behind && sx>left && sx<right && sy>40 && sy<H-120){
      m.ar.hidden=true; m.d.hidden=!e.struck; m.d.textContent='Struck'; m.hb.hidden=false;
      m.bar.style.width=Math.max(0,e.hull/e.maxHull*100).toFixed(0)+'%';
      m.el.style.transform=`translate(${sx}px,${sy}px) translate(-50%,-100%)`;
    }else{
      const cx=W/2, cy=(top+bot)/2; let vx=sx-cx, vy=sy-cy; if(behind){vx=-vx;vy=-vy;} if(Math.abs(vx)+Math.abs(vy)<1) vy=1;
      const tx=vx>0?(right-cx)/vx:vx<0?(left-cx)/vx:1e9, ty=vy>0?(bot-cy)/vy:vy<0?(top-cy)/vy:1e9, tt=Math.min(tx,ty);
      m.ar.hidden=false; m.hb.hidden=true; m.d.hidden=false; m.d.textContent=`${Math.round(dist*2)} m`;
      m.ar.style.transform=`rotate(${Math.atan2(vy,vx)+PI/2}rad)`;
      m.el.style.transform=`translate(${cx+vx*tt}px,${cy+vy*tt}px) translate(-50%,-50%)`;
    }
  }
  for(let i=n;i<mkEls.length;i++) mkEls[i].el.hidden=true;
}
const mctx=$('minimap').getContext('2d');
function drawMap(){
  const c=mctx, W=236, R=W/2, s=R/420, p=G.player;
  c.clearRect(0,0,W,W);
  c.save(); c.beginPath(); c.arc(R,R,R-2,0,TAU); c.clip();
  c.fillStyle='rgba(18,46,54,.85)'; c.fillRect(0,0,W,W);
  c.strokeStyle='rgba(242,229,196,.12)'; c.lineWidth=1.5;
  for(const rr of [0.33,0.66]){ c.beginPath(); c.arc(R,R,R*rr,0,TAU); c.stroke(); }
  const mp=(x,z)=>[R-(x-p.x)*s,R-(z-p.z)*s];
  for(const i of islands){ const [x,y]=mp(i.x,i.z); if(Math.abs(x-R)>R+i.r*s||Math.abs(y-R)>R+i.r*s) continue;
    c.beginPath(); c.arc(x,y,Math.max(2.5,i.r*s),0,TAU);
    if(i.charted){ c.fillStyle='#d9c48e'; c.fill(); if(i.kind!=='port'&&!i.landed){ c.fillStyle='#15100b'; c.beginPath(); c.arc(x,y,3.2,0,TAU); c.fill(); c.strokeStyle='#f2e5c4'; c.lineWidth=1.5; c.stroke(); } }
    else { c.save(); c.setLineDash([4,4]); c.strokeStyle='rgba(217,196,142,.5)'; c.lineWidth=2; c.stroke(); c.restore(); } }
  if(G.cache!=null){ const ci=islands[G.cache]; let [x,y]=mp(ci.x,ci.z); const d=Math.hypot(x-R,y-R); if(d>R-12){ x=R+(x-R)/d*(R-12); y=R+(y-R)/d*(R-12); }
    c.strokeStyle='#e0533b'; c.lineWidth=3.5; c.beginPath(); c.moveTo(x-6,y-6); c.lineTo(x+6,y+6); c.moveTo(x+6,y-6); c.lineTo(x-6,y+6); c.stroke(); }
  c.fillStyle='#e0533b';
  for(const k of G.kegList){ const [x,y]=mp(k.x,k.z); c.beginPath(); c.arc(x,y,3.5,0,TAU); c.fill(); }
  c.fillStyle='#b08a4a';
  for(const cr of G.crates){ const [x,y]=mp(cr.x,cr.z); c.fillRect(x-2.5,y-2.5,5,5); }
  for(const pt of ports){ let [x,y]=mp(pt.x,pt.z); const d=Math.hypot(x-R,y-R); if(d>R-10){ x=R+(x-R)/d*(R-10); y=R+(y-R)/d*(R-10); }
    c.save(); c.translate(x,y); c.rotate(PI/4); c.fillStyle='#d1a646'; c.strokeStyle='#15100b'; c.lineWidth=2; c.fillRect(-6,-6,12,12); c.strokeRect(-6,-6,12,12); c.restore(); }
  for(const e of G.enemies){ if(e.sinking) continue; let [x,y]=mp(e.x,e.z);
    const d=Math.hypot(x-R,y-R); if(d>R-8){ x=R+(x-R)/d*(R-8); y=R+(y-R)/d*(R-8); }
    if(e.released) continue;
    c.fillStyle=markColor(e); c.beginPath(); c.arc(x,y,e.kind==='galleon'?8.5:6,0,TAU); c.fill();
    if(e.kind==='galleon'){ c.strokeStyle='#15100b'; c.lineWidth=2; c.stroke(); } }
  net.drawMap(c,mp);
  // player arrow
  c.translate(R,R); c.rotate(Math.atan2(-Math.cos(p.h),-Math.sin(p.h)));
  c.fillStyle='#f2e5c4'; c.beginPath(); c.moveTo(12,0); c.lineTo(-8,-7); c.lineTo(-4,0); c.lineTo(-8,7); c.closePath(); c.fill();
  c.restore();
  // wind arrow
  const wx=-Math.sin(G.wind), wy=-Math.cos(G.wind);
  c.save(); c.translate(R,R); c.strokeStyle='rgba(159,211,224,.9)'; c.fillStyle='rgba(159,211,224,.9)'; c.lineWidth=3;
  c.beginPath(); c.moveTo(-wx*(R-34),-wy*(R-34)); c.lineTo(-wx*(R-14),-wy*(R-14)); c.stroke();
  c.translate(-wx*(R-34),-wy*(R-34)); c.rotate(Math.atan2(wy,wx));
  c.beginPath(); c.moveTo(8,0); c.lineTo(-4,-6); c.lineTo(-4,6); c.closePath(); c.fill(); c.restore();
  c.fillStyle='#d1a646'; c.font='800 20px "Alegreya Sans", sans-serif'; c.textAlign='center'; c.textBaseline='middle'; c.fillText('N',R,16);
}

/* ---------- loop ---------- */
let last=performance.now();
function frame(now){
  const dt=Math.min(0.05,(now-last)/1000); last=now;
  if(!document.hidden){ update(dt); net.update(dt); }
  renderer.render(scene,camera);
  requestAnimationFrame(frame);
}

/* idle scene behind the title card */
function boot(data){
  net.attach({THREE,scene,camera,G,$,toast,makeShip,removeShip,poseShip,shipFx,moveShip,damage,sinkShip,remoteFire,remoteBow,nearestPort,spawnCrate,setCrateUnits,addRemoteKeg,remoteKegBoom,spawnGalleon,emit:(...a)=>emit(...a),pools,waveH,
    get sailLevel(){ return sailLevel; }});
  renderTitle();
  G.player=makeShip('player',0,0,G.wind+PI/2); G.player.sailFrac=0.6; sailLevel=1; setSail(1);
  for(let i=0;i<2;i++){ const e=makeShip(i?'navy':'merchant',rand(-60,60),rand(60,120),rand(0,TAU)); G.enemies.push(e); }
  camPos.set(-30,14,-30);
  requestAnimationFrame(frame);
  if(data&&data.resume){ const sv=loadSave(); if(sv) setTimeout(()=>startGame(sv),0); }
}
boot({});
}
