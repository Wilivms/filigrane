/* The landscape behind every page: hills rendered once in Blender, clouds that drift, wind in the grass.
   It is the weather of the vault: sunny while everyone is covered, a storm after a crash.
   One small shader on its own canvas, seven texture reads at most, so it stays smooth. */
const Sky = (() => {
  const cv = document.getElementById('sky'), still = matchMedia('(prefers-reduced-motion:reduce)').matches, gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  const api = { set() { }, gust() { }, lift: null }; if (!gl) return api;
  const FS = `precision highp float;uniform sampler2D D,S,C;uniform vec2 R,M,P;uniform float q,t,tilt,st,pan,wind,flash;
float h1(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.y);}
vec3 cloud(vec2 u){return (u.y<0.||u.y>1.)?vec3(0.):texture2D(C,u).rgb;}
void main(){vec2 p=vec2(gl_FragCoord.x,R.y*q-gl_FragCoord.y)/q;float ph=P.x*P.y,hy=R.y-ph*.92,sh=tilt*ph*.86; // plate size, skyline, how far the camera looks up
 float e=clamp((p.y-sh*.5)/hy,-.3,1.2),storm=smoothstep(0.,1.,st);
 vec3 sky=mix(mix(vec3(.459,.690,.878),vec3(.725,.855,.918),smoothstep(-.05,.62,e)),vec3(.985,.940,.835),smoothstep(.52,1.12,e));
 vec3 low=mix(vec3(.553,.631,.639),vec3(.780,.816,.788),smoothstep(0.,1.,e));
 float sun=exp(-length((p-vec2(R.x*.80,hy+sh*.6))/vec2(R.x*.42,R.y*.42))*1.9);sky+=vec3(.20,.12,.0)*sun;
 if(storm>0.){vec2 w=vec2(p.x/(R.y*3.)+t*.006,.62-p.y/(R.y*2.4));float c=textureLod(C,w,4.).g*.6+textureLod(C,w*vec2(2.,1.1)+vec2(.3,.05),3.).b*.4;low*=.90+.14*c;}
 sky=mix(sky,low+flash*.22,storm);
 float a=1.,top=smoothstep(60.,150.,p.y); // nothing drifts behind the menu
 float big=max(R.x,R.y*1.15);vec3 c;vec2 u;
 for(int i=0;i<3;i++){float f=float(i),w=big*(i==0?.95:i==1?1.75:2.3),b=hy+(i==0?sh*.62+w*.030:i==1?sh*.80-R.y*.02:sh*1.12-R.y*.60);
  u=vec2((p.x-M.x*(4.+f*5.))/w+(i==0?.37:i==1?.055:.62)+pan*(.03+f*.02)+t*(.0009+.0007*f)*(1.+storm*2.5),1.+(p.y-b)/(w/3.));
  c=cloud(u);vec3 day=vec3(.62,.735,.87)*(.64+.36*c.g)+vec3(.44,.32,.17)*c.r*1.08,dark=vec3(.40,.47,.485)+vec3(.27,.28,.27)*c.r+.10*c.g;
  float far=i==0?.42:i==1?.10:.0;sky=mix(sky,mix(mix(day,dark+flash*.25,storm),sky,far),c.b*top*mix(1.,.72,storm));}
 vec3 o=sky;vec2 g=vec2((p.x-R.x*.5-M.x*16.)/P.x+.5,(p.y-(R.y-ph)-sh-M.y*8.)/ph);
 if(g.y>-.02){float near=smoothstep(.52,1.,g.y),blow=wind+storm*1.1,gust=smoothstep(.35,1.,sin(g.x*7.+g.y*3.-t*(.9+.5*blow)+1.6*sin(g.y*9.+t*.23)));
  float s=(sin(g.x*70.+g.y*26.-t*2.3)*.45+sin(g.x*173.-t*3.7+g.y*60.)*.25+gust*.9)*near*near*.0032*(1.+1.3*blow);
  vec2 v=vec2(g.x+s,min(g.y+abs(s)*.4,.998));vec4 d=st<1.?texture2D(D,v):vec4(0.),n=st>0.?texture2D(S,v):vec4(0.);d=mix(d,n*vec4(vec3(1.+flash*.35),1.),storm);
  float z=1./(g.y+.12),shade=st<1.?textureLod(C,vec2(g.x*z*.32+t*.004,.80+g.y*.16),4.).b:0.;
  d.rgb*=1.-.26*shade*(1.-storm);d.rgb*=1.+.16*gust*smoothstep(.25,.7,g.y);o=o*(1.-d.a)+d.rgb;
  if(st<.99){vec2 k=p/vec2(150.,120.)+vec2(-t*.11,t*.03),i=floor(k),f=fract(k);vec2 r=vec2(h1(i),h1(i+7.7));vec2 m=.2+.6*r+.16*vec2(sin(t*.7+r.x*40.),cos(t*.9+r.y*40.));float dd=length((f-m)*vec2(150.,120.));o+=vec3(1.,.93,.68)*exp(-dd*dd*.35)*.55*step(.45,r.x)*smoothstep(.1,.5,g.y)*(1.-storm);}}
 if(storm>.02){float r=0.;for(int i=0;i<2;i++){float f=float(i);vec2 k=vec2(p.x+p.y*.16,p.y)/vec2(9.+f*8.,150.+f*90.);k.y-=t*(5.2-f*1.2);k.y+=h1(vec2(floor(k.x),f))*9.;float n=h1(floor(k)+f*31.);r+=step(.86,n)*smoothstep(.42,.5,fract(k.x))*smoothstep(.58,.5,fract(k.x))*smoothstep(0.,.8,fract(k.y))*(.26+.14*f);}o=mix(o,vec3(.93,.96,.95),r*storm);}
 gl_FragColor=vec4(o+(h1(gl_FragCoord.xy)-.5)/200.,1.);}`;
  const sh = (k, s) => { const o = gl.createShader(k); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o)); return o; }, pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, '#version 300 es\nin vec2 a;void main(){gl_Position=vec4(a,0.,1.);}')); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, '#version 300 es\n' + FS.replace('precision highp float;', 'precision highp float;out vec4 O;').replace(/texture2D/g, 'texture').replace(/gl_FragColor/g, 'O'))); gl.bindAttribLocation(pr, 0, 'a'); gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries('D S C R M P q t tilt st pan wind flash'.split(' ').map(n => [n, gl.getUniformLocation(pr, n)]));
  const tex = async (unit, src, alpha) => { const im = new Image(); im.src = src; await im.decode(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!alpha); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, alpha ? gl.MIRRORED_REPEAT : gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return im.height / im.width; };
  /* each value glides to its target, so changing page is a camera move */
  const now = { tilt: .55, st: 0, pan: 0, wind: 0 }, to = { ...now, tilt: 0 }; let W = 1, H = 1, q = Math.min(devicePixelRatio || 1, 1.25), T = 60, last = 0, slow = 16, n = 0, flash = 0, asp = .33, storm = false, struck = false; const M = { x: 0, y: 0, a: 0, b: 0 };
  const size = () => { W = document.documentElement.clientWidth; H = innerHeight; cv.width = Math.round(W * q); cv.height = Math.round(H * q); gl.viewport(0, 0, cv.width, cv.height); };
  const draw = () => { gl.uniform2f(u.R, W, H); gl.uniform2f(u.M, M.x, M.y); gl.uniform2f(u.P, Math.max(W * 1.07, H * 1.45), asp); gl.uniform1f(u.q, q); gl.uniform1f(u.t, T); gl.uniform1f(u.flash, flash); for (const k in now) gl.uniform1f(u[k], now[k]); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  const RATE = { tilt: 2.6, st: 1.5, pan: 1.3, wind: .9 };
  const frame = ms => { requestAnimationFrame(frame); if (document.hidden) { last = 0; return; } const gap = last ? ms - last : 16, dt = Math.min(.05, gap / 1000); last = ms; slow += (Math.min(60, gap) - slow) * .05; if (++n > 60 && slow > 21 && q > .9) { q = Math.max(.9, q * .85); n = 0; size(); }
    for (const k in now) { const d = (to[k] - now[k]) * (1 - Math.exp(-dt * RATE[k])); now[k] = Math.abs(to[k] - now[k]) < .0005 ? to[k] : now[k] + d; } now.wind = Math.max(0, now.wind); if (now.st > .55 && to.st && !struck) { flash = 1; struck = true; } if (!to.st) struck = false; flash *= Math.exp(-dt * 2.6);
    T += dt; M.x += (M.a - M.x) * dt * 2.5; M.y += (M.b - M.y) * dt * 2.5; draw(); if (api.lift) api.lift(Math.sin(T * .9) * 5 * (1 + now.st), Math.sin(T * .63) * (.35 + .5 * now.st)); };
  addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; M.a = -(e.clientX / W - .5) * 2; M.b = -(e.clientY / H - .5) * 2; }, { passive: true });
  let ow = innerWidth; addEventListener('resize', () => { if (innerWidth === ow && matchMedia('(pointer:coarse)').matches) return; ow = innerWidth; size(); if (still) draw(); });
  api.set = v => { Object.assign(to, v); if (to.st && !storm) to.st = 0, api.want = 1; else if ('st' in v) api.want = v.st; if (still) { Object.assign(now, to); if (cv.style.opacity) draw(); } };
  api.gust = () => { now.wind = 2.2; };
  size(); for (const [k, i] of [['D', 0], ['S', 1], ['C', 2]]) gl.uniform1i(u[k], i);
  Promise.all([tex(0, 'img/day.webp', 1), tex(2, 'img/clouds.webp')]).then(([a]) => { asp = a; if (still) { Object.assign(now, to); draw(); } else requestAnimationFrame(frame); cv.style.opacity = 1; return tex(1, 'img/storm.webp', 1); }).then(() => { storm = true; if (api.want) api.set({ st: api.want }); }).catch(() => { });
  return api;
})();
