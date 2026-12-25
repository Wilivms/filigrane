/* The vault room behind every page: a wall of deposit boxes, one box for each encrypted operation read from the chain.
   A door is open when the chosen reader can decrypt that operation. The doors were rendered once in Blender as eight
   steps of opening; this shader assembles the wall, animates each door and moves the light. */
const Wall = (() => {
  const wrap = document.getElementById('wall'), cv = wrap.firstElementChild, still = matchMedia('(prefers-reduced-motion:reduce)').matches, gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  const OVER = 160, SW = 32, SH = 128, api = { cw: 160, ch: 107, cols: 9, set() { }, at: () => null, knock() { }, shake() { }, alarm() { }, gust() { }, ok: !!gl };
  api.measure = () => { const W = document.documentElement.clientWidth; api.cols = Math.max(3, Math.round(W / 160)); api.cw = W / api.cols; api.ch = api.cw / 1.5; const s = document.documentElement.style; s.setProperty('--cw', api.cw + 'px'); s.setProperty('--ch', api.ch + 'px'); s.setProperty('--lc', W <= 940 ? 1 : Math.round(api.cols * .44)); };
  api.measure(); if (!gl) { document.body.classList.add('nowall'); return api; }
  const FS = `#version 300 es
precision highp float;precision highp sampler2DArray;uniform sampler2DArray A,B;uniform sampler2D S,T;uniform vec2 R,M,cell;uniform float q,t,org,al,lamp;out vec4 O;
float h1(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.y);}
float lay(float f,float k){return f<.5?0.:2.+k*7.+f-1.;}
float lb(float f,float k){return f<.5?0.:(abs(k-1.)<.5?7.:0.)+f;}
float ang(float k){k/=7.;return k*k*(3.-2.*k)*1.693;}
/* between two rendered steps the door of the nearer one is narrowed to the exact angle, over the inside of the open box: no ghost */
vec2 swing(vec2 u,float o,float f,float w,out float inside){float a=ang(o),e=.034,E=e+w*cos(a)+.045*sin(a);inside=step(E,u.x);return vec2(e+(u.x-e)*cos(ang(f))/max(cos(a),.05),u.y);}
void main(){vec2 c=vec2(gl_FragCoord.x,R.y*q-gl_FragCoord.y)/q+vec2(0.,org),g=c/cell,id=floor(g);if(id.y<0.){O=vec4(.05,.21,.13,1.);return;}
 vec4 s=texelFetch(S,ivec2(id),0)*255.;vec2 u=g-id,big=(mod(id,2.)+u)*.5;float o=s.r/255.*7.,f=floor(o),m=smoothstep(.0,1.,o-f);vec3 a;vec2 key=id;
 vec2 gx=dFdx(g),gy=dFdy(g);
 if(s.g<.5)a=textureGrad(A,vec3(big,1.),gx*.5,gy*.5).rgb;
 else if(s.g>2.5)a=textureGrad(A,vec3(.2+u*.3,1.),gx*.3,gy*.3).rgb;
 else if(s.g>1.5){key=floor(id*.5)+.5;if(o>0.&&o<5.){float n;vec2 v=swing(big,o,f,.945,n);a=n>.5?textureGrad(B,vec3(big,lb(7.,s.b)),gx*.5,gy*.5).rgb:textureGrad(B,vec3(v,lb(f,s.b)),gx*.5,gy*.5).rgb;}else{a=textureGrad(B,vec3(big,lb(f,s.b)),gx*.5,gy*.5).rgb;if(m>0.)a=mix(a,textureGrad(B,vec3(big,lb(min(f+1.,7.),s.b)),gx*.5,gy*.5).rgb,m);}}
 else if(o>0.&&o<5.){float n;vec2 v=swing(u,o,f,.93,n);a=n>.5?textureGrad(A,vec3(u,lay(7.,s.b)),gx,gy).rgb:textureGrad(A,vec3(v,lay(f,s.b)),gx,gy).rgb;}
 else{a=textureGrad(A,vec3(u,lay(f,s.b)),gx,gy).rgb;if(m>0.)a=mix(a,textureGrad(A,vec3(u,lay(min(f+1.,7.),s.b)),gx,gy).rgb,m);}
 float open=s.r/255.;
 if(s.a>.5&&open<.02&&s.g>.5){vec2 w=s.g>1.5?(big-vec2(.5,.3135))/vec2(.088,.047):(u-vec2(.5,.322))/vec2(.118,.062);if(abs(w.x)<1.&&abs(w.y)<1.){float k=s.a-1.;vec2 z=(vec2(mod(k,8.),floor(k/8.))+w*.5+.5)/8.;a=mix(a,vec3(.03,.16,.10),textureGrad(T,z,gx*.2,gy*.2).a*(1.-open*50.));}}
 a*=s.g<.5||s.g>2.5?vec3(.86,.84,.88):vec3(.94+.12*h1(key));
 /* late sun through tall barred windows, sliding along the wall */
 float x=c.x+c.y*.62+t*5.,w=abs(fract(x/760.)-.5)*760.,bar=smoothstep(4.,17.,abs(w-128.))*smoothstep(3.,14.,abs(fract((c.y-c.x*.12)/330.)-.5)*330.);
 float sun=smoothstep(268.,238.,w)*mix(1.,bar,.75)*(.82+.18*sin(t*.21+x*.002));float L=mix(.60,1.08,sun*(1.-al));vec3 tint=mix(vec3(.90,1.,1.02),vec3(1.10,1.,.84),sun*(1.-al));
 float d=length(c-M);L+=lamp*.42*exp(-d*d/52000.);L=mix(L,max(L,1.30),open*.9);tint=mix(tint,vec3(1.10,1.,.86),open*.7);
 float br=smoothstep(.10,.34,a.r-a.b);float gl=pow(.5+.5*sin((c.x+c.y*.7)*.0058-t*.42-M.x*.004),14.);
 vec3 col=a*L*tint;col+=br*gl*vec3(1.,.82,.48)*.42*(1.-al*.6);
 if(al>.01){vec2 v=c-vec2(R.x*.5,org+R.y*.02);float an=atan(v.y,v.x),be=pow(.5+.5*cos(an*1.-t*1.7),10.);col*=1.-al*.10;col+=a*vec3(1.6,.62,.16)*be*al*1.1;}
 O=vec4(col+(h1(gl_FragCoord.xy)-.5)/220.,1.);}`;
  const sh = (k, s) => { const o = gl.createShader(k); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o)); return o; }, pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, '#version 300 es\nin vec2 a;void main(){gl_Position=vec4(a,0.,1.);}')); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.bindAttribLocation(pr, 0, 'a'); gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries('A B S T R M cell q t org al lamp'.split(' ').map(n => [n, gl.getUniformLocation(pr, n)])); 'ABST'.split('').forEach((n, i) => gl.uniform1i(u[n], i));
  const load = src => { const get = () => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; }); return get().catch(get); };
  const strip = (unit, im, w, h) => { const n = im.height / h; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture()); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA, w, h, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, im); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v); };
  /* wall state: opening, kind of cell (0 riveted plate, 1 box, 2 quarter of a large box, 3 plain), content, label */
  const st = new Uint8Array(SW * SH * 4), now = new Float32Array(SW * SH), to = new Float32Array(SW * SH), wait = new Float32Array(SW * SH), who = new Int16Array(SW * SH).fill(-1); let dirty = true, busy = false, ready = false, laid = false, first = true;
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SW, SH, 0, gl.RGBA, gl.UNSIGNED_BYTE, st);
  const lc = Object.assign(document.createElement('canvas'), { width: 2048, height: 720 }), lg = lc.getContext('2d'), words = new Map(), lt = gl.createTexture(); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, lt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lc); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const word = w => { if (!w) return 0; if (!words.has(w) && words.size < 63) { const k = words.size; words.set(w, k + 1); lg.font = '600 58px "Hanken Grotesk"'; lg.textAlign = 'center'; lg.textBaseline = 'middle'; lg.fillStyle = '#000'; lg.fillText(w, (k % 8 + .5) * 256, (Math.floor(k / 8) + .54) * 90, 240); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, lt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lc); gl.generateMipmap(gl.TEXTURE_2D); } return words.get(w) || 0; };
  const C = { bars: 0, notes: 1, coins: 2, empty: 3 }, hash = (i, j) => { let h = Math.imul(i * 73 + j * 151 + 11, 2654435761) >>> 0; h ^= h >>> 15; return (h % 1000) / 1000; };
  /* lay: { calm: [{x0,y0,x1,y1}] in page pixels, rows: number of rows, fixed(i,j) -> {open, content} or null, op(k) -> {label, open, content}, from: [x,y] where a wave starts } */
  api.set = ({ calm = [], rows = 40, fixed = () => null, op, from }) => {
    const n = Math.min(SW, api.cols + 2), blank = (i, j) => calm.some(r => (i + .98) * api.cw > r.x0 && (i + .02) * api.cw < r.x1 && (j + .98) * api.ch > r.y0 && (j + .02) * api.ch < r.y1); let k = 0; who.fill(-1); const used = new Set(), f = from || [n * .6, 2], T0 = performance.now() / 1000;
    const put = (i, j, kind, d, n0) => { const p = j * SW + i; if (p >= SW * SH) return; st[p * 4 + 1] = kind; who[p] = n0; const o = d && d.open ? 1 : 0; if (d) st[p * 4 + 2] = C[d.content] ?? 0; st[p * 4 + 3] = d && d.label ? word(d.label) : 0; if (to[p] !== o) { to[p] = o; const ci = kind === 2 ? i - i % 2 + .5 : i, cj = kind === 2 ? j - j % 2 + .5 : j; wait[p] = T0 + (d && d.delay !== undefined ? d.delay : Math.hypot(ci - f[0], cj - f[1]) * .075 + hash(ci | 0, cj | 0) * .12); } if (still || !ready) now[p] = o; };
    for (let j = 0; j < Math.min(rows, SH); j++) for (let i = 0; i < n; i++) { if (used.has(j * SW + i)) continue;
      const a = i - i % 2, b = j - j % 2, q4 = [[a, b], [a + 1, b], [a, b + 1], [a + 1, b + 1]];
      if (blank(i, j)) { put(i, j, q4.every(([x, y]) => blank(x, y)) ? 0 : 3, null, -1); continue; }
      const fx = fixed(i, j); if (fx) { put(i, j, 1, fx, -1); continue; }
      const free = i === a && j === b && a + 1 < api.cols && q4.every(([x, y]) => !blank(x, y) && !fixed(x, y)), d = op ? op(k, j) : null;
      if (free && hash(a + 5, b + 3) < .36) { q4.forEach(([x, y]) => { used.add(y * SW + x); put(x, y, 2, d && { ...d, content: d.content === 'notes' ? 'notes' : 'bars' }, k); }); k++; continue; } put(i, j, 1, d, k); k++; }
    laid = true; if (ready && first) arrive(); dirty = busy = true; };
  /* first sight of the wall: every box stands open, then the doors shut one after the other */
  const arrive = () => { if (!laid) return; first = false; const t = performance.now() / 1000; for (let p = 0; p < now.length; p++) { const box = st[p * 4 + 1] === 1 || st[p * 4 + 1] === 2; now[p] = api.intro && !still && box ? 1 : still ? to[p] : 0; const i = p % SW, j = p / SW | 0, big = st[p * 4 + 1] === 2, x = big ? i - i % 2 : i, y = big ? j - j % 2 : j; if (now[p] !== to[p]) wait[p] = t + (api.intro ? .9 + (api.cols - x + y) * .085 : (x + y) * .05); } };
  api.at = (x, y) => { const i = Math.floor(x / api.cw), j = Math.floor(y / api.ch); return i < 0 || j < 0 || i >= SW || j >= SH ? null : { k: who[j * SW + i], open: to[j * SW + i], p: j * SW + i }; };
  api.knock = p => { const kind = st[p * 4 + 1], i = p % SW, j = p / SW | 0, ps = kind === 2 ? [0, 1, SW, SW + 1].map(d => (j - j % 2) * SW + i - i % 2 + d) : [p]; ps.forEach(e => { if (!to[e]) now[e] = .16; }); busy = true; };
  /* a break-in: some of the closed doors jump, and hold */
  api.shake = () => { const n = Math.random() * 7 | 0; for (let p = 0; p < now.length; p++) { const k = st[p * 4 + 1], i = p % SW, j = p / SW | 0; if (k !== 1 && k !== 2 || to[p]) continue; const x = k === 2 ? i - i % 2 : i, y = k === 2 ? j - j % 2 : j; if ((x * 3 + y * 5 + n) % 7 < 3) { now[p] = .13; wait[p] = 0; } } busy = true; };
  let W = 1, H = 1, q = Math.min(devicePixelRatio || 1, 1.5), T = 20, last = 0, slow = 16, n = 0, al = 0, alT = 0, lamp = 0, lampT = 0; const M = { x: -999, y: -999, a: -999, b: -999 };
  api.alarm = v => { alT = v; if (still) al = v; }; api.gust = () => { lampT = lamp = 1.8; };
  const size = () => { W = document.documentElement.clientWidth; H = innerHeight + OVER * 2; cv.width = Math.round(W * q); cv.height = Math.round(H * q); cv.style.height = H + 'px'; gl.viewport(0, 0, cv.width, cv.height); }; api.size = size;
  const frame = ms => { if (!still) requestAnimationFrame(frame); if (document.hidden) { last = 0; return; } const gap = last ? ms - last : 16, dt = Math.min(.05, gap / 1000); last = ms; slow += (Math.min(60, gap) - slow) * .05; if (++n > 60 && slow > 21 && q > .85) { q = Math.max(.85, q * .85); n = 0; size(); }
    if (busy) { busy = false; const t = ms / 1000; for (let p = 0; p < now.length; p++) { if (now[p] === to[p]) continue; busy = true; if (t < wait[p]) continue; const d = to[p] - now[p]; now[p] = Math.abs(d) < .004 ? to[p] : now[p] + Math.sign(d) * Math.min(Math.abs(d), dt * (.45 + 2.7 * Math.abs(d))); } for (let p = 0; p < now.length; p++) st[p * 4] = now[p] * 255; dirty = true; }
    if (dirty) { dirty = false; gl.activeTexture(gl.TEXTURE2); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SW, SH, gl.RGBA, gl.UNSIGNED_BYTE, st); }
    const y = scrollY - OVER; T += still ? 0 : dt; al += (alT - al) * dt * 2.2; lamp += ((M.a > -900 ? 1 : 0) - lamp) * dt * 2.5; M.x += (M.a - M.x) * Math.min(1, dt * 9); M.y += (M.b - M.y) * Math.min(1, dt * 9);
    cv.style.transform = `translate3d(0,${y}px,0)`; gl.uniform2f(u.R, W, H); gl.uniform2f(u.M, M.x, M.y + scrollY); gl.uniform2f(u.cell, api.cw, api.ch); gl.uniform1f(u.q, q); gl.uniform1f(u.t, T); gl.uniform1f(u.org, y); gl.uniform1f(u.al, al); gl.uniform1f(u.lamp, lamp); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; if (M.a < -900) { M.x = e.clientX; M.y = e.clientY; } M.a = e.clientX; M.b = e.clientY; }, { passive: true });
  if (still) { addEventListener('scroll', () => frame(performance.now()), { passive: true }); setInterval(() => frame(performance.now()), 400); }
  size(); api.ready = Promise.all([load('img/boxes.webp'), load('img/large.webp')]).then(([a, b]) => { strip(0, a, 480, 320); strip(1, b, 720, 480); ready = true; arrive(); busy = true; cv.style.opacity = 1; requestAnimationFrame(frame); });
  return api;
})();
