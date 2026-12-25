import type { RunnerTransition } from './catalog'

export const liquid = [
  {
    id: 'ink-bleed', label: 'Ink bleed', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float field = length(q) * 0.8 + 0.42 * fbm(q * 2.4 + 3.1) + 0.06 * noise(q * 18.0);
  float d = field - mix(-0.05, 1.32, progress);
  float ink = (1.0 - smoothstep(0.0, 0.16, d)) * smoothstep(-0.2, -0.02, d);
  vec3 from = getFromColor(uv).rgb * (1.0 - 0.75 * ink) + vec3(0.02, 0.03, 0.08) * ink;
  return vec4(mix(from, getToColor(uv).rgb, (1.0 - smoothstep(-0.06, 0.0, d))), 1.0);
}` },
  {
    id: 'watercolor', label: 'Watercolour wash', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float grain = noise(q * 60.0) * 0.5 + noise(q * 140.0) * 0.5;
  float d = uv.x + 0.25 * fbm(q * 3.0 + 1.7) - mix(-0.3, 1.3, progress);
  float wet = (1.0 - smoothstep(0.0, 0.12, d)) * smoothstep(-0.25, 0.0, d);
  float m = (1.0 - smoothstep(-0.05, 0.05, d + (grain - 0.5) * 0.06));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, m);
  float pigment = exp(-sq(d / 0.012)) * 0.35;
  return vec4(col * (1.0 - pigment) * (1.0 - 0.12 * wet * grain) + 0.06 * wet, 1.0);
}` },
  {
    id: 'droplets', label: 'Droplets', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 spots[3] = vec2[3](vec2(-0.35 * ratio, -0.18), vec2(0.3 * ratio, 0.12), vec2(-0.05 * ratio, 0.3));
  float cover = 0.0;
  vec2 bend = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    float t = clamp((progress - 0.2 * float(i)) / 0.6, 0.0, 1.0);
    vec2 d = q - spots[i];
    float r = pow(t, 1.6) * 1.2 * length(vec2(ratio, 1.0));
    float ring = exp(-sq((length(d) - r) / 0.05)) * (1.0 - t);
    bend += normalize(d + 0.0001) * ring * 0.03;
    cover = max(cover, fill(length(d) - r, 0.03));
  }
  vec2 p = uv + bend;
  vec3 col = mix(getFromColor(p).rgb, getToColor(p).rgb, cover);
  return vec4(col + length(bend) * 4.0, 1.0);
}` },
  {
    id: 'tide', label: 'Tide', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  float level = mix(1.15, -0.15, progress) + 0.025 * sin(uv.x * ratio * 9.0 + progress * 8.0) + 0.02 * noise(vec2(uv.x * 14.0, progress * 4.0));
  float d = uv.y - level;
  float under = smoothstep(-0.004, 0.004, d);
  vec2 refract_ = vec2(0.0, 0.012 * sin(uv.y * 40.0 + progress * 10.0)) * under * (1.0 - progress);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv + refract_).rgb * mix(vec3(0.85, 0.95, 1.0), vec3(1.0), progress), under);
  float foam = exp(-sq(d / 0.008)) * (0.6 + 0.4 * noise(vec2(uv.x * 60.0, 3.0)));
  return vec4(col + 0.7 * foam * bump(progress), 1.0);
}` },
  {
    id: 'melt', label: 'Melt', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  float n = 40.0;
  float column = floor(uv.x * n * ratio / 1.7778);
  float drip = smoothstep(0.0, 1.0, progress) * (1.0 + 0.6 * hash21(vec2(column, 3.0)) + 0.4 * noise(vec2(uv.x * 30.0, 1.0)));
  float y = uv.y - drip * 1.3 + 0.3 * progress;
  vec3 col = y >= 0.0 && y <= 1.0 ? getFromColor(vec2(uv.x, y)).rgb : getToColor(uv).rgb;
  float gloss = exp(-sq((y - 1.0) / 0.01)) * 0.35 * bump(progress);
  return vec4(col + gloss, 1.0);
}` },
  {
    id: 'smoke-front', label: 'Smoke front', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float billow = fbm(q * 2.2 + vec2(-progress * 1.5, 0.0)) + 0.5 * fbm(q * 5.0 + vec2(-progress * 2.5, 7.0));
  float d = uv.x - mix(-0.6, 1.6, progress) + 0.45 * (billow - 0.75);
  float smoke = smoothstep(-0.35, 0.0, d) * (1.0 - smoothstep(0.0, 0.35, d));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.1, 0.1, d)));
  vec3 grey = vec3(0.78, 0.78, 0.8) * (0.7 + 0.3 * billow);
  return vec4(mix(col, grey, smoke * 0.92), 1.0);
}` },
  {
    id: 'fog-glass', label: 'Fogged glass', family: 'liquid', glsl: `
// Breath fog condenses over the outgoing picture. Then five paw-wide wipe strokes, curved and alternating in direction,
// clear the glass to the sharp incoming picture, and water runs down from their lower edges. The strokes have round
// heads and soft, streaky edges; the curve spans the same share of a wave in portrait as in landscape. The fog that is
// left turns to the incoming picture last and fades.
vec3 blurred(vec2 uv, float r, bool incoming) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float a = PI * 0.25 * float(i) + 0.3;
    vec2 p = uv + vec2(cos(a) / ratio, sin(a)) * r;
    sum += incoming ? getToColor(p).rgb : getFromColor(p).rgb;
  }
  return sum / 8.0;
}
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float fog = smoothstep(0.0, 0.45, progress + 0.15 * (fbm(q * 4.0) - 0.5));
  float late = smoothstep(0.82, 0.97, progress);
  vec3 misted = blurred(uv, 0.02 * fog, false);
  if (late > 0.0) misted = mix(misted, blurred(uv, 0.02, true), late);
  misted = mix(misted, vec3(0.85, 0.88, 0.9), 0.35 * fog) * (0.97 + 0.06 * noise(q * 40.0));
  float wiped = late;
  for (int k = 0; k < 5; k++) {
    float fk = float(k), dir = k == 1 || k == 3 ? -1.0 : 1.0, start = 0.36 + 0.085 * fk;
    float head = dir * mix(-0.5 * ratio - 0.25, 0.5 * ratio + 0.25, clamp((progress - start) / 0.12, 0.0, 1.0));
    float centre = -0.4 + 0.2 * fk + 0.09 * sin(q.x * 3.0 / min(ratio, 1.0) + fk * 1.7) + 0.04 * q.x * dir;
    // Distance to a stroke with a round head: beyond the head it is the distance to the head's end point.
    float ahead = max((q.x - head) * dir, 0.0), streak = noise(vec2(q.x * 4.0, (q.y - centre) * 70.0));
    float across = length(vec2(ahead, q.y - centre)) - 0.085 - 0.012 * noise(vec2(q.x * 6.0, fk));
    float stroke = fill(across + 0.03 * (streak - 0.5), 0.03) * (0.85 + 0.15 * streak);
    float column = floor(q.x / 0.07);
    vec2 h = hash22(vec2(column, fk + 3.0));
    float x = (column + 0.5) * 0.07 + (h.x - 0.5) * 0.03, lip = centre + 0.085;
    float passed = start + 0.12 * clamp((x * dir + 0.5 * ratio + 0.25) / (ratio + 0.5), 0.0, 1.0);
    float run = clamp((progress - passed) / 0.3, 0.0, 1.0) * (0.1 + 0.25 * h.y) * step(0.5, h.y);
    float drip = fill(abs(q.x - x) - 0.005, 0.002) * fill(lip - q.y, 0.0) * fill(q.y - lip - run, 0.002);
    drip = max(drip, fill(length(q - vec2(x, lip + run)) - 0.009, 0.002)) * step(0.001, run);
    wiped = max(wiped, max(stroke, 0.9 * drip));
  }
  return vec4(mix(misted, getToColor(uv).rgb, wiped), 1.0);
}` },
  {
    id: 'heat-haze', label: 'Heat haze', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  vec2 q = square(uv);
  vec2 shimmer = vec2(noise(q * 9.0 + vec2(0.0, progress * 6.0)) - 0.5, noise(q * 7.0 + vec2(3.0, progress * 5.0)) - 0.5) * 0.03 * b;
  vec2 p = uv + shimmer * (1.2 - uv.y);
  return vec4(mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.3, 0.7, progress)) * (1.0 + 0.06 * b), 1.0);
}` },
  {
    id: 'oil-slick', label: 'Oil slick', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float film = fbm(q * 2.5 + vec2(progress * 1.2, -progress)) * 3.0 + length(q) * 2.0 - progress * 2.0;
  vec3 sheen = 0.5 + 0.5 * cos(PI * 2.0 * (film + vec3(0.0, 0.33, 0.67)));
  vec2 swirl = (vec2(noise(q * 3.0 + 4.0), noise(q * 3.0 + 9.0)) - 0.5) * 0.05 * b;
  vec3 col = mix(getFromColor(uv + swirl).rgb, getToColor(uv + swirl).rgb, smoothstep(0.35, 0.65, progress));
  return vec4(mix(col, col * 0.6 + sheen * 0.6, 0.6 * b), 1.0);
}` },
  {
    id: 'bubbles', label: 'Bubbles', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) * 4.0;
  float cover = 0.0, rim = 0.0;
  vec2 bend = vec2(0.0);
  for (int j = -1; j <= 2; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 id = floor(q + vec2(0.0, progress * 2.5)) + vec2(i, j);
      vec2 c = id + 0.2 + 0.6 * hash22(id) - vec2(0.0, progress * 2.5);
      float start = 0.5 * hash21(id + 5.0);
      float r = 0.95 * smoothstep(start, start + 0.45, progress);
      vec2 d = q - c;
      float inside = fill(length(d) - r, 0.03);
      cover = max(cover, inside);
      rim = max(rim, exp(-sq((length(d) - r) / 0.04)) * step(0.02, r));
      bend += d * inside * 0.02 * (1.0 - progress);
    }
  }
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv - bend).rgb, cover);
  return vec4(col + 0.35 * rim * (1.0 - progress) * vec3(0.8, 0.95, 1.0), 1.0);
}` },
  {
    id: 'marble', label: 'Marble', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  vec2 p = q;
  for (int i = 0; i < 3; i++) {
    float e = 0.01;
    vec2 o = p * 2.0 + float(i) * 3.1;
    float n = noise(o);
    vec2 curl = vec2(noise(o + vec2(0.0, e)) - n, -(noise(o + vec2(e, 0.0)) - n)) / e;
    p += curl * 0.035 * b;
  }
  vec2 src = unsquare(p);
  float veins = fbm(p * 3.0) + 0.6 * (progress - 0.5);
  float m = smoothstep(0.45, 0.55, veins + (progress - 0.5) * 1.2);
  return vec4(mix(getFromColor(src).rgb, getToColor(src).rgb, m), 1.0);
}` },
  {
    id: 'burn-through', label: 'Burn through', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float heat = fbm(q * 3.0 + 2.0) + 0.3 * noise(q * 14.0);
  float d = heat - mix(-0.15, 1.25, progress);
  vec3 from = getFromColor(uv).rgb;
  float charred = (1.0 - smoothstep(0.0, 0.12, d));
  float ember = exp(-sq(d / 0.025));
  vec3 col = mix(from * (1.0 - 0.85 * charred), getToColor(uv).rgb, (1.0 - smoothstep(-0.02, 0.0, d)));
  return vec4(col + vec3(1.0, 0.45, 0.08) * ember * 1.6, 1.0);
}` },
  {
    id: 'frost', label: 'Frost', family: 'liquid', glsl: `
// Frost grows in from the frame edges as fine branching crystals over the refracted outgoing picture. Under the ice
// the picture turns to the incoming one, edges first, and the ice then thins and clears in the same pattern, with no
// outline at the melt front. All three fronts follow one field, so ice never shows a picture that it has not covered.
// The fronts run from below the lowest field value (-0.27) to above the highest (0.67), so nothing jumps at the ends
// of the run.
float ridge(vec2 p) { return 1.0 - abs(2.0 * noise(p) - 1.0); }
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float edge = min(min(uv.x, 1.0 - uv.x) * ratio, min(uv.y, 1.0 - uv.y));
  float branch = ridge(q * 14.0) * 0.45 + ridge(rot(0.7) * q * 31.0) * 0.35 + ridge(rot(1.9) * q * 52.0) * 0.2;
  float fern = branch * branch * branch;
  float field = edge + 0.18 * fbm(q * 6.0) - 0.27 * fern;
  float grow = 1.05 * smoothstep(0.0, 0.5, progress) - 0.3;
  float turn = 1.05 * smoothstep(0.08, 0.6, progress) - 0.3;
  float clear = 1.05 * smoothstep(0.4, 0.95, progress) - 0.3;
  float ice = 1.0 - smoothstep(grow - 0.03, grow, field);
  // The ice thins toward the melt front and, late in the run, everywhere, so the last of it fades instead of leaving a
  // pale blob. Behind the melt front (field < clear) melt is 0 and turn has passed, so the ice shows the unbent
  // incoming picture there.
  float melt = smoothstep(0.0, 0.15, field - clear) * (1.0 - 0.75 * smoothstep(0.5, 0.85, progress));
  float thick = clamp((grow - field) * 5.0, 0.0, 1.0) * melt;
  vec2 bend = (vec2(noise(q * 18.0), noise(q * 18.0 + 9.0)) - 0.5) * 0.02 * thick;
  vec3 under = mix(getFromColor(uv + bend).rgb, getToColor(uv + bend).rgb, 1.0 - smoothstep(turn - 0.04, turn, field));
  float g = (field - grow) / 0.012;
  vec3 frosted = mix(under, vec3(0.86, 0.93, 1.0), (0.15 + 0.35 * thick) * melt) + 0.2 * fern * thick
    + 0.3 * exp(-g * g) * (1.0 - smoothstep(0.45, 0.55, progress));
  return vec4(mix(getFromColor(uv).rgb, frosted, ice), 1.0);
}` },
  {
    id: 'lava-crack', label: 'Lava crack', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 p = square(uv) * 4.0;
  vec2 cell = floor(p);
  float first = 9.0, second = 9.0;
  vec2 id = cell;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 c = cell + vec2(i, j);
      float d = length(p - c - hash22(c));
      if (d < first) { second = first; first = d; id = c; } else if (d < second) { second = d; }
    }
  }
  float gap = second - first;
  float spread = smoothstep(0.0, 0.5, progress) * 0.12;
  float crack = (1.0 - smoothstep(spread - 0.05, spread, gap));
  float sink = smoothstep(0.4 + 0.4 * hash21(id), 1.0, progress);
  vec3 plate = getFromColor(uv).rgb * (1.0 - 0.7 * sink);
  vec3 col = mix(plate, getToColor(uv).rgb, max(sink * sink, smoothstep(0.9, 1.0, progress)));
  float glow = crack * (1.0 - smoothstep(0.6, 1.0, progress));
  return vec4(mix(col, vec3(1.0, 0.35, 0.05) * 1.5, glow * 0.85), 1.0);
}` },
  {
    id: 'luma-morph', label: 'Luma morph', family: 'liquid', glsl: `
vec2 slope(vec2 uv, bool incoming) {
  vec2 e = vec2(0.004 / ratio, 0.004);
  float l = incoming ? luma(getToColor(uv + vec2(e.x, 0.0)).rgb) - luma(getToColor(uv - vec2(e.x, 0.0)).rgb) : luma(getFromColor(uv + vec2(e.x, 0.0)).rgb) - luma(getFromColor(uv - vec2(e.x, 0.0)).rgb);
  float m = incoming ? luma(getToColor(uv + vec2(0.0, e.y)).rgb) - luma(getToColor(uv - vec2(0.0, e.y)).rgb) : luma(getFromColor(uv + vec2(0.0, e.y)).rgb) - luma(getFromColor(uv - vec2(0.0, e.y)).rgb);
  return vec2(l, m);
}
vec4 transition(vec2 uv) {
  vec2 g = slope(uv, false) - slope(uv, true);
  vec3 from = getFromColor(uv + g * 0.08 * progress).rgb;
  vec3 to = getToColor(uv - g * 0.08 * (1.0 - progress)).rgb;
  return vec4(mix(from, to, smoothstep(0.2, 0.8, progress)), 1.0);
}` },
  {
    id: 'rain-glass', label: 'Rain on glass', family: 'liquid', glsl: `
// Rain beads run down the glass in front of the outgoing picture, which blurs as it gets wet. Each bead is a clear lens
// that shows the picture behind it sharp and flipped about its centre, with a glint on top and a thin rim, and leaves a
// clear wet streak; then the blurred picture behind turns to the incoming one and the glass clears. Only a share of the
// cells hold a bead, which fades in and out at the ends of its run. lens is the offset from the bead centre in radii;
// r is the radius in square units.
float bead(vec2 q, vec2 cell, float seed, float share, out vec2 lens, out float r, out float trail) {
  vec2 st = q / cell, id = floor(st), h = hash22(id + seed);
  float fall = fract(h.x + progress * (0.8 + 0.8 * h.y));
  vec2 c = vec2(0.5 + 0.3 * (h.y - 0.5) + 0.06 * sin(progress * 9.0 + h.x * 30.0), 0.15 + 0.7 * fall);
  vec2 d = (st - id - c) * cell;
  float y = st.y - id.y;
  r = cell.x * (0.18 + 0.12 * h.x);
  float shown = smoothstep(0.0, 0.1, fall) * (1.0 - smoothstep(0.9, 1.0, fall)) * step(hash21(id + seed + 7.0), share);
  lens = d / r;
  trail = fill(abs(d.x) - 0.3 * r, 0.003) * (1.0 - smoothstep(c.y - 0.02, c.y, y)) * smoothstep(0.0, c.y, y) * shown;
  return fill(length(d * vec2(1.0, 0.85)) - r, 0.002) * shown;
}
vec4 transition(vec2 uv) {
  vec2 q = square(uv), lensA, lensB;
  float trailA, trailB, rA, rB;
  float wet = smoothstep(0.0, 0.4, progress), wetB = smoothstep(0.15, 0.5, progress), swap = smoothstep(0.45, 0.85, progress);
  float a = bead(q, vec2(0.09, 0.2), 0.0, 0.5, lensA, rA, trailA) * wet;
  float b = bead(q + vec2(0.04, 0.0), vec2(0.055, 0.13), 50.0, 0.35, lensB, rB, trailB) * wetB;
  vec2 lens = a > b ? lensA : lensB;
  float r = a > b ? rA : rB;
  vec3 base = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 o = rot(PI * 0.5 * float(i) + 0.3) * vec2(0.008 * wet, 0.0) / vec2(ratio, 1.0);
    base += mix(getFromColor(uv + o).rgb, getToColor(uv + o).rgb, swap) * 0.25;
  }
  base = mix(base, mix(getFromColor(uv).rgb, getToColor(uv).rgb, swap), 0.9 * max(trailA * wet, trailB * wetB));
  // As a drop on a window does, the bead shows the picture around it flipped about its centre and 1.4 times wider.
  vec2 p = uv - lens * r * 2.4 / vec2(ratio, 1.0), glint = lens - vec2(-0.3, -0.4);
  vec3 drop = mix(getFromColor(p).rgb, getToColor(p).rgb, swap) * (1.0 - 0.25 * smoothstep(0.82, 1.0, length(lens)))
    + 0.4 * exp(-dot(glint, glint) * 8.0);
  vec3 col = mix(base, drop, max(a, b));
  return vec4(mix(col, getToColor(uv).rgb, smoothstep(0.75, 1.0, progress)), 1.0);
}` },
  {
    id: 'goo', label: 'Goo', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) * 2.2;
  float field = 0.0;
  for (int i = 0; i < 6; i++) {
    vec2 c = (hash22(vec2(float(i), 2.0)) - 0.5) * vec2(ratio, 1.0) * 2.0 + 0.2 * vec2(cos(progress * 3.0 + float(i)), sin(progress * 2.0 + float(i)));
    float r = 0.15 + progress * 1.3;
    field += r * r / max(dot(q - c, q - c), 0.0001);
  }
  float cover = smoothstep(0.9, 1.1, field * 0.3);
  float rim = exp(-sq((field * 0.3 - 1.0) / 0.06));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, cover);
  return vec4(col + 0.3 * rim * (1.0 - progress), 1.0);
}` },
  {
    id: 'whirlpool', label: 'Whirlpool', family: 'liquid', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float r = length(q);
  float twist = b * b * 5.0 * exp(-3.0 * r * r);
  vec2 src = unsquare(rot(twist) * q * (1.0 - 0.25 * b * exp(-6.0 * r * r)));
  return vec4(mix(getFromColor(src).rgb, getToColor(src).rgb, smoothstep(0.35, 0.65, progress)), 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
