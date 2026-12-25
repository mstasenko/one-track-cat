import type { RunnerTransition } from './catalog'

export const paper = [
  {
    id: 'page-curl', label: 'Page curl', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = vec2(uv.x * ratio, uv.y);
  vec2 corner = vec2(ratio, 1.0);
  vec2 dir = normalize(vec2(ratio, 1.0));
  float reach = dot(corner, dir) * 1.15;
  float line = reach * (1.0 - smoothstep(0.0, 1.0, progress)) - 0.08;
  float d = dot(q, dir) - line;
  float radius = 0.08 + 0.06 * progress;
  vec3 col;
  if (d < 0.0) {
    col = getFromColor(uv).rgb;
    float back = 0.0;
    // Points just behind the fold may be covered by the rolled page.
    if (d > -radius * PI * 0.5) back = 1.0;
    col *= 1.0 - 0.25 * back * (1.0 + d / (radius * PI * 0.5));
  } else if (d < radius) {
    float a = asin(clamp(d / radius, -1.0, 1.0));
    vec2 src = (q - dir * (d - (PI - a) * radius)) / vec2(ratio, 1.0);
    bool onPage = all(greaterThanEqual(src, vec2(0.0))) && all(lessThanEqual(src, vec2(1.0)));
    col = onPage ? mix(vec3(0.92, 0.91, 0.88), getFromColor(src).rgb, 0.12) * (0.65 + 0.35 * cos(a)) : getToColor(uv).rgb;
  } else {
    col = getToColor(uv).rgb * (1.0 - 0.45 * exp(-(d - radius) * 25.0));
  }
  return vec4(col, 1.0);
}` },
  {
    id: 'book-flip', label: 'Book flip', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float a = smoothstep(0.0, 1.0, progress) * PI;
  float c = cos(a);
  // The right side of the outgoing picture is a page turning on the centre hinge; its back is the incoming picture.
  float u = (uv.x - 0.5) / (abs(c) < 0.0001 ? 0.0001 : c);
  float lift = 1.0 + u * sin(a) * 0.6;
  float y = 0.5 + (uv.y - 0.5) / lift;
  bool page = u >= 0.0 && u <= 0.5 && y >= 0.0 && y <= 1.0;
  vec3 col = uv.x >= 0.5 ? getToColor(uv).rgb : getFromColor(uv).rgb;
  if (page) col = c > 0.0 ? getFromColor(vec2(0.5 + u, y)).rgb * (0.6 + 0.4 * c) : getToColor(vec2(0.5 - u, y)).rgb * (0.6 + 0.4 * -c);
  float spine = exp(-sq((uv.x - 0.5) / 0.004)) * bump(progress) * 0.3;
  return vec4(col * (1.0 - spine), 1.0);
}` },
  {
    id: 'paper-tear', label: 'Paper tear', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float jag = 0.035 * (noise(vec2(uv.x * 18.0, 2.0)) - 0.5) + 0.012 * (noise(vec2(uv.x * 90.0, 5.0)) - 0.5);
  float tear = 0.5 + jag;
  float s = smoothstep(0.0, 1.0, progress);
  float up = s * 0.75, down = s * 0.75;
  vec3 col = getToColor(uv).rgb;
  float y = uv.y;
  if (y < tear - up) col = getFromColor(vec2(uv.x, y + up)).rgb;
  else if (y > tear + down) col = getFromColor(vec2(uv.x, y - down)).rgb;
  float fibre = (1.0 - smoothstep(0.0, 0.012, min(abs(y - (tear - up)), abs(y - (tear + down))))) * (0.6 + 0.4 * noise(vec2(uv.x * 200.0, 1.0)));
  return vec4(mix(col, vec3(0.97, 0.96, 0.93), fibre * step(0.001, s) * (1.0 - step(1.0, s))), 1.0);
}` },
  {
    id: 'crumple', label: 'Crumple', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = smoothstep(0.0, 0.6, progress);
  float toss = smoothstep(0.55, 1.0, progress);
  vec2 cell = floor(q * 6.0);
  vec2 facet = (hash22(cell) - 0.5) * 0.18 * b;
  float scale = mix(1.0, 0.18, b) * (1.0 - toss);
  vec2 center = vec2(toss * 1.2 * ratio, -toss * 0.4);
  vec2 local = (q - center) / max(scale, 0.0001) + facet;
  vec2 src = unsquare(local);
  bool inside = scale > 0.001 && all(greaterThanEqual(src, vec2(0.0))) && all(lessThanEqual(src, vec2(1.0)));
  float shade = 0.75 + 0.5 * (hash21(cell + 9.0) - 0.5) * b;
  vec3 col = inside ? getFromColor(src).rgb * shade : getToColor(uv).rgb * (0.5 + 0.5 * smoothstep(0.0, 0.8, progress));
  return vec4(col, 1.0);
}` },
  {
    id: 'film-burn', label: 'Film burn', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float heat = fbm(q * 2.0 + vec2(progress * 0.8, 1.0)) + 0.5 * exp(-length(q - vec2(-0.3 * ratio, 0.2)) * 2.0);
  float d = heat - mix(-0.2, 1.4, progress);
  vec3 burn = mix(vec3(1.0, 0.55, 0.12), vec3(1.0, 0.98, 0.9), (1.0 - smoothstep(-0.15, 0.0, d)));
  float glow = (1.0 - smoothstep(0.0, 0.25, d));
  vec3 col = mix(getFromColor(uv).rgb, burn * 1.4, glow);
  return vec4(mix(col, getToColor(uv).rgb, (1.0 - smoothstep(-0.3, -0.12, d))), 1.0);
}` },
  {
    id: 'frame-slip', label: 'Frame slip', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  float gap = 0.06;
  float y = uv.y - s * (1.0 + gap);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float yy = y + (float(i) / 6.0 - 0.5) * 0.06 * bump(progress);
    vec3 c = yy >= 0.0 ? getFromColor(vec2(uv.x, yy)).rgb : yy < -gap ? getToColor(vec2(uv.x, yy + 1.0 + gap)).rgb : vec3(0.03);
    sum += c;
  }
  return vec4(sum / 6.0, 1.0);
}` },
  {
    id: 'gate-weave', label: 'Gate weave', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  float frame = floor(progress * 24.0);
  vec2 weave = (hash22(vec2(frame, 3.0)) - 0.5) * vec2(0.006, 0.012) * b;
  vec2 p = uv + weave;
  vec3 col = mix(getFromColor(p).rgb, getToColor(p).rgb, smoothstep(0.4, 0.6, progress));
  float flicker = 1.0 + (hash21(vec2(frame, 8.0)) - 0.5) * 0.35 * b;
  float dust = step(0.9985, hash21(floor(uv * vec2(400.0 * ratio, 400.0)) + frame * 17.0)) * b;
  return vec4(col * flicker - dust * 0.8, 1.0);
}` },
  {
    id: 'old-stock', label: 'Old stock', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float b = bump(progress);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, smoothstep(0.35, 0.65, progress));
  vec3 sepia = vec3(luma(col)) * vec3(1.1, 0.92, 0.7);
  float grain = (hash21(floor(uv * vec2(500.0 * ratio, 500.0)) + floor(progress * 24.0) * 13.0) - 0.5) * 0.12;
  float vignette = 1.0 - 0.6 * dot(square(uv), square(uv));
  return vec4(mix(col, (sepia + grain) * vignette, b), 1.0);
}` },
  {
    id: 'instant-photo', label: 'Instant photo', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  vec3 to = getToColor(uv).rgb;
  float fade = smoothstep(0.0, 0.3, progress);
  float develop = smoothstep(0.3, 1.0, progress);
  vec3 milky = vec3(0.86, 0.87, 0.84);
  vec3 shifted = mix(vec3(luma(to)) * vec3(0.8, 0.9, 1.05), to, develop);
  vec3 col = progress < 0.3 ? mix(getFromColor(uv).rgb, milky, fade) : mix(milky, shifted, develop);
  return vec4(col, 1.0);
}` },
  {
    id: 'photo-stack', label: 'Photo stack', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float s = smoothstep(0.0, 1.0, progress);
  vec2 offset = vec2(-1.25 * ratio, 0.15) * s;
  vec2 local = rot(0.25 * s) * (q - offset) / (1.0 - 0.12 * bump(progress));
  vec2 border = vec2(0.5 * ratio, 0.5);
  vec2 e = abs(local) - border;
  float print = fill(max(e.x, e.y), 0.002);
  float inner = fill(max(e.x + 0.025, e.y + 0.025), 0.002);
  vec2 shadowLocal = rot(0.25 * s) * (q - offset - vec2(0.03, 0.04)) / (1.0 - 0.12 * bump(progress));
  vec2 se = abs(shadowLocal) - border;
  float shadow = fill(max(se.x, se.y), 0.04) * 0.45 * step(0.001, s);
  vec3 under = getToColor(uv).rgb * (1.0 - shadow * (1.0 - print));
  vec3 photo = mix(vec3(0.96), getFromColor(unsquare(local)).rgb, inner);
  return vec4(mix(under, photo, print), 1.0);
}` },
  {
    id: 'note-peel', label: 'Note peel', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  float line = 1.0 - s * 1.25;
  float d = uv.y - line;
  float radius = 0.1;
  vec3 col = getToColor(uv).rgb;
  if (d < 0.0) col = getFromColor(uv).rgb;
  else if (d < radius) {
    float a = asin(clamp(d / radius, -1.0, 1.0));
    float src = line - (PI - a) * radius + d;
    col = src > 0.0 ? mix(getFromColor(vec2(uv.x, line - (PI - a) * radius)).rgb, vec3(0.95, 0.93, 0.6), 0.85) * (0.6 + 0.4 * cos(a)) : getToColor(uv).rgb;
  } else col *= 1.0 - 0.4 * exp(-(d - radius) * 20.0) * step(0.001, s);
  return vec4(col, 1.0);
}` },
  {
    id: 'press-spin', label: 'Press spin', family: 'paper', glsl: `
// A bordered print spins on a green cutting mat, shrinking to no less than 0.45 of the frame. It turns fastest at the
// mid-point, where the cut falls, and its shutter blur spans the cut, so the two prints blend there.
vec4 transition(vec2 uv) {
  vec2 q = square(uv), extent = vec2(0.5 * ratio, 0.5);
  vec2 grid = abs(fract(q * 10.0 + 0.5) - 0.5) / 10.0;
  vec3 board = vec3(0.13, 0.3, 0.25) * (0.9 + 0.1 * fbm(q * 8.0));
  board = mix(board, vec3(0.35, 0.6, 0.5), 0.5 * fill(min(grid.x, grid.y) - 0.0015, 0.0));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 7; i++) {
    float t = clamp(progress + (float(i) - 3.0) * 0.004 * bump(progress), 0.0, 1.0);
    float scale = 1.0 - 0.55 * bump(t);
    mat2 turn = rot(smoothstep(0.0, 1.0, t) * PI * 2.0);
    vec2 local = turn * q / scale, drop = turn * (q - vec2(0.015, 0.025)) / scale;
    float edge = max(abs(local.x) - extent.x, abs(local.y) - extent.y);
    float shade = 1.0 - smoothstep(0.0, 0.04, max(abs(drop.x) - extent.x, abs(drop.y) - extent.y) - 0.03);
    vec3 col = mix(board * (1.0 - 0.5 * shade), vec3(0.96, 0.95, 0.9), fill((edge - 0.03) * scale, 0.0));
    vec3 pic = t < 0.5 ? getFromColor(unsquare(local)).rgb : getToColor(unsquare(local)).rgb;
    sum += mix(col, pic, fill(edge * scale, 0.0));
  }
  return vec4(sum / 7.0, 1.0);
}` },
  {
    id: 'halftone', label: 'Halftone', family: 'paper', glsl: `
float screen(vec2 q, float angle, float tone) {
  vec2 p = rot(angle) * q * 30.0;
  vec2 local = fract(p) - 0.5;
  return fill((length(local) - 0.62 * sqrt(clamp(tone, 0.0, 1.0))) / 30.0, 0.0);
}
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, smoothstep(0.4, 0.6, progress));
  vec3 ink = vec3(1.0) - vec3(screen(q, 0.26, 1.0 - col.r), screen(q, 1.31, 1.0 - col.g), screen(q, 0.79, 1.0 - col.b));
  return vec4(mix(col, ink, b), 1.0);
}` },
  {
    id: 'sketch-in', label: 'Sketch in', family: 'paper', glsl: `
float tone(vec2 p) { return luma(getToColor(p).rgb); }
vec4 transition(vec2 uv) {
  vec2 e = vec2(0.0015 / ratio, 0.0015);
  float edge = length(vec2(tone(uv + vec2(e.x, 0.0)) - tone(uv - vec2(e.x, 0.0)), tone(uv + vec2(0.0, e.y)) - tone(uv - vec2(0.0, e.y))));
  float hatch = step(0.5, fract((uv.x * ratio + uv.y) * 160.0)) * step(tone(uv), 0.45);
  vec3 paper_ = vec3(0.96, 0.95, 0.9) - noise(square(uv) * 300.0) * 0.04;
  vec3 pencil = paper_ - vec3(0.65) * clamp(edge * 7.0 + hatch * 0.35, 0.0, 1.0);
  vec3 col = progress < 0.35 ? mix(getFromColor(uv).rgb, paper_, smoothstep(0.0, 0.35, progress))
    : mix(paper_, pencil, smoothstep(0.35, 0.6, progress));
  return vec4(mix(col, getToColor(uv).rgb, smoothstep(0.65, 1.0, progress)), 1.0);
}` },
  {
    id: 'scratch-off', label: 'Scratch off', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float cover = 0.0;
  for (int i = 0; i < 9; i++) {
    float t = clamp(progress * 1.5 - float(i) / 9.0 * 0.5, 0.0, 1.0);
    float y = (float(i) + 0.5) / 9.0 - 0.5 + 0.04 * sin(q.x * 3.0 + float(i));
    float x = mix(-0.6, 0.6, t) * ratio;
    float stroke = fill(abs(q.y - y) - 0.07 - 0.02 * noise(vec2(q.x * 20.0, float(i))), 0.01) * step(q.x, x);
    cover = max(cover, stroke);
  }
  vec3 foil = vec3(0.72, 0.72, 0.75) + 0.08 * noise(q * 80.0);
  vec3 under = mix(getFromColor(uv).rgb, foil, smoothstep(0.0, 0.15, progress));
  return vec4(mix(under, getToColor(uv).rgb, max(cover, smoothstep(0.9, 1.0, progress))), 1.0);
}` },
  {
    id: 'envelope', label: 'Envelope', family: 'paper', glsl: `
vec4 transition(vec2 uv) {
  float close = 0.5 * bump(progress);
  vec2 e = vec2(1.0 - abs(uv.y - 0.5) * 2.0, 1.0 - abs(uv.x - 0.5) * 2.0);
  // Four triangular flaps on the four edges; closed, they tile the frame.
  float flap = max(max(step(uv.x, close * e.x), step(1.0 - uv.x, close * e.x)), max(step(uv.y, close * e.y), step(1.0 - uv.y, close * e.y)));
  float shade = abs(uv.x - 0.5) > abs(uv.y - 0.5) ? 0.9 : 1.0;
  vec3 pic = progress < 0.5 ? getFromColor(uv).rgb : getToColor(uv).rgb;
  return vec4(mix(pic, vec3(0.92, 0.88, 0.8) * shade, flap), 1.0);
}` },
  {
    id: 'letterbox-blink', label: 'Letterbox blink', family: 'paper', glsl: `
// Cinema bars ease in, then close to a slit and reopen within the middle quarter of the run. The cut is a soft wipe
// along the slit, so the picture never goes fully black; the bars are lit at their inner edge and shade the picture.
vec4 transition(vec2 uv) {
  float b = min(progress, 1.0 - progress);
  float bar = 0.13 * smoothstep(0.0, 0.3, b) + 0.31 * smoothstep(0.37, 0.5, b);
  float d = abs(uv.y - 0.5) - (0.5 - bar);
  float wipe = smoothstep(0.37, 0.63, progress) * 1.3 - 0.15;
  vec3 pic = mix(getFromColor(uv).rgb, getToColor(uv).rgb, 1.0 - smoothstep(wipe - 0.06, wipe + 0.06, uv.x));
  float lit = smoothstep(0.0, 0.05, bar);
  pic *= 1.0 - 0.4 * lit * exp(-max(-d, 0.0) * 40.0);
  vec3 velvet = vec3(0.035) * (0.85 + 0.3 * noise(square(uv) * 30.0)) + vec3(0.25) * lit * exp(-(d - 0.004) * (d - 0.004) / 0.000009);
  return vec4(mix(pic, velvet, fill(-d, 0.0)), 1.0);
}` },
  {
    id: 'leader-jump', label: 'Leader jump', family: 'paper', glsl: `
// A film splice. Grain, dust, scratches, flicker and gate weave build up on the outgoing picture; the strip jumps
// through a few frames of countdown leader, split by black frame lines, and settles on the incoming picture; then the
// wear fades out. The wear changes 24 times a run, like frames of film.
vec3 card(vec2 f, float spin) {
  vec2 q = square(f);
  float a = atan(q.x, -q.y) / (2.0 * PI) + 0.5;
  vec3 col = mix(vec3(0.5), vec3(0.78), fill(a - spin, 0.0)) * (1.0 - 0.6 * dot(q, q));
  float rings = fill(abs(length(q) - 0.32) - 0.006, 0.0) + fill(abs(length(q) - 0.4) - 0.006, 0.0) + fill(abs(q.x) - 0.003, 0.0) + fill(abs(q.y) - 0.003, 0.0);
  return mix(col, vec3(0.1), clamp(rings, 0.0, 1.0));
}
vec4 transition(vec2 uv) {
  float wear = smoothstep(0.1, 0.36, progress) * (1.0 - smoothstep(0.62, 0.9, progress));
  float frameNo = floor(progress * 24.0);
  float shift = smoothstep(0.37, 0.44, progress) + smoothstep(0.53, 0.6, progress);
  vec2 p = uv + vec2(0.006 * (hash21(vec2(frameNo, 3.0)) - 0.5) * wear, 0.0);
  float y = p.y + shift * 1.06, index = floor(y / 1.06), local = y - index * 1.06;
  vec2 f = vec2(p.x, local);
  vec3 col = index < 0.5 ? getFromColor(f).rgb : index < 1.5 ? card(f, fract((progress - 0.37) * 8.0)) : getToColor(f).rgb;
  col = mix(col, vec3(0.02), fill(1.0 - local, 0.0));
  vec2 q = square(uv);
  col += (noise(q * 160.0 + frameNo * 31.0) - 0.5) * 0.18 * wear;
  col *= 1.0 + 0.16 * (hash21(vec2(frameNo, 9.0)) - 0.5) * wear - 0.25 * wear * dot(q, q);
  for (int k = 0; k < 3; k++) {
    float x = hash21(vec2(frameNo, float(k) + 20.0)) + 0.003 * sin(uv.y * 20.0 + float(k));
    float on = step(hash21(vec2(frameNo, float(k) + 40.0)), 0.6);
    col += 0.35 * wear * on * fill(abs(uv.x - x) * ratio - 0.0012, 0.0);
  }
  vec2 cell = floor(q * 9.0), speck = hash22(cell + frameNo * 13.0);
  float dust = fill(length(q * 9.0 - cell - hash22(cell + frameNo * 7.0)) / 9.0 - 0.004 - 0.006 * speck.y, 0.0);
  col *= 1.0 - 0.8 * wear * step(0.9, speck.x) * dust;
  float splice = (progress - 0.6) / 0.015;
  return vec4(col + 0.3 * exp(-splice * splice), 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
