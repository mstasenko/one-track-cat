import type { RunnerTransition } from './catalog'

// Glitch effects step in short bursts: `beat` counts 24 steps over the transition, so every size and frame rate draws
// the same sequence.
const beat = `float beat() { return floor(progress * 24.0); }`

export const glitch = [
  {
    id: 'block-mosh', label: 'Block mosh', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  vec2 grid = vec2(24.0 * ratio, 24.0);
  vec2 cell = floor(uv * grid);
  float b = bump(progress);
  vec2 flow = (vec2(noise(cell * 0.15 + 3.0), noise(cell * 0.15 + 8.0)) - 0.5) * 0.25 * b;
  float smear = smoothstep(0.0, 0.5, progress);
  vec2 p = uv - flow * smear;
  bool snapped = hash21(cell + 4.0) < smoothstep(0.5, 0.95, progress);
  vec3 moshed = mix(getFromColor(p).rgb, getToColor(p + flow * 0.5).rgb, step(0.5, hash21(cell) + progress - 0.5) * smear);
  return vec4(snapped ? getToColor(uv).rgb : moshed, 1.0);
}` },
  {
    id: 'column-melt', label: 'Column melt', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float column = floor(uv.x * 160.0);
  float bright = luma(getFromColor(vec2((column + 0.5) / 160.0, 0.5)).rgb);
  float len = smoothstep(0.0, 0.7, progress) * (0.15 + 0.7 * bright) * (0.6 + 0.8 * hash21(vec2(column, 1.0)));
  vec3 melted = getFromColor(vec2(uv.x, max(uv.y - len, 0.0))).rgb;
  return vec4(mix(melted, getToColor(uv).rgb, smoothstep(0.55, 1.0, progress)), 1.0);
}` },
  {
    id: 'rgb-tear', label: 'RGB tear', family: 'glitch', glsl: `${beat}
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float band = floor(uv.y * 18.0);
  float h = hash21(vec2(band, beat()));
  float shift = (h - 0.5) * 0.2 * b * step(0.45, h);
  float jitter = (hash21(vec2(floor(uv.y * 300.0), beat())) - 0.5) * 0.008 * b;
  vec2 p = vec2(uv.x + shift + jitter, uv.y);
  bool late = hash21(vec2(band, beat() + 50.0)) < progress;
  vec3 col;
  for (int c = 0; c < 3; c++) {
    vec2 o = vec2((float(c) - 1.0) * 0.012 * b, 0.0);
    col[c] = late ? getToColor(p + o)[c] : getFromColor(p + o)[c];
  }
  return vec4(col, 1.0);
}` },
  {
    id: 'vhold-roll', label: 'Vertical hold', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float y = fract(uv.y + smoothstep(0.0, 1.0, progress) * 2.0);
  float bar = smoothstep(0.0, 0.05, y) * (1.0 - smoothstep(0.95, 1.0, y));
  vec3 pic = progress < 0.5 ? getFromColor(vec2(uv.x, y)).rgb : getToColor(vec2(uv.x, y)).rgb;
  return vec4(pic * mix(1.0, bar, b) * (1.0 - 0.1 * b), 1.0);
}` },
  {
    id: 'signal-dropout', label: 'Signal dropout', family: 'glitch', glsl: `${beat}
vec4 transition(vec2 uv) {
  float line = floor(uv.y * 90.0);
  float burst = step(0.6, hash21(vec2(floor(line / 6.0), beat())));
  float drop = burst * step(hash21(vec2(line, beat() + 3.0)), bump(progress) * 1.3);
  float lock = step(hash21(vec2(line, 9.0)), smoothstep(0.45, 0.9, progress));
  vec3 noiseColor = vec3(hash21(floor(uv * vec2(320.0 * ratio, 320.0)) + beat() * 7.0));
  vec3 pic = lock > 0.5 ? getToColor(uv).rgb : getFromColor(uv).rgb;
  return vec4(mix(pic, noiseColor, drop), 1.0);
}` },
  {
    id: 'bit-crush', label: 'Bit crush', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float levels = exp2(mix(8.0, 2.0, b));
  vec2 cell = mod(floor(uv * vec2(90.0 * ratio, 90.0)), 4.0);
  float bayer = (mod(cell.x, 2.0) * 2.0 + mod(cell.y, 2.0) * 3.0 - 2.0 * mod(cell.x, 2.0) * mod(cell.y, 2.0)
    + floor(cell.x / 2.0) * 0.5 + floor(cell.y / 2.0) * 0.75) / 4.0;
  vec3 col = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  vec3 crushed = posterize(col + (bayer - 0.5) / (levels - 1.0), levels);
  return vec4(mix(col, crushed, smoothstep(0.0, 0.2, b)), 1.0);
}` },
  {
    id: 'pixel-sort', label: 'Pixel sort', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float column = floor(uv.x * 120.0 * ratio / 1.7778);
  float threshold = 0.45 + 0.3 * hash21(vec2(column, 2.0));
  vec3 base = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  float stretch = 0.35 * b * (0.5 + hash21(vec2(column, 5.0)));
  vec3 best = base;
  for (int i = 1; i <= 12; i++) {
    float y = uv.y - stretch * float(i) / 12.0;
    vec3 c = progress < 0.5 ? getFromColor(vec2(uv.x, y)).rgb : getToColor(vec2(uv.x, y)).rgb;
    if (luma(c) > threshold && luma(c) > luma(best)) best = c;
  }
  return vec4(mix(base, best, step(0.01, b)), 1.0);
}` },
  {
    id: 'codec-bloom', label: 'Codec bloom', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float size = mix(1.0, 40.0, b * b);
  vec2 grid = vec2(1080.0 * ratio, 1080.0) / size;
  vec2 cell = (floor(uv * grid) + 0.5) / grid;
  vec3 pic = mix(getFromColor(cell).rgb, getToColor(cell).rgb, smoothstep(0.4, 0.6, progress));
  vec2 local = fract(uv * grid) - 0.5;
  float ring = (cos(local.x * PI * 6.0) * cos(local.y * PI * 6.0)) * 0.08 * b * step(4.0, size);
  vec3 sharp = mix(getFromColor(uv).rgb, getToColor(uv).rgb, smoothstep(0.4, 0.6, progress));
  return vec4(mix(sharp, pic + ring, smoothstep(0.0, 0.25, b)), 1.0);
}` },
  {
    id: 'buffer-stutter', label: 'Buffer stutter', family: 'glitch', glsl: `${beat}
vec4 transition(vec2 uv) {
  float strip = floor(uv.y * 8.0);
  float frozen = step(0.5, hash21(vec2(strip, floor(beat() / 3.0))));
  float hold = floor(progress * 6.0) / 6.0 * frozen;
  float repeatY = fract(uv.y * 8.0 * (1.0 + 2.0 * frozen * bump(progress))) / 8.0 + strip / 8.0;
  vec2 p = vec2(uv.x, mix(uv.y, repeatY, frozen * step(0.1, bump(progress))));
  float t = frozen > 0.5 ? hold : progress;
  return vec4(t < 0.5 ? getFromColor(p).rgb : getToColor(p).rgb, 1.0);
}` },
  {
    id: 'interlace-comb', label: 'Interlace comb', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  bool odd = mod(floor(uv.y * 90.0), 2.0) > 0.5;
  float shift = (odd ? 1.0 : -1.0) * 0.04 * b;
  vec2 p = vec2(uv.x + shift, uv.y);
  bool switched = odd ? progress > 0.4 : progress > 0.6;
  return vec4(switched ? getToColor(p).rgb : getFromColor(p).rgb, 1.0);
}` },
  {
    id: 'vector-slices', label: 'Vector slices', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 dir = normalize(vec2(1.0, 0.6));
  vec2 n = vec2(-dir.y, dir.x);
  float slice = floor(dot(q, n) * 9.0);
  float speed = (hash21(vec2(slice, 4.0)) - 0.5) * 2.0;
  float s = smoothstep(0.0, 1.0, progress);
  float b = bump(progress);
  vec2 p = q + dir * speed * b * 0.35;
  vec2 src = unsquare(p);
  vec3 col = hash21(vec2(slice, 6.0)) < s ? getToColor(src).rgb : getFromColor(src).rgb;
  float edge = abs(fract(dot(q, n) * 9.0) - 0.5);
  vec3 neon = mix(vec3(1.0, 0.2, 0.8), vec3(0.2, 1.0, 0.9), hash21(vec2(slice, 8.0)));
  return vec4(col + neon * smoothstep(0.47, 0.5, edge) * b, 1.0);
}` },
  {
    id: 'hex-dump', label: 'Hex dump', family: 'glitch', glsl: `
float digit(vec2 p, float value) {
  // 3x5 cells, one bit per cell from a value-seeded hash: procedural glyphs, not a font.
  vec2 cell = floor(p * vec2(3.0, 5.0));
  if (p.x < 0.0 || p.y < 0.0 || p.x >= 1.0 || p.y >= 1.0) return 0.0;
  return step(0.45, hash21(cell + value * 17.0));
}
vec4 transition(vec2 uv) {
  vec2 grid = vec2(16.0 * ratio, 16.0);
  vec2 cell = floor(uv * grid);
  vec2 local = fract(uv * grid);
  float t = hash21(cell);
  float written = step(t * 0.5, progress) * (1.0 - step(0.5 + t * 0.5, progress));
  float glyph = digit((local - vec2(0.15, 0.1)) / vec2(0.7, 0.8), floor(hash21(cell + floor(progress * 20.0)) * 16.0));
  vec3 base = progress < 0.5 + 0.5 * t ? getFromColor(uv).rgb : getToColor(uv).rgb;
  vec3 term = mix(vec3(0.06, 0.04, 0.02), vec3(1.0, 0.72, 0.25), glyph);
  return vec4(mix(base, term, written), 1.0);
}` },
  {
    id: 'tracking-wobble', label: 'Tracking wobble', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float barY = fract(progress * 1.5 + 0.2);
  float bar = exp(-sq((uv.y - barY) / 0.05));
  float wobble = sin(uv.y * 30.0 + progress * 40.0) * 0.006 * b + bar * 0.03 * b;
  vec2 p = vec2(uv.x + wobble, uv.y);
  vec3 col = mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.4, 0.6, progress));
  vec3 bleed = vec3(getFromColor(p + vec2(0.01 * b, 0.0)).r, col.g, col.b);
  vec3 noise_ = vec3(hash21(floor(uv * vec2(400.0 * ratio, 200.0)) + floor(progress * 24.0)));
  return vec4(mix(mix(col, bleed, 0.5 * b * step(progress, 0.5)), noise_, bar * 0.7 * b), 1.0);
}` },
  {
    id: 'rect-swap', label: 'Rectangle swap', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float step_ = floor(progress * 10.0);
  vec3 col = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  for (int i = 0; i < 6; i++) {
    vec2 h = hash22(vec2(float(i), step_));
    vec2 size = 0.08 + 0.25 * hash22(vec2(float(i) + 20.0, step_));
    vec2 offset = (hash22(vec2(float(i) + 40.0, step_)) - 0.5) * 0.5;
    if (all(greaterThan(uv, h - size * 0.5)) && all(lessThan(uv, h + size * 0.5)) && bump(progress) > 0.25) {
      vec2 p = uv + offset;
      col = progress < 0.5 ? getToColor(p).rgb : getFromColor(p).rgb;
    }
  }
  return vec4(col, 1.0);
}` },
  {
    id: 'echo-trail', label: 'Echo trail', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  for (int i = 0; i < 8; i++) {
    float lag = float(i) * 0.06;
    float t = clamp(s - lag * bump(progress), 0.0, 1.0);
    float x = uv.x + t;
    vec3 c = x < 1.0 ? getFromColor(vec2(x, uv.y)).rgb : getToColor(vec2(x - 1.0, uv.y)).rgb;
    float w = exp(-float(i) * 0.5);
    sum += c * w;
    weight += w;
  }
  return vec4(sum / weight, 1.0);
}` },
  {
    id: 'corrupt-band', label: 'Corrupt band', family: 'glitch', glsl: `
vec4 transition(vec2 uv) {
  float center = mix(-0.2, 1.2, progress);
  float d = uv.y - center;
  float inside = step(abs(d), 0.12);
  vec3 col = d < 0.0 ? getToColor(uv).rgb : getFromColor(uv).rgb;
  float stripe = floor(uv.x * 30.0 + hash21(vec2(floor(uv.y * 40.0), 2.0)) * 10.0);
  vec3 stretched = (progress < 0.5 ? getFromColor(vec2(fract(stripe / 30.0), center)).rgb : getToColor(vec2(fract(stripe / 30.0), center)).rgb);
  stretched = mix(stretched, vec3(hash21(vec2(stripe, 3.0)), hash21(vec2(stripe, 5.0)), hash21(vec2(stripe, 7.0))), 0.35);
  return vec4(mix(col, stretched, inside), 1.0);
}` },
  {
    id: 'static-burst', label: 'Static burst', family: 'glitch', glsl: `${beat}
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float tear = (hash21(vec2(floor(uv.y * 60.0), beat())) - 0.5) * 0.15 * b * b;
  vec2 p = vec2(uv.x + tear, uv.y);
  vec3 pic = progress < 0.5 ? getFromColor(p).rgb : getToColor(p).rgb;
  vec3 snow = vec3(hash21(floor(uv * vec2(120.0 * ratio, 120.0)) + beat() * 31.0));
  return vec4(mix(pic, snow, smoothstep(0.4, 1.0, b)), 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
