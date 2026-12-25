import type { RunnerTransition } from './catalog'

/** A fast smear along one axis that carries the outgoing picture off and lands on the incoming one. */
const whip = (axis: 'x' | 'y'): string => `
vec3 strip(vec2 uv, float s) {
  vec2 p = uv;
  p.${axis} += s;
  if (p.${axis} < 1.0) return getFromColor(p).rgb;
  p.${axis} -= 1.0;
  return getToColor(p).rgb;
}
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  float spread = 0.12 * pow(4.0 * progress * (1.0 - progress), 1.5);
  float jitter = hash21(uv * vec2(1920.0, 1080.0)) / 24.0;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 24; i++) sum += strip(uv, s + ((float(i) + jitter) / 24.0 - 0.5) * spread);
  return vec4(sum / 24.0, 1.0);
}`

/** Shared by the focus entries: one of the two pictures, defocused over a hexagonal 19-tap aperture of radius r. */
const aperture = `
vec3 pic(bool incoming, vec2 p) { return incoming ? getToColor(p).rgb : getFromColor(p).rgb; }
vec3 defocus(bool incoming, vec2 uv, float r) {
  vec3 sum = pic(incoming, uv);
  float weight = 1.0;
  for (int ring = 1; ring <= 2; ring++) {
    for (int k = 0; k < 6 * ring; k++) {
      float a = PI * 2.0 * float(k) / float(6 * ring);
      vec3 c = pic(incoming, uv + vec2(cos(a) / ratio, sin(a)) * r * float(ring) * 0.5);
      // Bright taps weigh more, so highlights open into discs as a lens does.
      float w = 1.0 + 3.0 * luma(c) * luma(c);
      sum += c * w;
      weight += w;
    }
  }
  return sum / weight;
}`

export const optical = [
  {
    id: 'iris-blades', label: 'Iris blades', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float open = abs(1.0 - 2.0 * progress);
  float r = 1.12 * pow(open, 1.3);
  vec2 p = rot((1.0 - open) * 0.9) * q;
  float seg = 2.0 * PI / 7.0;
  float a = atan(p.y, p.x) + PI;
  float d = length(p) * cos(mod(a, seg) - 0.5 * seg) - r;
  float blade = mod(a + length(p) * 2.2, seg) / seg;
  vec3 metal = vec3(0.075, 0.08, 0.09) * (0.75 + 0.5 * blade) + 0.05 * smoothstep(0.96, 1.0, blade);
  metal *= 1.0 - 0.35 * fill(d - 0.05, 0.05);
  vec3 pic = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  return vec4(mix(metal, pic, fill(d, 0.002)), 1.0);
}` },
  { id: 'whip-pan', label: 'Whip pan', family: 'optical', glsl: whip('x') },
  { id: 'whip-tilt', label: 'Whip tilt', family: 'optical', glsl: whip('y') },
  {
    id: 'rack-focus', label: 'Rack focus', family: 'optical', glsl: `${aperture}
vec4 transition(vec2 uv) {
  float blurOut = smoothstep(0.0, 0.6, progress), blurIn = 1.0 - smoothstep(0.4, 1.0, progress);
  float m = smoothstep(0.35, 0.65, progress);
  // Each defocus reads many taps: outside the blend window (progress is uniform) the hidden picture is not read.
  if (m <= 0.0) return vec4(defocus(false, uv, 0.045 * blurOut), 1.0);
  if (m >= 1.0) return vec4(defocus(true, uv, 0.045 * blurIn), 1.0);
  return vec4(mix(defocus(false, uv, 0.045 * blurOut), defocus(true, uv, 0.045 * blurIn), m), 1.0);
}` },
  {
    id: 'focus-breathe', label: 'Focus breathe', family: 'optical', glsl: `${aperture}
vec4 transition(vec2 uv) {
  float b = bump(progress);
  vec2 p = (uv - 0.5) / (1.0 + 0.03 * b) + 0.5;
  float r = 0.018 * exp(-sq((progress - 0.5) / 0.18));
  return vec4(mix(defocus(false, p, r), defocus(true, p, r), smoothstep(0.2, 0.8, progress)), 1.0);
}` },
  {
    id: 'split-diopter', label: 'Split diopter', family: 'optical', glsl: `${aperture}
vec4 transition(vec2 uv) {
  float side = smoothstep(0.47, 0.53, uv.x);
  float t = clamp((progress - 0.4 * side) / 0.6, 0.0, 1.0);
  float r = 0.04 * bump(t);
  vec3 from = defocus(false, uv, r), to = defocus(true, uv, r);
  vec3 col = mix(from, to, smoothstep(0.4, 0.6, t));
  float seam = exp(-sq((uv.x - 0.5) / 0.004)) * bump(progress) * 0.25;
  return vec4(col + seam, 1.0);
}` },
  {
    id: 'crash-zoom', label: 'Crash zoom', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 c = uv - 0.5;
  float a = smoothstep(0.0, 0.5, progress), b = smoothstep(0.5, 1.0, progress);
  float zoom = progress < 0.5 ? 1.0 + 2.2 * a * a : 1.0 + 0.6 * (1.0 - b) * (1.0 - b);
  float streak = 0.3 * bump(progress);
  float jitter = hash21(uv * vec2(1280.0, 720.0));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    vec2 p = c * (1.0 - streak * (float(i) + jitter) / 12.0) / zoom + 0.5;
    sum += progress < 0.5 ? getFromColor(p).rgb : getToColor(p).rgb;
  }
  float flash = exp(-sq((progress - 0.5) / 0.05));
  return vec4(sum / 12.0 + 0.4 * flash, 1.0);
}` },
  {
    id: 'dolly-warp', label: 'Dolly warp', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  vec2 p = q * (1.0 + 0.9 * b * dot(q, q)) / (1.0 + 0.45 * b);
  vec2 src = unsquare(p);
  vec3 col = mix(getFromColor(src).rgb, getToColor(src).rgb, smoothstep(0.35, 0.65, progress));
  return vec4(col * (1.0 - 0.35 * b * dot(q, q)), 1.0);
}` },
  {
    id: 'chroma-zoom', label: 'Chroma zoom', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 c = uv - 0.5;
  float b = bump(progress), t = smoothstep(0.25, 0.75, progress);
  vec3 col;
  for (int i = 0; i < 3; i++) {
    vec2 p = c / (1.0 + b * 0.07 * float(i + 1)) + 0.5;
    col[i] = mix(getFromColor(p)[i], getToColor(p)[i], t);
  }
  return vec4(col, 1.0);
}` },
  {
    id: 'anamorphic-squeeze', label: 'Anamorphic squeeze', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  vec2 p = vec2((uv.x - 0.5) / (1.0 + 0.7 * b) + 0.5, (uv.y - 0.5) * (1.0 + 0.12 * b) + 0.5);
  vec3 col = mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.42, 0.58, progress));
  float y = uv.y - 0.5;
  float line = exp(-sq(y / 0.004)) + 0.35 * exp(-sq(y / 0.04));
  float flicker = 0.75 + 0.25 * noise(vec2(uv.x * 9.0 - progress * 14.0, 2.0));
  return vec4(col + vec3(0.25, 0.55, 1.0) * line * flicker * b, 1.0);
}` },
  {
    id: 'tilt-shift-sweep', label: 'Tilt-shift sweep', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  float d = uv.y - mix(-0.2, 1.2, progress);
  float r = 0.02 * (1.0 - exp(-sq(d / 0.14))) * bump(progress);
  vec3 from = vec3(0.0), to = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float a = PI * 0.25 * float(i);
    vec2 p = uv + vec2(cos(a) / ratio, sin(a)) * r;
    from += getFromColor(p).rgb;
    to += getToColor(p).rgb;
  }
  vec3 col = mix(from, to, (1.0 - smoothstep(-0.03, 0.03, d))) / 8.0;
  return vec4(col * (1.0 + 0.12 * bump(progress)), 1.0);
}` },
  {
    id: 'fisheye-roll', label: 'Fisheye roll', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float turn = (progress < 0.5 ? progress : progress - 1.0) * PI * 0.5;
  vec2 p = rot(turn * b * 2.0) * q * (1.0 - 0.45 * b + 0.7 * b * dot(q, q));
  vec2 src = unsquare(p);
  vec3 col = mix(getFromColor(src).rgb, getToColor(src).rgb, smoothstep(0.45, 0.55, progress));
  float disc = fill(length(q) - mix(2.0, 0.52, b), 0.03);
  return vec4(col * disc, 1.0);
}` },
  {
    id: 'kaleido-fold', label: 'Kaleido fold', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float seg = PI / 3.0;
  float a = mod(atan(q.y, q.x) + PI, seg);
  a = min(a, seg - a);
  vec2 k = length(q) * vec2(cos(a), sin(a));
  vec2 src = unsquare(rot(b * 0.7) * mix(q, k, b));
  return vec4(mix(getFromColor(src).rgb, getToColor(src).rgb, smoothstep(0.42, 0.58, progress)), 1.0);
}` },
  {
    id: 'prism-ghosts', label: 'Prism ghosts', family: 'optical', glsl: `
vec3 frame(vec2 p, float t) { return mix(getFromColor(p).rgb, getToColor(p).rgb, t); }
vec4 transition(vec2 uv) {
  float b = bump(progress), t = smoothstep(0.3, 0.7, progress);
  vec2 d = vec2(0.05 / ratio, 0.035) * b;
  vec3 split = vec3(frame(uv - d, t).r, frame(uv, t).g, frame(uv + d, t).b);
  vec3 ghosts = frame(uv - 2.0 * d, t) * vec3(1.0, 0.3, 0.8) + frame(uv + 2.0 * d, t) * vec3(0.3, 0.9, 1.0);
  return vec4(split + 0.22 * b * ghosts, 1.0);
}` },
  {
    id: 'glass-ball', label: 'Glass ball', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float g = smoothstep(0.0, 1.0, progress);
  float R = mix(0.01, 0.62 * length(vec2(ratio, 1.0)), g);
  float s = min(length(q) / R, 1.0);
  float z = sqrt(1.0 - s * s);
  vec2 inside = rot(PI * (1.0 - g)) * q * mix(0.35 + 0.65 * s * s, 1.0, g);
  vec3 ball = getToColor(unsquare(inside)).rgb * mix(0.7 + 0.3 * z, 1.0, g) + 0.35 * pow(1.0 - z, 4.0) * (1.0 - g);
  vec3 from = getFromColor(uv).rgb * (1.0 - 0.4 * exp(-12.0 * max(length(q) - R, 0.0)) * (1.0 - g));
  return vec4(mix(from, ball, fill(length(q) - R, 0.002)), 1.0);
}` },
  {
    id: 'luma-fog', label: 'Luma fog', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec3 from = getFromColor(uv).rgb, to = getToColor(uv).rgb;
  float level = mix(-0.3, 1.3, progress);
  float l = luma(from) + 0.25 * (fbm(square(uv) * 3.0 + progress) - 0.5);
  float keep = smoothstep(level - 0.15, level + 0.15, l);
  float haze = bump(progress) * 0.18 * (1.0 - abs(keep - 0.5) * 2.0);
  return vec4(mix(to, from, keep) + haze, 1.0);
}` },
  {
    id: 'parallax-slices', label: 'Parallax slices', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  float n = 10.0;
  float column = min(floor(uv.x * n), n - 1.0);
  float depth = 0.35 + 0.65 * hash21(vec2(column, 7.0));
  float s = smoothstep(0.0, 1.0, clamp((progress - (1.0 - depth) * 0.35) / 0.65, 0.0, 1.0));
  float y = uv.y + s;
  vec3 col = y < 1.0 ? getFromColor(vec2(uv.x, y)).rgb : getToColor(vec2(uv.x, y - 1.0)).rgb;
  float edge = 1.0 - smoothstep(0.0, 0.08, min(fract(uv.x * n), 1.0 - fract(uv.x * n)));
  return vec4(col * (1.0 - bump(s) * (0.35 * (1.0 - depth) + 0.3 * edge)), 1.0);
}` },
  {
    id: 'spin-blur', label: 'Spin blur', family: 'optical', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float spread = 0.22 * bump(progress);
  float jitter = hash21(uv * vec2(1280.0, 720.0));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 24; i++) {
    float t = clamp(progress + ((float(i) + jitter) / 24.0 - 0.5) * spread, 0.0, 1.0);
    float a = smoothstep(0.0, 1.0, t) * PI * 2.0 / 3.0;
    sum += t < 0.5 ? getFromColor(unsquare(rot(a) * q)).rgb : getToColor(unsquare(rot(a - PI * 2.0 / 3.0) * q)).rgb;
  }
  return vec4(sum / 24.0, 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
