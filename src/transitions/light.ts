import type { RunnerTransition } from './catalog'

export const light = [
  {
    id: 'light-leak', label: 'Light leak', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float x = q.x / ratio + 0.5;
  float sweep = mix(-0.35, 1.1, progress);
  float body = exp(-sq((x - sweep) / (0.22 + 0.35 * b)));
  float flare = exp(-2.4 * length(q - vec2((sweep - 0.5) * ratio, -0.25)));
  float n = fbm(q * 2.6 + vec2(progress * 1.7, 0.4));
  float glow = b * (body * (0.7 + 0.6 * n) + 0.8 * flare);
  vec3 leak = mix(vec3(1.0, 0.38, 0.1), vec3(1.0, 0.82, 0.5), clamp(n * 1.4 - 0.2, 0.0, 1.0)) * glow * 1.3;
  vec3 base = mix(getFromColor(uv).rgb, getToColor(uv).rgb, smoothstep(0.3, 0.7, progress));
  return vec4(base + leak - base * clamp(leak, 0.0, 1.0), 1.0);
}` },
  {
    id: 'flare-pass', label: 'Flare pass', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 c = vec2(mix(-0.75, 0.75, progress) * ratio, -0.12 + 0.12 * progress);
  float b = bump(progress);
  float streak = exp(-abs(q.y - c.y) * 70.0) * exp(-abs(q.x - c.x) * 1.1);
  float core = exp(-length(q - c) * 7.0);
  float ghosts = 0.0;
  for (int k = 1; k <= 3; k++) {
    vec2 g = -c * (0.35 * float(k));
    float r = 0.04 + 0.03 * float(k);
    ghosts += fill(length(q - g) - r, 0.02) * (0.18 - 0.04 * float(k)) + exp(-sq((length(q - g) - r) / 0.006)) * 0.12;
  }
  vec3 pic = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  float peak = exp(-sq((progress - 0.5) / 0.07));
  vec3 light = vec3(0.45, 0.7, 1.0) * streak * 1.4 + vec3(1.0, 0.92, 0.8) * core * 1.2 + vec3(0.6, 0.85, 1.0) * ghosts;
  return vec4(mix(pic + light * b, vec3(1.0, 0.97, 0.92), 0.85 * peak), 1.0);
}` },
  {
    id: 'bloom-over', label: 'Bloom over', family: 'light', glsl: `
vec3 frame(vec2 p) { return mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.42, 0.58, progress)); }
vec4 transition(vec2 uv) {
  float b = bump(progress);
  vec3 glow = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    float a = PI * 2.0 * float(i) / 12.0;
    vec3 c = frame(uv + vec2(cos(a) / ratio, sin(a)) * 0.035 * b);
    glow += max(c - 0.55, 0.0);
  }
  vec3 col = frame(uv) * (1.0 + 1.6 * b) + glow / 12.0 * 6.0 * b;
  return vec4(mix(col, vec3(1.0), 0.75 * pow(b, 6.0)), 1.0);
}` },
  {
    id: 'flashbulb', label: 'Flashbulb', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec3 from = getFromColor(uv).rgb, to = getToColor(uv).rgb;
  float flash = exp(-sq((progress - 0.42) / 0.05));
  float after = progress > 0.42 ? exp(-(progress - 0.42) * 9.0) : 0.0;
  vec3 base = progress < 0.42 ? from : mix(to, vec3(1.0) - from, 0.55 * after);
  return vec4(mix(base, vec3(1.0, 0.98, 0.94), flash), 1.0);
}` },
  {
    id: 'neon-draw', label: 'Neon draw', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  float d = (uv.x - mix(-0.12, 1.12, progress)) * ratio + 0.05 * sin(uv.y * 11.0 + progress * 7.0);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.004, 0.004, d)));
  vec3 neon = mix(vec3(1.0, 0.2, 0.75), vec3(0.2, 0.9, 1.0), uv.y);
  float on = smoothstep(0.0, 0.08, progress) * (1.0 - smoothstep(0.92, 1.0, progress));
  float tube = exp(-sq(d / 0.006)) * 1.4 + exp(-abs(d) * 28.0) * 0.6;
  return vec4(col + neon * tube * on, 1.0);
}` },
  {
    id: 'follow-spot', label: 'Follow spot', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float open = abs(1.0 - 2.0 * progress);
  vec2 c = vec2(0.18 * ratio * 0.5, -0.06) * (1.0 - open);
  float r = mix(0.05, 1.25 * length(vec2(ratio, 1.0)) * 0.5, pow(open, 1.2));
  float spot = (1.0 - smoothstep(r - 0.04, r + 0.08, length(q - c)));
  vec3 pic = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  vec3 warm = vec3(1.0, 0.95, 0.85);
  return vec4(pic * warm * mix(0.06, 1.0, spot) + 0.12 * exp(-sq((length(q - c) - r) / 0.03)) * (1.0 - open), 1.0);
}` },
  {
    id: 'glass-glint', label: 'Glass glint', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  float d = (uv.x * ratio + uv.y) / (ratio + 1.0) - mix(-0.25, 1.25, progress);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.02, 0.02, d)));
  float band = exp(-sq(d / 0.06)) * 0.3 + exp(-sq(d / 0.01)) * 0.7 + exp(-sq((d + 0.045) / 0.006)) * 0.3;
  return vec4(col + band * bump(progress), 1.0);
}` },
  {
    id: 'dip-to-tint', label: 'Dip to tint', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec3 pic = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  float t = pow(bump(progress), 0.8);
  vec3 tint = vec3(1.0, 0.5, 0.3);
  vec3 lifted = pic + tint * t * 1.2;
  // Filmic shoulder: highlights roll off into the tint rather than clip.
  vec3 film = lifted / (lifted + 0.35) * 1.35;
  return vec4(mix(pic, mix(film, tint, t * t), t), 1.0);
}` },
  {
    id: 'glow-outline', label: 'Glow outline', family: 'light', glsl: `
float tone(vec2 p) { return luma(getToColor(p).rgb); }
vec4 transition(vec2 uv) {
  vec2 dx = vec2(0.0015 / ratio, 0.0), dy = vec2(0.0, 0.0015);
  float edge = clamp(length(vec2(tone(uv + dx) - tone(uv - dx), tone(uv + dy) - tone(uv - dy))) * 6.0, 0.0, 1.0);
  float lines = smoothstep(0.2, 0.5, progress) * (1.0 - smoothstep(0.75, 1.0, progress));
  vec3 col = getFromColor(uv).rgb * (1.0 - smoothstep(0.0, 0.45, progress)) + getToColor(uv).rgb * smoothstep(0.55, 1.0, progress);
  return vec4(col + mix(vec3(0.3, 0.8, 1.0), vec3(1.0, 0.4, 0.9), uv.x) * edge * lines * 1.3, 1.0);
}` },
  {
    id: 'bokeh-drift', label: 'Bokeh drift', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) * 3.5 + vec2(0.0, progress * 0.6);
  vec2 cell = floor(q);
  float cover = 0.0, rim = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 id = cell + vec2(i, j);
      vec2 h = hash22(id);
      float start = 0.6 * hash21(id + 31.0);
      float r = 0.85 * smoothstep(start, start + 0.4, progress);
      float d = length(q - id - 0.2 - 0.6 * h) - r;
      cover = max(cover, fill(d, 0.04));
      rim = max(rim, exp(-sq(d / 0.03)) * step(0.01, r));
    }
  }
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, cover);
  return vec4(col + 0.25 * rim * (1.0 - progress), 1.0);
}` },
  {
    id: 'lightning-split', label: 'Lightning split', family: 'light', glsl: `
float boltX(float y) { return 0.5 + 0.09 * (fbm(vec2(y * 5.0, 3.7)) - 0.5) * 2.0 + 0.02 * (noise(vec2(y * 40.0, 1.3)) - 0.5); }
vec4 transition(vec2 uv) {
  float strike = clamp(progress / 0.3, 0.0, 1.0);
  float part = smoothstep(0.35, 1.0, progress);
  float shift = part * 0.55;
  float x = boltX(uv.y);
  bool left = uv.x < x - shift, right = uv.x > x + shift;
  vec3 col = left ? getFromColor(uv + vec2(shift, 0.0)).rgb : right ? getFromColor(uv - vec2(shift, 0.0)).rgb : getToColor(uv).rgb;
  float d = (uv.x - x) * ratio;
  float bolt = (exp(-sq(d / 0.004)) * 1.5 + exp(-abs(d) * 25.0) * 0.5) * step(uv.y, strike) * (1.0 - part);
  float flash = exp(-sq((progress - 0.3) / 0.05));
  return vec4(col + vec3(0.75, 0.85, 1.0) * (bolt + 0.6 * flash), 1.0);
}` },
  {
    id: 'halation', label: 'Halation', family: 'light', glsl: `
vec3 frame(vec2 p) { return mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.3, 0.7, progress)); }
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float glow = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = PI * 0.25 * float(i) + 0.4;
    glow += max(luma(frame(uv + vec2(cos(a) / ratio, sin(a)) * 0.025)) - 0.6, 0.0);
  }
  return vec4(frame(uv) + vec3(1.0, 0.32, 0.12) * glow / 8.0 * 5.0 * b, 1.0);
}` },
  {
    id: 'caustics', label: 'Caustics', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) * 5.0;
  float b = bump(progress);
  float n1 = noise(q + vec2(progress * 2.5, 0.0)), n2 = noise(q * 1.7 + vec2(0.0, progress * 2.0) + 9.0);
  float net = pow(clamp(1.0 - abs(n1 - n2) * 3.0, 0.0, 1.0), 5.0);
  vec2 warp = (vec2(n1, n2) - 0.5) * 0.04 * b;
  vec3 col = mix(getFromColor(uv + warp).rgb, getToColor(uv + warp).rgb, smoothstep(0.3, 0.7, progress));
  return vec4(col * (1.0 - 0.12 * b) + vec3(0.55, 0.9, 1.0) * net * 0.55 * b, 1.0);
}` },
  {
    id: 'lantern', label: 'Lantern', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 c = vec2(mix(-0.35, 0.2, progress) * ratio, 0.12 * sin(progress * PI * 1.5));
  float r = mix(0.04, 1.4 * length(vec2(ratio, 1.0)) * 0.5, smoothstep(0.25, 1.0, progress));
  float dark = smoothstep(0.0, 0.3, progress);
  float inside = fill(length(q - c) - r, 0.15);
  vec3 lit = getToColor(uv).rgb * mix(vec3(1.0, 0.85, 0.6), vec3(1.0), smoothstep(0.6, 1.0, progress));
  return vec4(mix(getFromColor(uv).rgb * (1.0 - 0.85 * dark), lit, inside), 1.0);
}` },
  {
    id: 'aurora', label: 'Aurora', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  float d = uv.y - mix(-0.3, 1.3, progress) + 0.18 * fbm(vec2(uv.x * 3.0, progress * 2.0));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.03, 0.03, d)));
  float folds = 0.5 + 0.5 * noise(vec2(uv.x * 18.0, uv.y * 1.5 - progress * 3.0));
  float glow = exp(-sq(d / 0.14)) * folds;
  vec3 hue = mix(vec3(0.25, 1.0, 0.55), vec3(0.65, 0.3, 1.0), clamp(0.5 - d * 4.0, 0.0, 1.0));
  return vec4(col + hue * glow * 0.9 * bump(progress), 1.0);
}` },
  {
    id: 'spectral-edge', label: 'Spectral edge', family: 'light', glsl: `
vec4 transition(vec2 uv) {
  vec3 from = getFromColor(uv).rgb, to = getToColor(uv).rgb;
  float d = uv.x - mix(-0.15, 1.15, progress);
  vec3 m = (1.0 - smoothstep(vec3(-0.05), vec3(0.05), vec3(d - 0.035, d, d + 0.035)));
  vec3 fringe = 0.5 + 0.5 * cos(PI * 2.0 * (d * 6.0 + vec3(0.0, 0.33, 0.67)));
  return vec4(mix(from, to, m) + fringe * exp(-sq(d / 0.05)) * 0.3, 1.0);
}` },
  {
    id: 'god-rays', label: 'God rays', family: 'light', glsl: `
// Up to 25 reads per pixel: outside the blend window (progress is uniform) only the picture on screen is read.
vec3 frame(vec2 p) {
  float m = smoothstep(0.4, 0.6, progress);
  if (m <= 0.0) return getFromColor(p).rgb;
  if (m >= 1.0) return getToColor(p).rgb;
  return mix(getFromColor(p).rgb, getToColor(p).rgb, m);
}
vec4 transition(vec2 uv) {
  float b = bump(progress);
  vec2 c = vec2(0.5, 0.28);
  float jitter = hash21(uv * vec2(1280.0, 720.0));
  vec3 rays = vec3(0.0);
  for (int i = 0; i < 24; i++) {
    float k = (float(i) + jitter) / 24.0;
    rays += max(frame(mix(uv, c, k * 0.6 * b)) - 0.5, 0.0) * (1.0 - k);
  }
  return vec4(frame(uv) + rays / 24.0 * 5.0 * b * vec3(1.0, 0.92, 0.75), 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
