/* The landscape of the note: a sea drawn with engraved lines, as on the back of a banknote. It is the weather of the
   vault: calm while everyone is covered, rough after a crash. One small shader, no texture, on its own canvas. */
const Sea = (() => {
  const cv = document.getElementById('sea'), still = matchMedia('(prefers-reduced-motion:reduce)').matches, gl = cv.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  const api = { set() { }, swell() { }, lift: null }; if (!gl || !gl.getExtension('OES_standard_derivatives')) return api;
  const FS = `#extension GL_OES_standard_derivatives : enable
precision highp float;uniform vec2 R,M;uniform float q,t,hz,rough,ink,calm,pan,pe,sun,up,cy;
float line(float v,float w){float a=fwidth(v)*.9;float d=abs(fract(v)-.5);return smoothstep(w*.5+a,w*.5-a,d)*smoothstep(.75,.25,fwidth(v));}
/* swells in world units: x along the shore, y away from the viewer. A storm sharpens the crests */
float swell(vec2 w){float a=sin(w.y*1.0+t*.70+1.1*sin(w.x*.5+t*.13)),b=sin(w.y*2.1+w.x*.8+t*1.0+1.7+.5*a),c=sin(w.y*3.7-w.x*1.7+t*1.4+.8*b);
 float r=1.-2.*abs(sin(w.y*.8+w.x*.35+t*.62+.7*sin(w.x*.9-t*.2)));return mix(a*.52+b*.30+c*.14,r*.62+b*.26+c*.16,rough);}
void main(){vec2 p=vec2(gl_FragCoord.x,R.y*q-gl_FragCoord.y)/q;float k=0.,d=p.y-hz;vec2 c=p-vec2(R.x*.5,0.);
 float far=length(p-M),rp=pe*exp(-far*.012)*sin(far*.06-t*5.);
 if(d>0.){float z=1./(d+42.);vec2 w=vec2(c.x*z*2.6+pan,z*520.);float near=1.-exp(-d/90.),gap=(130.+d)/36.; // lines spread towards the viewer
  float h=swell(w),sl=(swell(w+vec2(.05,.30))-h)*1.7;
  float v=36.*log(1.+d/130.)+(h*(1.7+1.7*rough)+rp*.8)*near;
  float tone=clamp(.30+sl*(.55+.2*rough)-h*.20,.03,1.);tone=mix(.24,tone,near);
  k=line(v,.08+.66*tone);
  float dark=smoothstep(.50,.92,tone)*near;k=max(k,dark*line(v*.5+c.x*.05+h,.46*dark));      // cross hatching in the troughs
  float foam=smoothstep(.55,.95,h+.22*sin(w.x*7.+w.y*3.-t))*near;k*=1.-foam*(.45+.55*rough);
  float gl=exp(-pow((p.x-sun*R.x)/(30.+d*.5),2.))*up;k*=1.-gl*.75*smoothstep(-.2,.6,sin(w.y*6.+w.x*4.+t*1.3));
  k=max(k*smoothstep(0.,4.,d),1.-smoothstep(.3,1.3,d));
 }else{ // sky: thin broken lines, a paper sun with a guilloche edge, and its rays
  vec2 s=p-vec2(sun*R.x,hz+R.y*(.34*(1.-up)-.045));float r=length(s),a=atan(s.y,s.x),r0=min(R.x,R.y)*.15,hi=clamp(-d/(hz*.95),0.,1.);
  float cl=.5+.5*sin(p.x*.0042+t*.03+2.2*sin(p.y*.013))*sin(p.y*.021+p.x*.0016-t*.02+1.),side=mix(.25,1.,smoothstep(.40,.72,p.x/R.x));
  k=line((p.y+1.6*sin(p.x*.008+t*.1))/9.3,.05+.24*cl*(1.-hi)+.30*rough*cl)*(1.-hi)*side*mix(.35,1.,up);
  float e=0.;for(int i=0;i<4;i++){float f=float(i);float g=r-r0*1.12-r0*.085*sin(a*(22.)+f*1.571+t*.10*(mod(f,2.)*2.-1.));e=max(e,1.-smoothstep(.45,1.5,abs(g)));}
  float ray=line(a*22.918+.2*sin(r*.03-t*.4),.30*exp(-(r-r0)/(r0*1.7)))*smoothstep(r0*1.26,r0*1.42,r)*exp(-(r-r0)/(r0*2.))*side;
  k=max(k*smoothstep(r0*1.2,r0*1.6,r),max(e,ray*1.2)*(1.-rough*.55));k=max(k*up,1.-smoothstep(.3,1.3,-d));}
 k=clamp(k,0.,1.)*ink*mix(1.,calm,smoothstep(cy-R.y*.05,cy+R.y*.03,p.y));
 gl_FragColor=vec4(mix(vec3(.859,.894,.847),vec3(.071,.314,.184),k),1.);}`;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o)); return o; }, pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}')); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.bindAttribLocation(pr, 0, 'a'); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const U = n => gl.getUniformLocation(pr, n), u = Object.fromEntries('R M q t hz rough ink calm pan pe sun up cy'.split(' ').map(n => [n, U(n)]));
  /* each value glides to its target, so changing page is a camera move */
  const now = { hz: .6, rough: 0, ink: 0, calm: .4, pan: 0, sun: .78, up: 1, cy: .8 }, to = { ...now, ink: .4 }; let W = 1, H = 1, q = Math.min(devicePixelRatio || 1, 1.5), T = 40, last = 0, slow = 16, n = 0, pe = 0, first = true; const M = { x: -9e3, y: -9e3 };
  const size = () => { W = document.documentElement.clientWidth; H = innerHeight; cv.width = Math.round(W * q); cv.height = Math.round(H * q); gl.viewport(0, 0, cv.width, cv.height); };
  size(); let ow = innerWidth; addEventListener('resize', () => { if (innerWidth === ow && matchMedia('(pointer:coarse)').matches) return; ow = innerWidth; size(); if (still) draw(); });
  addEventListener('pointermove', e => { const d = Math.hypot(e.clientX - M.x, e.clientY - M.y); M.x = e.clientX; M.y = e.clientY; if (d < 400) pe = Math.min(1, pe + d / 500); }, { passive: true });
  const draw = () => { gl.uniform2f(u.R, W, H); gl.uniform2f(u.M, M.x, M.y); gl.uniform1f(u.q, q); gl.uniform1f(u.t, T); gl.uniform1f(u.hz, now.hz * H); gl.uniform1f(u.rough, now.rough); gl.uniform1f(u.ink, now.ink); gl.uniform1f(u.calm, now.calm); gl.uniform1f(u.pan, now.pan); gl.uniform1f(u.pe, pe); gl.uniform1f(u.sun, now.sun); gl.uniform1f(u.up, now.up); gl.uniform1f(u.cy, now.cy * H); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  const frame = t => { requestAnimationFrame(frame); if (document.hidden) { last = 0; return; } const gap = last ? t - last : 16, dt = Math.min(.05, gap / 1000); if (last) { slow += (Math.min(60, gap) - slow) * .05; if (++n > 90 && slow > 21 && q > .8) { q = Math.max(.8, q * .85); n = 0; size(); } } last = t;
    const e = 1 - Math.exp(-dt * 1.9); for (const k in now) now[k] += (to[k] - now[k]) * e; pe *= Math.exp(-dt * 1.4); T += dt * (1 + now.rough * 1.1); draw(); if (api.lift) api.lift(Math.sin(T * .75) * (4 + 7 * now.rough), Math.sin(T * .53 + 1) * (.25 + .8 * now.rough)); };
  api.set = v => { Object.assign(to, v); if (first || still) { const i = now.ink; Object.assign(now, to); if (!still) now.ink = i; first = false; } if (still) draw(); };
  api.swell = () => { pe = 1; M.x = innerWidth * .72; M.y = innerHeight * .8; };
  if (still) draw(); else requestAnimationFrame(frame); return api;
})();
