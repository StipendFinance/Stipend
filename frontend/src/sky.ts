// Halftone sky: cobalt-to-cyan gradient, drifting clouds drawn as a rotated dot screen,
// a sun with flare streaks and a faint rainbow ghost, and film grain. Night palette for dark mode.

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`

const FRAG = `
precision highp float;
uniform vec2 res;
uniform float t;
uniform vec2 mouse;
uniform float night;
uniform float dpr;

float h(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
float fbm(vec2 p){ float v=0., a=.5; mat2 r=mat2(.8,.6,-.6,.8);
  for(int i=0;i<5;i++){ v+=a*n(p); p=r*p*2.03+vec2(1.7,9.2); a*=.5; } return v; }

void main(){
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc/res;
  float asp = res.x/res.y;
  vec2 q = vec2(uv.x*asp, uv.y);
  vec2 par = (mouse-.5)*vec2(.025,.015);

  // sky gradient
  vec3 topD = vec3(.06,.18,.76), midD = vec3(.15,.43,.96), lowD = vec3(.50,.76,1.);
  vec3 topN = vec3(.02,.03,.12), midN = vec3(.07,.10,.32), lowN = vec3(.26,.23,.46);
  vec3 top = mix(topD, topN, night), mid = mix(midD, midN, night), low = mix(lowD, lowN, night);
  float g = uv.y;
  vec3 col = mix(low, mid, smoothstep(.0,.55,g));
  col = mix(col, top, smoothstep(.45,1.,g));
  // warm haze toward the sun and a pale horizon behind the meadow
  vec2 sunUv = vec2(.84,.86);
  col = mix(col, mix(vec3(1.,.93,.78), vec3(.55,.45,.75), night), smoothstep(.75,.0,length((uv-sunUv)*vec2(asp,1.)))*.22);
  col = mix(col, mix(vec3(.80,.93,1.), vec3(.30,.26,.50), night), smoothstep(.2,.0,uv.y)*.5);

  // clouds: domain-warped fbm in two banks, drifting
  vec2 cp = q*1.15 + par*4. + vec2(t*.010, 0.);
  vec2 wq = vec2(fbm(cp*.7 + vec2(0., t*.003)), fbm(cp*.7 + vec2(5.2, 1.3)));
  float c1 = fbm(cp + wq*1.4);
  float c2 = fbm(cp*2.4 + wq + vec2(t*.018, 3.1));
  float bankA = smoothstep(.34,.0,abs(uv.y-.50));
  float bankB = smoothstep(.20,.0,abs(uv.y-.82)) * smoothstep(.75,.2,uv.x);
  float shape = c1*.82 + c2*.30;
  float cloud = smoothstep(.50,.66, shape) * clamp(bankA + bankB*.9, 0., 1.);
  cloud = max(cloud, smoothstep(.60,.72, shape)*.55);

  // sun
  vec2 sp = vec2(asp*.84, .86) + par*2.;
  vec2 d = q - sp;
  float r = length(d);
  float ang = atan(d.y,d.x);
  float rays = pow(max(0., .5+.5*sin(ang*14.+n(vec2(ang*3., t*.15))*3.)), 9.) * smoothstep(.55,.0,r);
  float glow = exp(-r*9.)*.85 + exp(-r*34.)*1.5;
  vec3 sunC = mix(vec3(1.,.98,.9), vec3(.85,.88,1.), night);
  float sunAmt = (glow + rays*.35) * (1.-night*.55);

  // halftone screen for clouds + glow, rotated 30deg
  float cell = 7.0*dpr;
  mat2 rot = mat2(.866,-.5,.5,.866);
  vec2 hp = rot*fc / cell;
  vec2 hc = fract(hp)-.5;
  float tone = clamp(cloud*1.1 + sunAmt*.32, 0., 1.);
  float rad = sqrt(tone)*.62;
  float dotv = 1.-smoothstep(rad-.07, rad+.07, length(hc));

  vec3 cloudCol = mix(vec3(1.), vec3(.72,.74,.95), night);
  col = mix(col, col*.8+cloudCol*.2, cloud*.55);          // soft body
  col = mix(col, cloudCol, dotv*(.88-night*.25));           // dot screen
  col += sunC*sunAmt*.42;

  // stars at night
  float st = step(.9965, h(floor(fc/(2.*dpr)))) * night * smoothstep(.3,.9,uv.y);
  col += st*(.6+.4*sin(t*2.+h(floor(fc))*30.));

  // grain + vignette
  col += (h(fc+fract(t*7.)*91.)-.5)*.045;
  col *= 1.-.18*pow(length(uv-.5)*1.25, 2.);
  gl_FragColor = vec4(col,1.);
}`

export function startSky(canvas: HTMLCanvasElement, isNight: () => boolean): () => void {
  const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: false, powerPreference: 'low-power' })
  if (!gl) { canvas.classList.add('sky-fallback'); return () => {} }
  const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s }
  const prog = gl.createProgram()!
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT))
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG))
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.classList.add('sky-fallback'); return () => {} }
  gl.useProgram(prog)
  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'p')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  const u = (k: string) => gl.getUniformLocation(prog, k)
  const uRes = u('res'), uT = u('t'), uM = u('mouse'), uN = u('night'), uD = u('dpr')

  let mouse = [0.5, 0.5], target = [0.5, 0.5], night = isNight() ? 1 : 0
  const onMove = (e: PointerEvent) => { target = [e.clientX / innerWidth, 1 - e.clientY / innerHeight] }
  addEventListener('pointermove', onMove, { passive: true })
  const dpr = Math.min(devicePixelRatio || 1, 1.5)
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    gl.viewport(0, 0, canvas.width, canvas.height)
  }
  const ro = new ResizeObserver(resize); ro.observe(canvas); resize()
  let raf = 0, visible = true
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting }); io.observe(canvas)
  const t0 = performance.now()
  const frame = () => {
    raf = requestAnimationFrame(frame)
    if (!visible || document.hidden) return
    mouse = [mouse[0] + (target[0] - mouse[0]) * 0.04, mouse[1] + (target[1] - mouse[1]) * 0.04]
    night += ((isNight() ? 1 : 0) - night) * 0.06
    gl.uniform2f(uRes, canvas.width, canvas.height)
    gl.uniform1f(uT, (performance.now() - t0) / 1000)
    gl.uniform2f(uM, mouse[0], mouse[1])
    gl.uniform1f(uN, night)
    gl.uniform1f(uD, dpr)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  frame()
  return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); removeEventListener('pointermove', onMove) }
}
