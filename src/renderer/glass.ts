// The optical background and the HQ share screen space, but never each other's WebGL state.
// Every lens samples the same procedural scene in viewport coordinates. No DOM screenshots.
const vert = `#version 300 es
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const frag = `#version 300 es
precision highp float;
uniform vec2 screen, pointer;
uniform vec4 bounds;
uniform float radius, scale, depth;
out vec4 color;
float glow(float d,float w){float v=d/w;return 1./(1.+v*v);}
vec3 ribbon(float d,vec3 a,vec3 b,float k){
  float edge=smoothstep(-.008,.022,d)*(1.-smoothstep(.02,.20,d));
  return k*(a*(.30*edge+.63*glow(d,.006)+.22*glow(d,.026))+
    b*(.45*glow(d-.105,.010)+.19*glow(d-.12,.04)+.22*glow(d+.025,.003)));
}
vec3 scene(vec2 p){
  vec2 uv=p/screen;
  float x=uv.x,y=uv.y;
  vec3 base=mix(vec3(.026,.111,.133),vec3(.044,.084,.175),x*.76+y*.24);
  base+=vec3(.012,.092,.137)*glow(distance(uv,vec2(.74,.34)),.46);
  float d=y-.35-.278*cos(3.88*x-.54)+.119*x;
  float e=y-.69-.105*sin(5.33*x-1.6)-.19*x;
  float f=y-.06-.125*sin(5.5*x+.05);
  base+=ribbon(d,vec3(.022,.51,.57),vec3(.13,.43,.98),.98);
  base+=ribbon(e,vec3(.10,.28,.67),vec3(.045,.40,.76),.52);
  base+=ribbon(f,vec3(.02,.22,.35),vec3(.036,.14,.27),.47);
  return base;
}
void main(){
  vec2 p=vec2(gl_FragCoord.x/scale,screen.y-gl_FragCoord.y/scale);
  if(radius<=0.){color=vec4(scene(p),1.);return;}
  vec2 halfSize=bounds.zw*.5;
  vec2 local=p-bounds.xy-halfSize;
  float r=min(min(halfSize.x,halfSize.y),radius);
  vec2 q=abs(local)-halfSize+r;
  float sd=length(max(q,0.))+min(max(q.x,q.y),0.)-r;
  if(sd>0.) discard;
  float width=min(22.,r*.84);
  float edge=1.-smoothstep(0.,width,-sd);
  vec2 n=sign(local)*(max(q,0.)+vec2(.0001));
  if(max(q.x,q.y)<0.)n=q.x>q.y?vec2(sign(local.x),0.):vec2(0.,sign(local.y));
  n=normalize(n);
  vec2 bend=n*edge*edge*min(31.,r*1.46);
  vec2 sampleAt=p-bend-local*.022;
  vec3 c=scene(sampleAt);
  if(edge>.06){c.r=scene(sampleAt+bend*.088).r;c.b=scene(sampleAt-bend*.088).b;}
  float light=glow(length(p-pointer),205.);
  vec2 ray=normalize(pointer-p+vec2(.01));
  float rim=pow(max(.0,dot(ray,n))+.001,3.)*light;
  float sheen=pow(max(.0,dot(n,vec2(-.41,-.912))),4.);
  c=mix(c,vec3(.018,.063,.105),depth);
  c+=vec3(.70,.93,1.)*(.045*light+edge*(.034+.17*sheen+.34*rim)
     +glow(sd+1.55,.86)*(.14+.30*sheen+.57*rim)+glow(sd+4.,1.25)*.055);
  color=vec4(c,1.);
}`;

function createOptics(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha:false, antialias:false, depth:false, powerPreference:'low-power', preserveDrawingBuffer:true });
  if (!gl) return;
  const program=gl.createProgram()!;
  for (const [type,code] of [[gl.VERTEX_SHADER,vert],[gl.FRAGMENT_SHADER,frag]] as const) {
    const sh=gl.createShader(type)!;
    gl.shaderSource(sh,code);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh) || 'WebGL');
    gl.attachShader(program,sh);
    gl.deleteShader(sh);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) || 'WebGL');
  const u=(key:string)=>gl.getUniformLocation(program,key);
  const screen=u('screen'),pointer=u('pointer'),bounds=u('bounds'),radius=u('radius'),scale=u('scale'),depth=u('depth');
  return (x:number,y:number)=>{
    const w=innerWidth,h=innerHeight;
    const factor=Math.min(devicePixelRatio,1.2,Math.sqrt(2300000/(w*h)));
    if(canvas.width!==Math.round(w*factor)||canvas.height!==Math.round(h*factor)){
      canvas.width=Math.round(w*factor);canvas.height=Math.round(h*factor);
    }
    gl.viewport(0,0,canvas.width,canvas.height);
    gl.useProgram(program);
    gl.uniform2f(screen,w,h);gl.uniform2f(pointer,x,y);gl.uniform1f(scale,factor);
    gl.disable(gl.SCISSOR_TEST);
    gl.uniform1f(radius,0);
    gl.drawArrays(gl.TRIANGLES,0,3);
    gl.enable(gl.SCISSOR_TEST);
    for(const el of document.querySelectorAll<HTMLElement>('.top,.mission-bar,.office-wrap,#report-pane:not([hidden]),.side,#integrations section,#events,.tabs button.on,.side-tabs button.on,#ask,dialog[open]')){
      const b=el.getBoundingClientRect();
      if(b.width<2||b.height<2||b.bottom<0||b.top>h)continue;
      const r=parseFloat(getComputedStyle(el).borderTopLeftRadius)||20;
      gl.scissor(Math.floor(b.x*factor),Math.floor((h-b.bottom)*factor),Math.ceil(b.width*factor)+1,Math.ceil(b.height*factor)+1);
      gl.uniform4f(bounds,b.x,b.y,b.width,b.height);
      gl.uniform1f(radius,r);gl.uniform1f(depth,el.matches('.office-wrap') ? .22 : .42);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
  };
}

export function installGlass(){
  const root=document.documentElement;
  const canvas=document.querySelector<HTMLCanvasElement>('#optics')!;
  const toggle=document.querySelector<HTMLButtonElement>('#glass-mode')!;
  const reduced=matchMedia('(prefers-reduced-transparency: reduce)');
  const calm=matchMedia('(prefers-reduced-motion: reduce)');
  let explicit:string|null=null;
  try { explicit=localStorage.getItem('jlcon.surface'); } catch { /* Restricted storage */ }
  let paint: ReturnType<typeof createOptics>, failed=false;
  let x=innerWidth*.25,y=0,pending=0,last=0;
  function schedule(){
    if(pending||document.hidden)return;
    pending=requestAnimationFrame(function render(ts){
      if(ts-last<32){pending=requestAnimationFrame(render);return;}
      last=ts;pending=0;
      const top=document.querySelector('.office-wrap')!.getBoundingClientRect().top + scrollY;
      if(top>0 && document.querySelector('#tab-building.on'))root.style.setProperty('--room-height', Math.floor(innerHeight-top-16)+'px');
      if(root.dataset.surface==='opaque'||failed)return;
      try {
        paint??=createOptics(canvas);
        if(!paint)throw new Error('WebGL2 ausente');
        paint(x,y);root.dataset.optics='webgl';
      }catch(err){
        failed=true;root.dataset.optics='css';console.warn('JL CON • fundo alternativo',err);
      }
    });
  }
  function update(){
    const opaque=explicit?explicit==='opaque':reduced.matches;
    root.dataset.surface=opaque?'opaque':'glass';
    toggle.setAttribute('aria-pressed',String(!opaque));
    toggle.querySelector('span')!.textContent=opaque?'Opaco':'Vidro';
    toggle.title=opaque?'Usar Liquid Glass':'Reduzir transparência';
    schedule();
  }
  toggle.onclick=()=>{
    explicit=root.dataset.surface==='opaque'?'glass':'opaque';
    try { localStorage.setItem('jlcon.surface',explicit); } catch { /* Optional */ }
    update();
  };
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();failed=true;root.dataset.optics='css';});
  canvas.addEventListener('webglcontextrestored',()=>{paint=undefined;failed=false;schedule();});
  let lit:HTMLElement|null=null;
  window.addEventListener('pointermove',e=>{
    if(calm.matches||root.dataset.surface==='opaque')return;
    x=e.clientX;y=e.clientY;
    const hit=(e.target as Element).closest<HTMLElement>('button,select,textarea,dialog,.i-tool');
    if(lit!==hit)lit?.style.removeProperty('--gleam');
    lit=hit;
    if(hit){
      const rect=hit.getBoundingClientRect();
      hit.style.setProperty('--gleam',`radial-gradient(135px 76px at ${x-rect.left}px ${y-rect.top}px,rgba(195,247,255,.22),transparent)`);
    }
    schedule();
  },{passive:true});
  const ro=new ResizeObserver(schedule);
  document.querySelectorAll('.top,.mission-bar,.side,.office-wrap,#grants,#accept-banner,#autonomy-banner,#integrations,#events,#ask').forEach(el=>ro.observe(el));
  for(const event of ['resize','scroll','click','focusin','visibilitychange'])window.addEventListener(event,schedule,{capture:true,passive:true});
  const selected = () => {
    for(const b of document.querySelectorAll('.tabs button,.side-tabs button,.floor-nav button')){
      b.setAttribute('aria-pressed',String(b.classList.contains('on')));
    }
  };
  const observer = new MutationObserver(()=>{selected();schedule();});
  for(const bar of document.querySelectorAll('.tabs,.side-tabs,.floor-nav')){
    observer.observe(bar,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
  }
  selected();
  reduced.addEventListener('change',update);
  update();
}
