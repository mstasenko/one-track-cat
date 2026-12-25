import type { RunnerTransition } from './catalog'

/** Tiles that flip about their vertical axis: `cos` of the flip angle scales the tile, its sign picks the picture. */
const flipTile = `
vec3 flipped(vec2 center, vec2 local, float t, float inside) {
  float c = cos(t * PI);
  vec2 src = unsquare(center + vec2(local.x / max(abs(c), 0.001), local.y));
  vec3 pic = c > 0.0 ? getFromColor(src).rgb : getToColor(src).rgb;
  return mix(vec3(0.03), pic * (0.55 + 0.45 * abs(c)), inside);
}`

export const geometric = [
  {
    id: 'blinds', label: 'Blinds', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  float n = 9.0;
  float row = min(floor(uv.y * n), n - 1.0);
  float local = fract(uv.y * n) - 0.5;
  float t = clamp((progress - row / (n - 1.0) * 0.35) / 0.65, 0.0, 1.0);
  float c = cos(t * PI);
  float h = max(abs(c), 0.001);
  float y = (row + 0.5 + clamp(local / h, -0.5, 0.5)) / n;
  vec3 pic = c > 0.0 ? getFromColor(vec2(uv.x, y)).rgb : getToColor(vec2(uv.x, y)).rgb;
  float slat = 1.0 - smoothstep(0.5 * h - n * px, 0.5 * h, abs(local));
  float shade = 0.5 + 0.5 * h - 0.25 * (local / h) * sign(c) * (1.0 - h);
  return vec4(mix(vec3(0.02), pic * shade, slat), 1.0);
}` },
  {
    id: 'hex-flip', label: 'Hex flip', family: 'geometric', glsl: `${flipTile}
vec4 transition(vec2 uv) {
  vec2 p = square(uv) * 7.0;
  vec2 s = vec2(1.0, 1.7320508);
  vec4 h = floor(vec4(p, p - vec2(0.5, 0.8660254)) / s.xyxy) + 0.5;
  vec2 a = p - h.xy * s, b = p - (h.zw + 0.5) * s;
  vec2 local = dot(a, a) < dot(b, b) ? a : b;
  vec2 cell = (dot(a, a) < dot(b, b) ? h.xy : h.zw + 0.5) * s / 7.0;
  float t = clamp((progress - length(cell) * 0.45) / 0.55, 0.0, 1.0);
  vec2 v = vec2(local.x / max(abs(cos(t * PI)), 0.001), local.y);
  float d = max(abs(v.x), dot(abs(v), vec2(0.5, 0.8660254)));
  return vec4(flipped(cell, local / 7.0, t, fill(d - 0.47, 0.01)), 1.0);
}` },
  {
    id: 'checker-flip', label: 'Checker flip', family: 'geometric', glsl: `${flipTile}
vec4 transition(vec2 uv) {
  float n = 7.0;
  vec2 p = square(uv) * n;
  vec2 cell = floor(p);
  vec2 local = p - cell - 0.5;
  float phase = mod(cell.x + cell.y, 2.0);
  float t = clamp((progress - phase * 0.45) / 0.55, 0.0, 1.0);
  float c = max(abs(cos(t * PI)), 0.001);
  float d = max(abs(local.x) / c, abs(local.y));
  return vec4(flipped((cell + 0.5) / n, local / n, t, fill(d - 0.48, 0.01)), 1.0);
}` },
  {
    id: 'tri-shards', label: 'Triangle shards', family: 'geometric', glsl: `
bool upper(vec2 f) { return f.y > f.x; }
vec4 transition(vec2 uv) {
  float n = 6.0;
  vec2 p = square(uv) * n;
  vec2 cell = floor(p), f = p - cell;
  bool top = upper(f);
  vec2 id = cell * 2.0 + (top ? 1.0 : 0.0);
  vec2 middle = top ? vec2(1.0, 2.0) / 3.0 : vec2(2.0, 1.0) / 3.0;
  float t = smoothstep(0.0, 1.0, clamp((progress - 0.5 * hash21(id)) / 0.5, 0.0, 1.0));
  vec2 local = rot(-t * (hash21(id + 7.0) - 0.5) * 6.0) * (f - middle) / max(1.0 - t, 0.001) + middle;
  bool keep = t < 1.0 && all(greaterThanEqual(local, vec2(0.0))) && all(lessThanEqual(local, vec2(1.0))) && upper(local) == top;
  vec3 pic = keep ? getFromColor(unsquare((cell + local) / n)).rgb * (1.0 - 0.4 * t) : getToColor(uv).rgb;
  return vec4(pic, 1.0);
}` },
  {
    id: 'diamond-iris', label: 'Diamond iris', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = abs(square(uv));
  float d = q.x + q.y - progress * (0.5 * ratio + 0.5) * 1.02;
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(d, 0.0)), 1.0);
}` },
  {
    id: 'star-iris', label: 'Star iris', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = rot(progress * 1.4) * square(uv);
  float seg = 2.0 * PI / 5.0;
  float a = abs(mod(atan(q.x, -q.y) + 0.5 * seg, seg) - 0.5 * seg);
  float r = progress * 1.6 * length(vec2(ratio, 1.0));
  vec2 p = length(q) * vec2(cos(a), sin(a));
  vec2 tip = vec2(r, 0.0), inner = 0.45 * r * vec2(cos(0.5 * seg), sin(0.5 * seg));
  vec2 edge = normalize(inner - tip);
  float d = (p.x - tip.x) * edge.y - (p.y - tip.y) * edge.x;
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(d, 0.0)), 1.0);
}` },
  {
    id: 'clock-wipe', label: 'Clock sweep', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  // 0 at twelve o'clock, growing clockwise on screen (y points down).
  float a = fract(atan(q.x, -q.y) / (2.0 * PI));
  float d = (a - progress) * 2.0 * PI * max(length(q), 0.02);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(d, 0.0));
  float hand = exp(-sq(d / 0.004)) * step(length(q), 2.0) * bump(progress);
  return vec4(col + 0.6 * hand, 1.0);
}` },
  {
    id: 'spiral-wipe', label: 'Spiral wipe', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float turns = 3.0;
  float a = atan(q.y, q.x) / (2.0 * PI) + 0.5;
  float v = length(q) / (0.5 * length(vec2(ratio, 1.0))) * turns + a;
  float d = v - progress * (turns + 1.0);
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, (1.0 - smoothstep(-0.04, 0.04, d))), 1.0);
}` },
  {
    id: 'cube-turn', label: 'Cube turn', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  float hx = 0.5 * ratio;
  float phi = progress * PI * 0.5;
  vec3 cam = vec3(0.0, 0.0, hx + 2.2 * ratio + 1.2 * bump(progress));
  vec3 dir = vec3(uv.x * ratio - hx, 0.5 - uv.y, hx) - cam;
  // Ray into the cube's own frame: rotate camera and ray about the vertical axis.
  vec2 oxz = rot(-phi) * cam.xz, dxz = rot(-phi) * dir.xz;
  vec3 o = vec3(oxz.x, cam.y, oxz.y), d = vec3(dxz.x, dir.y, dxz.y);
  float tFront = (hx - o.z) / d.z, tSide = (hx - o.x) / d.x;
  vec3 a = o + d * tFront, b = o + d * tSide;
  bool front = tFront > 0.0 && abs(a.x) <= hx && abs(a.y) <= 0.5;
  bool side = tSide > 0.0 && abs(b.z) <= hx && abs(b.y) <= 0.5;
  vec3 col = vec3(0.0);
  if (front && (!side || tFront < tSide)) col = getFromColor(vec2(a.x / ratio + 0.5, 0.5 - a.y)).rgb * (0.55 + 0.45 * cos(phi));
  else if (side) col = getToColor(vec2(-b.z / ratio + 0.5, 0.5 - b.y)).rgb * (0.55 + 0.45 * sin(phi));
  return vec4(col, 1.0);
}` },
  {
    id: 'doors', label: 'Doors', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  float a = smoothstep(0.0, 1.0, progress) * PI * 0.5;
  bool right = uv.x > 0.5;
  float xp = right ? 1.0 - uv.x : uv.x;
  float k = 0.9;
  // Each door turns away from the viewer on its outer hinge: farther points are drawn nearer the hinge and smaller.
  float depth = cos(a) - xp * sin(a) * k;
  float xd = xp / max(depth, 0.0001);
  float yd = 0.5 + (uv.y - 0.5) * (1.0 + xd * sin(a) * k);
  bool door = depth > 0.0 && xd <= 0.5 && yd >= 0.0 && yd <= 1.0;
  vec2 src = vec2(right ? 1.0 - xd : xd, yd);
  vec3 col = door ? getFromColor(src).rgb * (1.0 - 0.55 * sin(a)) : getToColor(uv).rgb * (0.6 + 0.4 * smoothstep(0.2, 1.0, progress));
  return vec4(col, 1.0);
}` },
  {
    id: 'fold-up', label: 'Fold up', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  // The upper part folds down over the lower part (its back is the picture, mirrored and shaded), then the folded
  // sheet drops out of the frame.
  float c = cos(smoothstep(0.0, 0.55, progress) * PI);
  float drop = sq(smoothstep(0.55, 1.0, progress)) * 0.55;
  float y = uv.y - drop;
  vec3 col = getToColor(uv).rgb;
  if (y >= 0.5 && y <= 1.0) col = getFromColor(vec2(uv.x, y)).rgb * (1.0 - 0.35 * smoothstep(0.55, 1.0, progress));
  float reach = 0.5 - 0.5 * c;
  bool flap = c >= 0.0 ? (y >= 0.5 * (1.0 - c) && y < 0.5) : (y >= 0.5 && y <= reach);
  if (flap) {
    float src = 0.5 - abs(y - 0.5) / max(abs(c), 0.0001);
    vec3 pic = getFromColor(vec2(uv.x, clamp(src, 0.0, 0.5))).rgb;
    col = c >= 0.0 ? pic * (0.6 + 0.4 * c) : mix(pic, vec3(0.92, 0.9, 0.86), 0.55) * (0.6 + 0.4 * -c);
  }
  float crease = exp(-sq((y - 0.5) / 0.004)) * bump(progress) * 0.35;
  return vec4(col - crease, 1.0);
}` },
  {
    id: 'tile-zoom', label: 'Tile zoom', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  float n = 6.0;
  vec2 p = square(uv) * n;
  vec2 cell = floor(p), local = p - cell - 0.5;
  vec2 corner = (cell + 0.5) / n / vec2(ratio, 1.0) + 0.5;
  float t = smoothstep(0.0, 1.0, clamp((progress - 0.4 * (corner.x + corner.y) * 0.5) / 0.6, 0.0, 1.0));
  float s = 1.0 - t;
  bool tile = max(abs(local.x), abs(local.y)) < 0.5 * s - 0.02 * t;
  vec3 col = tile ? getFromColor(unsquare((cell + 0.5 + local / s) / n)).rgb : getToColor(uv).rgb;
  return vec4(col, 1.0);
}` },
  {
    id: 'counter-rings', label: 'Counter rings', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float n = 7.0;
  float k = floor(length(q) / (0.5 * length(vec2(ratio, 1.0))) * n);
  float t = clamp((progress - k / n * 0.4) / 0.6, 0.0, 1.0);
  float dir = mod(k, 2.0) < 1.0 ? 1.0 : -1.0;
  vec2 src = unsquare(rot(dir * bump(t) * 0.9) * q);
  vec3 col = mix(getFromColor(src).rgb, getToColor(src).rgb, smoothstep(0.4, 0.6, t));
  return vec4(col, 1.0);
}` },
  {
    id: 'stripe-weave', label: 'Stripe weave', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 along = normalize(vec2(1.0, 1.0)), across = vec2(-along.y, along.x);
  float n = 10.0;
  float stripe = floor(dot(q, across) * n);
  float dir = mod(stripe, 2.0) < 1.0 ? 1.0 : -1.0;
  float s = smoothstep(0.0, 1.0, progress);
  float reach = length(vec2(ratio, 1.0));
  vec2 src = unsquare(q + along * dir * (1.0 - s) * reach);
  bool shown = all(greaterThanEqual(src, vec2(0.0))) && all(lessThanEqual(src, vec2(1.0)));
  vec3 col = shown ? getToColor(src).rgb : getFromColor(unsquare(q - along * dir * s * reach)).rgb;
  return vec4(col, 1.0);
}` },
  {
    id: 'voronoi-drop', label: 'Voronoi drop', family: 'geometric', glsl: `
vec3 nearest(vec2 p) {
  vec2 cell = floor(p);
  vec3 best = vec3(0.0, 0.0, 1e9);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 seed = cell + vec2(i, j) + 0.15 + 0.7 * hash22(cell + vec2(i, j));
      float d = dot(p - seed, p - seed);
      if (d < best.z) best = vec3(seed, d);
    }
  }
  return best;
}
vec4 transition(vec2 uv) {
  vec2 p = square(uv) * 5.0;
  vec2 seed = nearest(p).xy;
  float t = smoothstep(0.0, 1.0, clamp((progress - 0.55 * hash21(seed * 3.0)) / 0.45, 0.0, 1.0));
  float s = max(1.0 - t, 0.001);
  vec2 local = seed + (p - seed) / s;
  vec2 shadow = seed + (p - vec2(0.06, 0.1) * t - seed) / s;
  bool keep = t < 1.0 && distance(nearest(local).xy, seed) < 0.001;
  float shade = distance(nearest(shadow).xy, seed) < 0.001 && t < 1.0 ? 0.5 : 1.0;
  vec3 col = keep ? getFromColor(unsquare(local / 5.0)).rgb * (1.0 - 0.5 * t) : getToColor(uv).rgb * shade;
  return vec4(col, 1.0);
}` },
  {
    id: 'dot-grow', label: 'Dot grow', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  float n = 18.0;
  vec2 p = square(uv) * n;
  vec2 local = fract(p) - 0.5;
  vec2 center = (floor(p) + 0.5) / n / vec2(ratio, 1.0) + 0.5;
  float r = clamp(progress * 1.7 - (center.x + center.y) * 0.35, 0.0, 1.0) * 0.75;
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill((length(local) - r) / n, 0.0)), 1.0);
}` },
  {
    id: 'pinwheel', label: 'Pinwheel', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float seg = 2.0 * PI / 8.0;
  float w = mod(atan(q.y, q.x) + PI, seg) / seg;
  float d = (w - progress) * seg * max(length(q), 0.02);
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(d, 0.0)), 1.0);
}` },
  {
    id: 'zipper', label: 'Zipper', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  // Ends far enough below the frame that even the bottom row is fully open on the last mixed frame.
  float slider = mix(-0.05, 1.6, progress);
  float open = max(slider - uv.y, 0.0) * 0.65 * (0.4 + progress);
  float teeth = (step(0.5, fract(uv.y * 36.0)) - 0.5) * 0.012;
  float x = uv.x - 0.5;
  vec3 col;
  if (x < -open + teeth) col = getFromColor(vec2(uv.x + open, uv.y)).rgb;
  else if (x > open + teeth) col = getFromColor(vec2(uv.x - open, uv.y)).rgb;
  else col = getToColor(uv).rgb;
  float metal = exp(-sq((abs(x) - open) / 0.006)) * step(0.001, open) * (1.0 - smoothstep(0.85, 1.0, progress));
  return vec4(col + vec3(0.55, 0.5, 0.4) * metal, 1.0);
}` },
  {
    id: 'shear-push', label: 'Shear push', family: 'geometric', glsl: `
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  float x = uv.x + s - 0.35 * bump(s) * (uv.y - 0.5);
  vec3 col = x < 1.0 ? getFromColor(vec2(x, uv.y)).rgb : getToColor(vec2(x - 1.0, uv.y)).rgb;
  float edge = exp(-sq((x - 1.0) * ratio / 0.006)) * bump(s);
  return vec4(col * (1.0 - 0.25 * edge), 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
