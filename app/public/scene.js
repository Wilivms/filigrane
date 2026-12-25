/* One banknote, simulated as a sheet of paper, travels through every tab.
   World units are CSS pixels at z = 0, so poses are written in screen terms. */
const Scene = (() => {
/* No WebGL, or three.js blocked: a still picture of the note, and every page keeps working. */
const probe = document.createElement('canvas'); if (!window.THREE || !(probe.getContext('webgl2') || probe.getContext('webgl'))) {
  if (!window.THREE) window.THREE = { CanvasTexture: class { }, LinearFilter: 0 };
  const sheet = () => ({ p: { x: 0, y: 0, rx: 0, ry: 0 }, t: { x: 0, y: 0, rx: 0, ry: 0 }, v: { x: 0, z: 0, ry: 0 }, wave: 0, off: 0, offT: 0, offV: 0, set() { }, step() { }, s: [{ layers: { set() { } } }] });
  const api = { warm() { }, rigid() { }, still: true, note: sheet(), slips: Array.from({ length: 5 }, sheet), onframe: null, W: () => innerWidth, H: () => innerHeight, lamp: {}, pointer: { x: 0, y: 0, seen: 0 }, ready: Promise.resolve() };
  document.body.classList.add('flat'); addEventListener('resize', () => api.onresize && api.onresize()); let last = 0; const frame = now => { requestAnimationFrame(frame); if (!document.hidden && api.onframe) api.onframe(Math.min(.034, (now - last) / 1000)); last = now; }; requestAnimationFrame(frame); return api; }
const still = matchMedia('(prefers-reduced-motion:reduce)').matches, cv = document.getElementById('gl'), AR = 2.2, TEAR = .772;
const VS = `uniform float uT,uIdle,uBend,uWave,uStrain,uCurl;varying vec2 vU;varying vec3 vN,vW;
vec3 P(vec2 p){float z=uIdle*(.020*sin(p.x*2.1+uT*.8)+.013*sin(p.y*3.+p.x*1.3-uT*1.07));
 z+=uBend*p.x*p.x*.22;z+=uWave*.13*sin(p.x*3.1+p.y*.8-uT*5.5)*(.35+.65*abs(p.x));
 z+=uCurl*pow(max(0.,p.x*.8-p.y-.95),2.)*1.5;z+=uStrain*.016*sin(p.y*17.+uT*24.)*exp(-pow((p.x-.6)/.13,2.));return vec3(p,z);}
void main(){vU=uv;vec2 p=position.xy;float e=.012;vec3 a=P(p),n=normalize(cross(P(p+vec2(e,0.))-a,P(p+vec2(0.,e))-a));
 vN=normalize(mat3(modelMatrix)*n);vec4 w=modelMatrix*vec4(a,1.);vW=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}`;
const FS = `precision highp float;uniform sampler2D tF,tB,tM,dA,dB,tN;uniform float uT,uS,uGap,uCrack,uPiece,uInkL,uInkR,uGlow,uBack,uDyn;uniform vec2 uLamp;uniform vec3 uEye;varying vec2 vU;varying vec3 vN,vW;
float n(vec2 p){return texture2D(tN,(p+.5)/256.).r;}
float edge(float v){return ${TEAR}+(n(vec2(v*9.,3.))-.5)*.022+(n(vec2(v*41.,7.))-.5)*.008+(n(vec2(v*170.,1.))-.5)*.0025;}
float ink(vec2 u,bool f){return f?1.-texture2D(tF,u).r:1.-texture2D(tB,vec2(1.-u.x,u.y)).r;}
float dyn(vec2 u){float s=smoothstep(uS+.015,uS-.015,u.x);return mix(texture2D(dA,u).a,texture2D(dB,u).a,s)*uDyn;}
void main(){vec2 u=vU;bool f=gl_FrontFacing;float ed=edge(u.y),d=u.x-ed,torn=0.;
 if(uPiece<.5){if(d>0.)discard;}else if(uPiece<1.5){if(d<0.)discard;}
 if(uPiece<1.5){float open=max(uGap,smoothstep(1.-uCrack-.02,1.-uCrack-.10,1.-u.y)*0.+smoothstep(1.-uCrack,1.-uCrack+.12,u.y)*step(.001,uCrack));
  if(uGap<.5&&abs(d)<open*.0042)discard;torn=open*(1.-smoothstep(.0,.007+.006*n(u*vec2(90.,160.)),abs(d)));}
 float I=ink(u,f);vec2 px=vec2(1./2300.,1./1045.);vec2 em=vec2(ink(u+vec2(px.x,0.),f)-ink(u-vec2(px.x,0.),f),ink(u+vec2(0.,px.y),f)-ink(u-vec2(0.,px.y),f));
 float keep=1.;if(uPiece<1.5){float lim=u.x<${TEAR}?u.x/${TEAR}:(u.x-${TEAR})/${(1-TEAR).toFixed(3)};float lv=u.x<${TEAR}?uInkL:uInkR;keep=1.-smoothstep(-.02,.02,lim+(n(u*vec2(26.,60.))-.5)*.10-lv*1.08);}
 float D=f?dyn(u):0.;float lay=max(I*keep,D);lay*=1.-torn;
 vec3 N=normalize(f?vN:-vN);N=normalize(N+vec3(-em*(f?.16:.12)*keep,0.)+vec3(n(u*vec2(900.,400.))-.5,n(u*vec2(700.,500.)+9.)-.5,0.)*.035);
 vec3 V=normalize(uEye-vW),L=normalize(vec3(-.45,.75,1.1)),H=normalize(L+V);
 float fib=n(u*vec2(520.,238.))*.5+n(u*vec2(130.,900.))*.3+n(u*vec2(1500.,120.))*.2;
 vec3 pap=vec3(.945,.985,.930)*(.966+.05*fib);float di=dot(N,L);float lit=.66+.44*clamp(di,0.,1.);
 vec3 col=pap*lit;vec3 M=texture2D(tM,f?u:u).rgb;
 /* a lamp behind the sheet: watermark, thread and the other face show through */
 vec2 q=(u-uLamp)*vec2(${AR},1.);float lamp=exp(-dot(q,q)*9.)*uBack;float other=ink(u,!f);
 float trans=(1.-M.b*1.0)*.95+.12;trans*=1.-.75*M.r;trans*=1.-.16*other;
 col=mix(col,vec3(1.,1.,.90)*(.60+.54*trans),lamp*.92);
 float dark=lay*(1.-lamp*.10);vec3 ic=vec3(.030,.205,.125)*(.75+.5*lit);col=mix(col,ic,dark*.95);
 col+=pow(max(dot(N,H),0.),46.)*.30*lay;col+=vec3(.06)*torn;
 /* the foil that carries the safety reserve */
 if(f&&M.g>.02&&torn<.6){float a=dot(N,H)*3.2+dot(V.xy,vec2(1.7,1.1))*1.6+u.y*1.5+u.x*4.;float pt=smoothstep(.45,.75,M.g);vec3 ir=.55+.45*cos(6.2832*(vec3(0.,.33,.67)+a+pt*.22));
  float sp=pow(max(dot(N,H),0.),14.);vec3 fo=mix(vec3(.74,.76,.79),ir,.52+.2*uGlow)*(.62+.55*sp+.22*pt+uGlow*(.25+.12*sin(uT*7.)));col=mix(col,fo,smoothstep(.02,.22,M.g)*(uPiece>1.5?1.:1.));}
 float bandL=f?exp(-pow((u.x-uS)/.035,2.))*step(-.05,uS)*step(uS,1.05):0.;col+=vec3(1.,.98,.9)*bandL*.26;
 gl_FragColor=vec4(col,1.);}`;
const SHF = `precision highp float;varying vec2 v;uniform vec2 sz;uniform float bl,al;float e(float x){x=clamp(x*1.25,-6.,6.);float a=exp(x),b=exp(-x);return .5+.5*(a-b)/(a+b);}
float bx(vec2 p,float b){vec2 a=(sz-abs(p))/b,c=(sz+abs(p))/b;return e(a.x)*e(c.x)*e(a.y)*e(c.y);}void main(){float s=bx(v,bl)*.55+bx(v+vec2(-.01,.012),bl*.32)*.30;gl_FragColor=vec4(.03,.10,.06,s*al);}`;
const R = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, powerPreference: 'high-performance' }), sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(24, 1, 100, 20000);
let W = 1, HH = 1, dist = 1, ratio = Math.min(devicePixelRatio || 1, 1.75);
const blank = new THREE.CanvasTexture(Object.assign(document.createElement('canvas'), { width: 4, height: 4 }));
const noise = (() => { const d = new Uint8Array(256 * 256 * 4); let s = 7; for (let i = 0; i < d.length; i += 4) { s = Math.imul(s ^ s >>> 15, 1 | s) + 0x6d2b79f5 | 0; d[i] = d[i + 1] = d[i + 2] = (s ^ s >>> 14) & 255; d[i + 3] = 255; } const t = new THREE.DataTexture(d, 256, 256, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; })();
const tex = {}, mats = [], geo = new THREE.PlaneGeometry(AR, 1, 150, 60), geoS = new THREE.PlaneGeometry(AR, 1, 50, 22), shg = new THREE.PlaneGeometry(2, 2);
const mk = (piece, u = {}) => { const m = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, transparent: true, depthWrite: true, uniforms: Object.fromEntries(Object.entries({ tF: tex.front, tB: tex.back, tM: tex.map, tN: noise, dA: blank, dB: blank, uT: 0, uIdle: 1, uBend: 0, uWave: 0, uStrain: 0, uCurl: 0, uS: 1.3, uGap: 0, uCrack: 0, uPiece: piece, uInkL: 1, uInkR: 1, uGlow: 0, uBack: 0, uDyn: 1, uLamp: new THREE.Vector2(.12, .5), uEye: new THREE.Vector3(), ...u }).map(([k, v]) => [k, { value: v }])) }); mats.push(m); return m; };
/* a sheet = springs for its pose, one or two meshes, and one soft shadow per mesh */
const SP = (k, d) => ({ k, d }), KEYS = ['x', 'y', 'w', 'rx', 'ry', 'rz', 'z'];
class Sheet {
  constructor(pieces, g, pose, ks = 46, kd = 11.5, ord = 0) { this.g = new THREE.Group(); this.ks = ks; this.kd = kd; this.p = { ...pose }; this.t = { ...pose }; this.v = Object.fromEntries(KEYS.map(k => [k, 0])); this.wave = 0; this.wv = 0; this.off = 0; this.offT = 0; this.offV = 0;
    this.m = pieces.map(i => { const m = new THREE.Mesh(g, mk(i)); m.renderOrder = ord * 2 + 1; this.g.add(m); return m; }); this.s = pieces.map(i => { const m = new THREE.Mesh(shg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, vertexShader: 'varying vec2 v;uniform vec2 sz;uniform float bl;void main(){v=position.xy*(sz+bl*2.6);gl_Position=projectionMatrix*modelViewMatrix*vec4(v,0.,1.);}', fragmentShader: SHF, uniforms: { sz: { value: new THREE.Vector2(1.1, .5) }, bl: { value: .1 }, al: { value: .42 } } })); m.renderOrder = ord * 2; sc.add(m); return m; }); sc.add(this.g); }
  set(k, v) { this.m.forEach(m => m.material.uniforms[k].value = v); }
  step(dt, T) {
    let sp = 0; for (const k of KEYS) { const a = (this.t[k] - this.p[k]) * this.ks - this.v[k] * this.kd; this.v[k] += a * dt; this.p[k] += this.v[k] * dt; if (still) { this.p[k] = this.t[k]; this.v[k] = 0; } }
    sp = Math.min(1.5, Math.hypot(this.v.x, this.v.y) / 1500 + Math.abs(this.v.ry) * .22 + Math.abs(this.v.w) / 2600); this.wave += (sp - this.wave) * Math.min(1, dt * (sp > this.wave ? 9 : 2.3));
    this.offV += ((this.offT - this.off) * 60 - this.offV * 10) * dt; this.off += this.offV * dt; if (still) this.off = this.offT;
    const p = this.p, s = p.w / AR; this.g.position.set(p.x - W / 2, HH / 2 - p.y, p.z); this.g.rotation.set(p.rx, p.ry, p.rz, 'ZYX'); this.g.scale.setScalar(s);
    this.set('uT', T); this.set('uWave', still ? 0 : this.wave); this.set('uIdle', still ? .5 : 1); this.set('uBend', this.v.ry * .05 + this.v.x / 9000);
    if (this.m.length > 1) { const o = this.off, a = this.m[0], b = this.m[1]; a.position.set(-.035 * o, .012 * o, .02 * o); a.rotation.z = .028 * o; b.position.set(.10 * o, -.075 * o, .05 * o); b.rotation.set(0, .22 * o, 0); b.rotation.z = -.13 * o; b.position.x += .0 }
    const lift = .055 + p.z / Math.max(p.w, 1) * .9; this.s.forEach((h, i) => { const two = this.s.length > 1, c = Math.abs(Math.cos(p.ry)), ct = Math.abs(Math.cos(p.rx)), w = two ? (i ? 1 - TEAR : TEAR) : 1, cx = two ? (i ? (TEAR + 1) / 2 - .5 : TEAR / 2 - .5) * AR : 0, m = this.m[i], sg = Math.cos(p.ry) < 0 ? -1 : 1;
      h.material.uniforms.sz.value.set(Math.max(.02, w * AR / 2 * c), .5 * ct); h.material.uniforms.bl.value = .045 + lift * .9; const lx = (cx + m.position.x) * c * sg + lift * .45, ly = m.position.y * ct - lift * 1.15, r = p.rz + m.rotation.z; h.position.set(p.x - W / 2 + (lx * Math.cos(p.rz) - ly * Math.sin(p.rz)) * s, HH / 2 - p.y + (lx * Math.sin(p.rz) + ly * Math.cos(p.rz)) * s, -60); h.rotation.z = r; h.scale.setScalar(s); h.visible = p.y > -p.w * .8 && p.y < HH + p.w * .8; }); this.g.visible = p.y > -p.w && p.y < HH + p.w && p.x > -p.w && p.x < W + p.w; }
}
const api = { warm: t => R.initTexture(t),  rigid: (s, d) => { s.p.y += d; s.t.y += d; },  still, note: null, slips: [], onframe: null, W: () => W, H: () => HH, ready: null, TEAR };
const size = () => { W = document.documentElement.clientWidth; HH = innerHeight; dist = HH / 2 / Math.tan(cam.fov * Math.PI / 360); cam.aspect = W / HH; cam.position.z = dist; cam.near = dist * .2; cam.far = dist * 4; cam.updateProjectionMatrix(); R.setPixelRatio(ratio); R.setSize(W, HH, false); };
const load = async n => { const b = await (await fetch(`img/${n}.webp`)).blob(), im = await createImageBitmap(b, { imageOrientation: 'flipY' }), t = new THREE.Texture(im); t.flipY = false; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = Math.min(4, R.capabilities.getMaxAnisotropy()); t.needsUpdate = true; tex[n] = t; };
/* pointer: tilts the sheet, and is the lamp when it passes over it */
const M = { x: 0, y: 0, in: 0, seen: 0 }, ray = new THREE.Raycaster(), flat = new THREE.Plane(), hit = new THREE.Vector3(), lamp = { x: .118, y: .5, b: 0 }; api.lamp = lamp; api.pointer = M;
addEventListener('pointermove', e => { M.x = e.clientX; M.y = e.clientY; M.seen = 1; }, { passive: true });
const uvAt = (x, y, sh) => { ray.setFromCamera({ x: x / W * 2 - 1, y: 1 - y / HH * 2 }, cam); const nrm = new THREE.Vector3(0, 0, 1).applyQuaternion(sh.g.quaternion); flat.setFromNormalAndCoplanarPoint(nrm, sh.g.position); if (!ray.ray.intersectPlane(flat, hit)) return null; const l = sh.g.worldToLocal(hit.clone()); return { u: l.x / AR + .5, v: l.y + .5 }; }; api.uvAt = uvAt;
let last = 0, T = 0, slow = 0, frames = 0;
const frame = now => { requestAnimationFrame(frame); if (document.hidden) { last = 0; return; } const dt = Math.min(.034, last ? (now - last) / 1000 : .016); if (last) { slow = slow * .95 + Math.min(100, now - last) * .05; if (++frames > 45 && slow > 19.5 && ratio > 1) { ratio = Math.max(1, ratio * .85); frames = 0; size(); } } last = now; T += still ? 0 : dt;
  api.onframe && api.onframe(dt, T); api.slips.forEach(q => { q.g.visible = q.t.y < HH * 1.5 || q.p.y < HH * 1.45; if (q.g.parent) q.s.forEach(h => h.material.visible = q.g.visible); }); const all = [api.note, ...api.slips.filter(q => q.g.visible)]; for (let i = 0; i < 2; i++) all.forEach(s => s.step(dt / 2, T));
  sc.updateMatrixWorld(); const uv = uvAt(M.x, M.y, api.note), inside = M.seen && uv && uv.u > -.03 && uv.u < 1.03 && uv.v > -.05 && uv.v < 1.05; M.in = inside ? 1 : 0; const tx = inside ? uv.u : lamp.hx ?? .118, ty = inside ? uv.v : lamp.hy ?? .5; lamp.x += (tx - lamp.x) * Math.min(1, dt * 9); lamp.y += (ty - lamp.y) * Math.min(1, dt * 9); lamp.b += ((inside ? 1 : lamp.rest ?? .85) - lamp.b) * Math.min(1, dt * 5);
  api.note.m.forEach(m => { const u = m.material.uniforms; u.uLamp.value.set(lamp.x, lamp.y); u.uBack.value = lamp.b; }); mats.forEach(m => m.uniforms.uEye.value.copy(cam.position)); R.render(sc, cam); };
api.ready = (async () => { await Promise.all(['front', 'back', 'map'].map(load)); size(); addEventListener('resize', () => { size(); api.onresize && api.onresize(); });
  api.note = new Sheet([0, 1], geo, { x: W * .5, y: HH * 1.5, w: Math.min(W * .7, 900), rx: -.9, ry: -3.6, rz: .3, z: 0 }); api.slips = Array.from({ length: 5 }, (_, i) => new Sheet([2], geoS, { x: W * .64, y: HH * 1.8, w: 300, rx: 0, ry: Math.PI, rz: Math.PI / 2, z: i * 8 }, 58 - i * 4, 12, i + 1)); api.slips.forEach(q => q.m[0].material.depthTest = false); requestAnimationFrame(frame); })();
return api; })();
