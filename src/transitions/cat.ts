import type { RunnerTransition } from './catalog'

/** A soft paw print in square units: one pad and four toes around `c`, size `s`. Returns coverage. */
const paw = `
float paw(vec2 q, vec2 c, float s) {
  if (s < 0.001) return 0.0;
  vec2 p = (q - c) / max(s, 0.0001);
  float pad = length(p * vec2(1.0, 1.25) - vec2(0.0, 0.18)) - 0.42;
  float toes = 9.0;
  for (int i = 0; i < 4; i++) {
    float a = mix(-1.05, 1.05, float(i) / 3.0);
    toes = min(toes, length(p - vec2(sin(a), -cos(a)) * vec2(0.62, 0.55) - vec2(0.0, -0.18)) - 0.2);
  }
  return fill(min(pad, toes) * s, 0.004);
}`

export const cat = [
  {
    id: 'paw-swipe', label: 'Paw swipe', family: 'cat', glsl: `${paw}
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float s = smoothstep(0.0, 1.0, progress);
  float x = mix(-0.9, 0.9, s) * ratio;
  vec2 c = vec2(x, 0.05 * sin(s * PI * 2.0));
  float swept = step(q.x, x - 0.15);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, max(swept, smoothstep(0.95, 1.0, progress)));
  vec3 fur = vec3(0.95, 0.85, 0.78) * (0.85 + 0.15 * noise(q * 60.0));
  return vec4(mix(col, fur, paw(q, c, 0.55) * step(0.02, bump(progress))), 1.0);
}` },
  {
    id: 'whisker-wipe', label: 'Whisker wipe', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) - vec2(-0.55 * ratio, 0.0);
  float a = atan(q.y, q.x);
  float fan = mix(-1.9, 1.9, smoothstep(0.0, 1.0, progress));
  float d = (a - fan) * length(q);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, max(fill(d, 0.01), step(1.89, fan)));
  float lines = 0.0;
  for (int i = 0; i < 5; i++) {
    float wa = fan - 0.06 * float(i) + 0.02 * sin(length(q) * 6.0 + float(i));
    lines += exp(-sq((a - wa) * length(q) / 0.0025)) * smoothstep(0.1, 0.4, length(q));
  }
  return vec4(col + lines * 0.8 * bump(progress), 1.0);
}` },
  {
    id: 'tail-flick', label: 'Tail flick', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  float curve = 0.18 * sin(uv.y * PI * 2.0 + s * 3.0) * bump(s);
  float d = uv.x - mix(-0.25, 1.25, s) - curve;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.01, 0.01, d)));
  float tail = fill(abs(d) * ratio - 0.035 * (0.6 + 0.4 * uv.y), 0.006);
  vec3 fur = mix(vec3(0.35, 0.22, 0.12), vec3(0.9, 0.55, 0.25), step(0.5, fract(uv.y * 9.0)));
  return vec4(mix(col, fur, tail * step(0.001, bump(s))), 1.0);
}` },
  {
    id: 'yarn-unravel', label: 'Yarn unravel', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float s = smoothstep(0.0, 1.0, progress);
  vec2 ball = vec2(mix(-0.7, 0.7, s) * ratio, 0.28);
  float thread = abs(q.y - 0.28 - 0.03 * sin(q.x * 14.0)) - s * 0.9 * (1.0 - smoothstep(ball.x - 0.6, ball.x + 0.05, q.x));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, max(fill(thread, 0.01) * step(q.x, ball.x), smoothstep(0.92, 1.0, progress)));
  vec2 b = rot(-s * 18.0) * (q - ball);
  float r = 0.11;
  float yarn = fill(length(b) - r, 0.004);
  float strands = 0.75 + 0.25 * sin(b.x * 90.0 + b.y * 40.0);
  vec3 red = vec3(0.85, 0.15, 0.2) * strands;
  float line = exp(-sq((q.y - 0.28 - 0.03 * sin(q.x * 14.0)) / 0.004)) * step(q.x, ball.x);
  return vec4(mix(col + red * line * 0.6, red, yarn * step(0.001, bump(s))), 1.0);
}` },
  {
    id: 'catnip-haze', label: 'Catnip haze', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  vec2 shimmer = (vec2(noise(q * 6.0 + progress * 3.0), noise(q * 6.0 + 5.0 - progress * 2.0)) - 0.5) * 0.03 * b;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float a = PI * 0.25 * float(i);
    vec2 p = uv + shimmer + vec2(cos(a) / ratio, sin(a)) * 0.012 * b;
    sum += mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.3, 0.7, progress));
  }
  vec3 col = sum / 8.0;
  vec2 cell = floor(q * 5.0 + vec2(0.0, -progress * 2.0));
  vec2 leaf = fract(q * 5.0 + vec2(0.0, -progress * 2.0)) - 0.5 - (hash22(cell) - 0.5) * 0.5;
  leaf = rot(hash21(cell) * 6.0 + progress * 3.0) * leaf;
  float shape = fill(length(leaf * vec2(1.0, 2.4)) - 0.12, 0.01) * step(0.6, hash21(cell + 3.0));
  return vec4(mix(col * mix(vec3(1.0), vec3(0.8, 1.1, 0.75), b), vec3(0.25, 0.7, 0.2), shape * b), 1.0);
}` },
  {
    id: 'purr-ripple', label: 'Purr ripple', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float r = length(q);
  float b = bump(progress);
  float pulse = sin(r * 26.0 - progress * 30.0) * exp(-r * 2.0) * b;
  vec2 p = uv + normalize(q + 0.0001) / vec2(ratio, 1.0) * pulse * 0.012;
  vec3 col = mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.35, 0.65, progress + 0.05 * pulse));
  return vec4(col * (1.0 + 0.08 * pulse), 1.0);
}` },
  {
    id: 'paw-prints', label: 'Paw prints', family: 'cat', glsl: `${paw}
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float cover = 0.0;
  for (int i = 0; i < 8; i++) {
    float t = float(i) / 7.0;
    vec2 c = vec2(mix(-0.42, 0.42, t) * ratio, (mod(float(i), 2.0) < 1.0 ? -0.12 : 0.12));
    float grow = smoothstep(t * 0.6, t * 0.6 + 0.25, progress);
    cover = max(cover, paw(q, c, 0.22 * grow + 1.1 * smoothstep(0.65, 1.0, progress) * grow));
  }
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, max(cover, smoothstep(0.97, 1.0, progress))), 1.0);
}` },
  {
    id: 'scratch-shred', label: 'Scratch shred', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 dir = normalize(vec2(1.0, 0.35));
  vec2 n = vec2(-dir.y, dir.x);
  float across = dot(q, n) * 4.0;
  float strip = floor(across);
  float local = fract(across);
  float t = clamp((progress - 0.12 * (strip + 2.0) * 0.5) / 0.6, 0.0, 1.0);
  float rake = smoothstep(0.0, 0.35, t);
  float curl = smoothstep(0.35, 1.0, t);
  vec2 src = unsquare(q - n * curl * (local - 0.5) * 0.4 - dir * curl * 1.6);
  bool onStrip = all(greaterThanEqual(src, vec2(0.0))) && all(lessThanEqual(src, vec2(1.0))) && curl < 1.0;
  float cut = exp(-sq((local - 0.5) / 0.03)) * rake * (1.0 - curl);
  vec3 col = onStrip ? getFromColor(src).rgb * (1.0 - 0.35 * curl) : getToColor(uv).rgb;
  return vec4(mix(col, vec3(0.98, 0.95, 0.9), cut), 1.0);
}` },
  {
    id: 'dot-chase', label: 'Dot chase', family: 'cat', glsl: `
vec2 path(float t) { return vec2((t - 0.5) * 1.6, 0.3 * sin(t * PI * 3.0)); }
vec4 transition(vec2 uv) {
  vec2 q = square(uv) / vec2(ratio * 0.5, 1.0);
  float cover = 0.0;
  for (int i = 0; i < 24; i++) {
    float t = float(i) / 23.0 * progress;
    cover = max(cover, fill(length(q - path(t)) - 0.25 * (0.3 + progress * 2.4), 0.03));
  }
  float dot_ = fill(length(q - path(progress)) - 0.03, 0.005);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, cover);
  return vec4(mix(col, vec3(1.0, 0.1, 0.1), dot_ * (1.0 - smoothstep(0.9, 1.0, progress))) + vec3(1.0, 0.2, 0.2) * exp(-length(q - path(progress)) * 18.0) * 0.5 * bump(progress), 1.0);
}` },
  {
    id: 'box-flaps', label: 'Box flaps', family: 'cat', glsl: `
// A box seen from above. The outgoing picture is printed on the two long lid flaps, which fold up from the side hinges
// with their taped edges; under them the short kraft flaps fold up from the top and bottom, and the incoming picture
// lies in the box. Flap edges show the corrugation, and each flap shades what lies under it.
vec3 flute(vec3 kraft, float along) { return kraft * (0.6 + 0.25 * abs(sin(along * 120.0))); }
vec4 transition(vec2 uv) {
  float lid = (PI * 0.5 + 0.12) * smoothstep(0.0, 0.85, progress);
  float tuck = (PI * 0.5 + 0.12) * smoothstep(0.15, 0.9, progress);
  float open = 1.0 - smoothstep(0.7, 1.0, progress);
  float wall = min(min(uv.x, 1.0 - uv.x) * ratio, min(uv.y, 1.0 - uv.y));
  vec3 col = getToColor(0.5 + (uv - 0.5) * (1.0 - 0.05 * open)).rgb * (1.0 - 0.5 * open * exp(-wall * 9.0));
  vec3 kraft = vec3(0.66, 0.5, 0.32) * (0.85 + 0.15 * fbm(vec2(uv.x * ratio * 3.0, uv.y * 40.0)));
  float dy = min(uv.y, 1.0 - uv.y), cs = cos(tuck), reachS = 0.4 * cs;
  col *= 1.0 - 0.7 * sin(tuck) * max(cs, 0.0) * exp(-max(dy - reachS, 0.0) * 25.0);
  col = mix(col, flute(kraft, uv.x * ratio), fill(dy - reachS - 0.012 * sin(tuck), 0.0));
  col = mix(col, kraft * (0.55 + 0.45 * cs) * (0.92 + 0.08 * dy / 0.4), fill(dy - reachS, 0.0));
  float dx = min(uv.x, 1.0 - uv.x), cl = cos(lid), reach = 0.5 * cl;
  float u = dx / max(cl, 0.001);
  // The free edge rises towards the viewer, so it is drawn taller than the hinge.
  vec2 src = vec2(uv.x < 0.5 ? u : 1.0 - u, 0.5 + (uv.y - 0.5) / (1.0 + 0.6 * sin(lid) * u));
  vec3 flap = getFromColor(src).rgb * (0.6 + 0.4 * cl);
  float tape = fill(0.5 - 0.04 - u, 0.002) * smoothstep(0.0, 0.08, progress);
  flap = mix(flap, vec3(0.86, 0.72, 0.48) * (0.6 + 0.4 * cl), 0.45 * tape) + 0.1 * tape * exp(-(src.y - 0.35) * (src.y - 0.35) * 100.0);
  col *= 1.0 - 0.8 * sin(lid) * max(cl, 0.0) * exp(-max(dx - reach, 0.0) * 18.0);
  col = mix(col, flute(kraft, uv.y), fill(dx - reach - 0.014 * sin(lid), 0.0));
  return vec4(mix(col, flap, fill(dx - reach, 0.0)), 1.0);
}` },
  {
    id: 'table-push', label: 'Table push', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float nudge = smoothstep(0.0, 0.35, progress) * 0.35 * ratio;
  float fall = smoothstep(0.35, 1.0, progress);
  vec2 local = q - vec2(nudge, 0.0);
  local = rot(fall * 1.3) * (local - vec2(0.5 * ratio, 0.5)) + vec2(0.5 * ratio, 0.5);
  local.y -= fall * fall * 1.4;
  vec2 src = unsquare(local);
  bool frame_ = all(greaterThanEqual(src, vec2(0.0))) && all(lessThanEqual(src, vec2(1.0)));
  vec3 col = frame_ ? getFromColor(src).rgb : getToColor(uv).rgb * (0.5 + 0.5 * smoothstep(0.2, 1.0, progress));
  return vec4(col, 1.0);
}` },
  {
    id: 'night-eyes', label: 'Night eyes', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float dark = smoothstep(0.0, 0.3, progress);
  float open = smoothstep(0.25, 0.45, progress);
  float widen = smoothstep(0.5, 1.0, progress);
  float eyes = 0.0, pupil = 0.0;
  for (int i = 0; i < 2; i++) {
    vec2 c = vec2((float(i) - 0.5) * 0.36, -0.04);
    vec2 p = (q - c) / mix(1.0, 6.0, widen * widen);
    float lid = length(p * vec2(1.0, 1.0 / max(open * 0.55, 0.01))) - 0.11;
    eyes = max(eyes, fill(lid, 0.004));
    pupil = max(pupil, fill(length(p * vec2(mix(3.5, 1.0, widen), 1.0 / max(open * 0.55, 0.01))) - 0.09 * mix(0.4, 1.2, widen), 0.004));
  }
  vec3 night = getFromColor(uv).rgb * (1.0 - 0.9 * dark);
  vec3 iris = mix(vec3(0.75, 0.95, 0.2), vec3(1.0, 0.8, 0.1), q.y * 2.0 + 0.5);
  vec3 col = mix(night, iris, eyes);
  return vec4(mix(col, getToColor(uv).rgb, pupil * eyes + smoothstep(0.92, 1.0, progress)), 1.0);
}` },
  {
    id: 'fur-brush', label: 'Fur brush', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float strand = noise(vec2(q.x * 3.0, q.y * 90.0)) * 0.12 + noise(vec2(q.x * 8.0, q.y * 240.0)) * 0.05;
  float d = uv.x - mix(-0.25, 1.25, progress) + strand;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.015, 0.015, d)));
  float tips = exp(-sq(d / 0.03)) * (0.5 + 0.5 * noise(vec2(q.y * 300.0, 1.0)));
  return vec4(col + vec3(0.85, 0.7, 0.5) * tips * 0.45 * bump(progress), 1.0);
}` },
  {
    id: 'flap-swing', label: 'Flap swing', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  float a = smoothstep(0.0, 1.0, progress) * PI * 0.5 + 0.25 * sin(progress * PI * 5.0) * (1.0 - progress) * step(0.5, progress);
  float c = cos(a);
  float k = 0.45;
  // The flap turns away from the viewer on its top hinge: farther rows are drawn nearer the hinge and narrower.
  float depth = c - uv.y * sin(a) * k;
  float yd = uv.y / max(depth, 0.0001);
  float xd = 0.5 + (uv.x - 0.5) * (1.0 + yd * sin(a) * k);
  bool flap = depth > 0.0 && yd <= 1.0 && xd >= 0.0 && xd <= 1.0;
  vec3 col = flap ? getFromColor(vec2(xd, yd)).rgb * (0.55 + 0.45 * c) : getToColor(uv).rgb;
  return vec4(col, 1.0);
}` },
  {
    id: 'zoomies', label: 'Zoomies', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float x = mix(-0.3, 1.3, progress);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    float o = (float(i) / 11.0 - 0.5) * 0.18 * b;
    vec2 p = vec2(uv.x + o, uv.y);
    sum += p.x < x ? getToColor(p).rgb : getFromColor(p).rgb;
  }
  vec3 col = sum / 12.0;
  float lines = step(0.85, hash21(vec2(floor(uv.y * 60.0), 3.0))) * exp(-abs(uv.x - x + 0.15) * 6.0) * b;
  return vec4(col + 0.5 * lines, 1.0);
}` },
  {
    id: 'knead', label: 'Knead', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float cover = 0.0;
  vec2 dent = vec2(0.0);
  for (int i = 0; i < 6; i++) {
    vec2 c = (hash22(vec2(float(i), 7.0)) - 0.5) * vec2(ratio, 1.0) * 0.8;
    float t = smoothstep(float(i) / 6.0 * 0.6, float(i) / 6.0 * 0.6 + 0.4, progress);
    float r = t * 0.9;
    float d = length(q - c);
    dent += (q - c) * exp(-sq((d - r) / 0.08)) * 0.05 * (1.0 - t);
    cover = max(cover, fill(d - r, 0.05));
  }
  vec2 p = uv - dent / vec2(ratio, 1.0);
  return vec4(mix(getFromColor(p).rgb, getToColor(p).rgb, cover) * (1.0 - 2.0 * length(dent)), 1.0);
}` },
  {
    id: 'milk-pour', label: 'Milk pour', family: 'cat', glsl: `
// A milk front runs down the frame with a thick lit lip and drops ahead of it; behind the front the incoming picture
// shows through a film that thins away, so no frame is ever a flat white fill.
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float run = clamp((progress - 0.04) / 0.7, 0.0, 1.0);
  float front = mix(-0.12, 1.25, run) + 0.035 * sin(q.x * 9.0 + progress * 5.0) + 0.07 * (noise(vec2(q.x * 5.0, 3.0)) - 0.5);
  float behind = front - uv.y;
  float wet = fill(-behind, 0.004);
  float thin = 1.0 - smoothstep(0.55, 1.0, progress);
  vec3 milk = vec3(0.97, 0.955, 0.92) * (0.9 + 0.1 * fbm(q * 6.0 + vec2(0.0, progress * 2.0)));
  vec3 to = getToColor(uv - vec2(0.0, 0.012 * wet * exp(-max(behind, 0.0) * 8.0))).rgb;
  vec3 from = getFromColor(uv).rgb * (1.0 - 0.35 * exp(-max(-behind, 0.0) * 30.0) * (1.0 - wet));
  vec3 col = mix(from, mix(to, milk, (0.3 + 0.6 * exp(-max(behind, 0.0) * 5.0)) * thin), wet);
  // The lip: opaque milk just behind the front, a highlight on its crest and a soft shade under it.
  float crest = (behind - 0.02) / 0.014, gleam = (behind - 0.028) / 0.004;
  float lip = exp(-crest * crest) * thin;
  col = mix(col, milk * (0.82 + 0.18 * smoothstep(0.0, 0.03, behind)), lip * 0.9) + vec3(0.25) * exp(-gleam * gleam) * thin;
  float cell = floor(q.x / 0.09);
  vec2 h = hash22(vec2(cell, 7.0));
  vec2 c = vec2((cell + 0.3 + 0.4 * h.x) * 0.09, front - 0.5 + 0.03 + 0.2 * h.y * run);
  float r = 0.011 + 0.008 * h.x;
  float drop = fill(length((q - c) * vec2(1.0, 0.7)) - r, 0.002) * step(0.45, h.y) * thin;
  vec3 bead = milk * (0.8 + 0.25 * (1.0 - smoothstep(-r, r, (q.y - c.y) + (q.x - c.x))));
  return vec4(mix(col, bead, drop), 1.0);
}` },
  {
    id: 'sunbeam', label: 'Sunbeam', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float d = (q.x + 0.6 * q.y) / ratio - mix(-0.9, 0.9, progress);
  float beam = exp(-sq(d / 0.18));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.1, 0.1, d)));
  vec2 cell = floor(q * 30.0 + vec2(progress * 2.0, -progress * 3.0));
  float mote = step(0.97, hash21(cell)) * fill(length(fract(q * 30.0 + vec2(progress * 2.0, -progress * 3.0)) - 0.5) - 0.12, 0.05);
  return vec4(col * (1.0 + 0.5 * beam * bump(progress)) + vec3(1.0, 0.85, 0.55) * (beam * 0.25 + mote * beam) * bump(progress), 1.0);
}` },
  {
    id: 'tabby-stripes', label: 'Tabby stripes', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float spine = abs(q.y + 0.08 * sin(q.x * 3.0));
  float stripe = abs(sin(q.x * 14.0 + 1.5 * noise(q * 3.0) + spine * 4.0));
  float front = progress * 0.9 * (0.7 + 0.6 * stripe);
  float reveal = (1.0 - smoothstep(-0.02, 0.02, spine - front));
  float edge = exp(-sq((spine - front) / 0.02)) * bump(progress);
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, max(reveal, smoothstep(0.96, 1.0, progress))) * (1.0 - 0.6 * edge), 1.0);
}` },
  {
    id: 'calico', label: 'Calico', family: 'cat', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float patches = fbm(q * 2.2 + 5.0);
  float tone = noise(q * 2.0 + 11.0);
  float d = patches - mix(0.05, 0.95, progress);
  float rim = exp(-sq(d / 0.03)) * bump(progress);
  vec3 coat = tone < 0.4 ? vec3(0.15, 0.1, 0.08) : tone < 0.65 ? vec3(0.95, 0.6, 0.25) : vec3(0.96, 0.94, 0.9);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.02, 0.02, d)));
  return vec4(mix(col, coat, rim * 0.9), 1.0);
}` },
  {
    id: 'ear-iris', label: 'Ear iris', family: 'cat', glsl: `
float head(vec2 p) {
  float face = length(p * vec2(1.0, 1.12)) - 0.5;
  vec2 e = vec2(abs(p.x), p.y);
  // Ears: triangles pointing up and out.
  vec2 a = vec2(0.18, -0.32), b = vec2(0.5, -0.78), c = vec2(0.48, -0.18);
  float ear = max(max(dot(e - a, normalize(vec2(b.y - a.y, a.x - b.x))), dot(e - b, normalize(vec2(c.y - b.y, b.x - c.x)))), dot(e - c, normalize(vec2(a.y - c.y, c.x - a.x))));
  return min(face, ear);
}
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float s = mix(0.001, 3.2, pow(progress, 1.6));
  float d = head(q / s - vec2(0.0, -0.05)) * s;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(d, 0.002));
  float glow = exp(-abs(d) * 40.0) * step(d, 0.0) * bump(progress);
  return vec4(col + vec3(1.0, 0.8, 0.5) * glow * 0.5, 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
