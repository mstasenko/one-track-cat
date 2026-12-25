import type { RunnerTransition } from './catalog'

export const game = [
  {
    id: 'crt-power', label: 'CRT power', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float t = progress < 0.5 ? progress * 2.0 : 2.0 - progress * 2.0;
  float sy = max(1.0 - smoothstep(0.0, 0.55, t), 0.006);
  float sx = max(1.0 - smoothstep(0.5, 0.95, t), 0.004);
  vec2 c = uv - 0.5;
  vec2 src = c / vec2(sx, sy) + 0.5;
  vec2 g = abs(square(uv)) - vec2(0.5 * sx * ratio, 0.5 * sy);
  float inside = fill(max(g.x, g.y), 0.0);
  vec3 pic = progress < 0.5 ? getFromColor(src).rgb : getToColor(src).rgb;
  vec3 beam = mix(pic * (1.0 + 2.5 * smoothstep(0.3, 0.9, t)), vec3(0.85, 0.95, 1.0), smoothstep(0.45, 1.0, t));
  float halo = exp(-length(max(g, 0.0)) * 22.0) * smoothstep(0.35, 1.0, t);
  return vec4(beam * inside + vec3(0.55, 0.75, 1.0) * halo * (1.0 - inside), 1.0);
}` },
  {
    id: 'level-up', label: 'Level up', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float r = length(q), a = atan(q.y, q.x);
  float ring = exp(-sq((r - progress * 1.2) / 0.025));
  float rays = pow(0.5 + 0.5 * cos(a * 12.0 + progress * 4.0), 8.0) * exp(-r * 2.5) * b;
  vec2 cell = floor(q * 40.0);
  float sparkle = step(0.985, hash21(cell + floor(progress * 12.0))) * b;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(r - progress * 1.2, 0.01));
  return vec4(col + vec3(1.0, 0.85, 0.3) * (ring * 1.2 + rays * 0.9) + vec3(1.0) * sparkle, 1.0);
}` },
  {
    id: 'respawn-scan', label: 'Respawn scan', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float bar = mix(-0.1, 1.1, progress);
  vec2 cell = floor(uv * vec2(32.0 * ratio, 32.0) / 1.7778);
  float built = step(uv.y + 0.08 * hash21(cell), bar);
  float wire = step(uv.y, bar + 0.12) * (1.0 - built);
  vec2 grid = abs(fract(uv * vec2(32.0 * ratio, 32.0) / 1.7778) - 0.5);
  float lines = step(0.44, max(grid.x, grid.y));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, built);
  col = mix(col, vec3(0.1, 0.9, 1.0) * lines + col * 0.3, wire * 0.8);
  float scan = exp(-sq((uv.y - bar) / 0.006)) * 1.2 + exp(-abs(uv.y - bar) * 30.0) * 0.3;
  return vec4(col + vec3(0.2, 0.95, 1.0) * scan * bump(progress), 1.0);
}` },
  {
    id: 'loot-beam', label: 'Loot beam', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float w = sq(smoothstep(0.0, 1.0, progress)) * 0.62 * ratio + 0.004;
  float d = abs(uv.x - 0.5) * ratio - w;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(d, 0.01));
  float glow = exp(-abs(d) * 18.0) * 0.8 + exp(-sq(d / 0.005));
  float rise = 0.6 + 0.4 * noise(vec2(uv.x * 30.0, uv.y * 4.0 + progress * 10.0));
  return vec4(col + vec3(1.0, 0.75, 0.25) * glow * rise * (1.0 - smoothstep(0.85, 1.0, progress)), 1.0);
}` },
  {
    id: 'bar-fill', label: 'Bar fill', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float n = 12.0;
  float segment = floor(uv.x * n);
  float lit = step(segment + 1.0, progress * (n + 1.0));
  float partial = clamp(progress * (n + 1.0) - segment, 0.0, 1.0);
  float bar = step(abs(uv.y - 0.5), 0.035) * step(0.08, fract(uv.x * n));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, lit);
  vec3 bars = mix(vec3(0.15), mix(vec3(0.2, 1.0, 0.4), vec3(1.0, 0.9, 0.2), uv.x), max(lit, step(0.5, partial)));
  return vec4(mix(col, bars, bar * bump(progress) * 1.0), 1.0);
}` },
  {
    id: 'coin-flip', label: 'Coin flip', family: 'game', glsl: `
// The frame is a coin: the outgoing picture on one face, the incoming one on the other, and a reeded gold rim seen
// edge-on at the mid-point; the gold border grows in with the turn. The rim is on the near edge, which is drawn taller. Behind the coin lies a dim, soft blend
// of both pictures (the one not on the face weighs more) with the coin's shadow on it.
vec4 transition(vec2 uv) {
  float a = smoothstep(0.0, 1.0, progress) * PI;
  float c = cos(a), sn = sin(a), side = c >= 0.0 ? 1.0 : -1.0;
  float scale = 1.0 - 0.22 * bump(progress), rim = 0.05 * sn, w = 0.5 * abs(c);
  vec2 p0 = (uv - 0.5) / scale;
  vec2 p = p0 + vec2(0.5 * rim * side, 0.0);
  float u = p.x / max(abs(c), 0.001);
  vec2 f = vec2(u, p.y / (1.0 + 0.3 * sn * u * side));
  float k = smoothstep(0.2, 0.8, progress);
  vec3 back = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 o = rot(PI * 0.5 * float(i) + 0.4) * vec2(0.02, 0.0) / vec2(ratio, 1.0);
    back += mix(getToColor(uv + o).rgb, getFromColor(uv + o).rgb, k);
  }
  back *= 0.1 * (1.0 - 0.5 * dot(uv - 0.5, uv - 0.5));
  back *= 1.0 - 0.55 * (1.0 - smoothstep(0.0, 0.08, max(abs(p0.x) - w - 0.5 * rim, abs(p0.y - 0.04) - 0.5)));
  vec3 pic = c >= 0.0 ? getFromColor(f + 0.5).rgb : getToColor(f + 0.5).rgb;
  float g = (f.x * 0.8 + f.y * 0.4 - 0.6 * c) / 0.12, glint = 0.25 * sn * exp(-g * g);
  vec3 gold = vec3(1.0, 0.78, 0.3);
  float edge = max(abs(f.x) - 0.5, abs(f.y) - 0.5);
  pic = mix(pic * (0.65 + 0.35 * abs(c)), gold * (0.6 + 0.4 * abs(c)), 1.0 - fill(edge + 0.018 * smoothstep(0.0, 0.5, sn), 0.0)) + glint;
  float x = p.x * side - w;
  vec3 reeds = gold * (0.75 + 0.25 * sin(p.y * 220.0)) * (0.55 + 0.45 * sin(PI * clamp(x / max(rim, 0.001), 0.0, 1.0)));
  vec3 col = mix(back, reeds, fill(max(max(-x, x - rim), abs(p.y) - 0.5 * (1.0 + 0.15 * sn)) * scale, 0.0));
  return vec4(mix(col, pic, fill(max(abs(p.x) - w, abs(f.y) - 0.5) * scale, 0.0)), 1.0);
}` },
  {
    id: 'scope', label: 'Scope', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float zoom = 1.0 + 1.5 * bump(progress);
  vec2 src = unsquare(q / zoom);
  vec3 pic = progress < 0.5 ? getFromColor(src).rgb : getToColor(src).rgb;
  float r = mix(1.2, 0.42, bump(progress));
  float lens = fill(length(q) - r, 0.004);
  float cross = (step(abs(q.x), 0.0015) + step(abs(q.y), 0.0015)) * step(length(q), r);
  float ticks = step(abs(fract(q.x * 20.0) - 0.5), 0.06) * step(abs(q.y), 0.012) + step(abs(fract(q.y * 20.0) - 0.5), 0.06) * step(abs(q.x), 0.012);
  vec3 col = pic * lens - (cross + ticks * step(length(q), r)) * 0.8 * bump(progress);
  return vec4(col, 1.0);
}` },
  {
    id: 'replay-rewind', label: 'Replay rewind', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float s = smoothstep(0.0, 1.0, progress);
  float b = bump(progress);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float x = uv.x - s + 1.0 + (float(i) / 8.0 - 0.5) * 0.08 * b;
    sum += x > 1.0 ? getFromColor(vec2(x - 1.0, uv.y)).rgb : getToColor(vec2(x, uv.y)).rgb;
  }
  vec3 col = sum / 8.0;
  float lines = step(0.92, fract(uv.y * 24.0 + progress * 6.0)) * b;
  return vec4(mix(col, col * vec3(0.7, 0.85, 1.15), b) + 0.25 * lines, 1.0);
}` },
  {
    id: 'ping', label: 'Ping', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) - vec2(0.15 * ratio, 0.05);
  float r = length(q);
  float wave = progress * 1.6 * length(vec2(ratio, 1.0));
  float reveal = floor(wave / 0.25) * 0.25;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(r - reveal, 0.01));
  float rings = exp(-sq((fract((r - wave) / 0.25) - 0.5) * 0.25 / 0.01)) * step(r, wave);
  float dot_ = exp(-r * 40.0);
  return vec4(col + vec3(0.3, 1.0, 0.6) * (rings * 0.8 + dot_) * (1.0 - smoothstep(0.85, 1.0, progress)), 1.0);
}` },
  {
    id: 'countdown', label: 'Countdown', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float beat = progress * 3.0;
  float k = min(floor(beat), 2.0);
  float t = beat - k;
  float a = atan(q.x, -q.y) / (2.0 * PI) + 0.5;
  float sweep = step(a, t) * fill(length(q) - 0.38, 0.005) * fill(0.3 - length(q), 0.005);
  float flash = exp(-t * 10.0);
  vec3 pic = mix(getFromColor(uv).rgb, getToColor(uv).rgb, smoothstep(1.8, 2.55, beat));
  return vec4(pic * (1.0 - 0.3 * flash * step(beat, 2.9)) + vec3(1.0, 0.3, 0.2) * sweep * 0.8, 1.0);
}` },
  {
    id: 'warp-gate', label: 'Warp gate', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float r = length(q);
  float gate = smoothstep(0.1, 1.0, progress) * 1.2 * length(vec2(ratio, 1.0)) * 0.5;
  float swirl = atan(q.y, q.x) + r * 8.0 - progress * 12.0;
  float ring = exp(-sq((r - gate) / 0.04)) * (0.6 + 0.4 * cos(swirl * 3.0));
  vec2 src = unsquare(rot(2.0 * (1.0 - progress) * exp(-r * 3.0)) * q);
  vec3 col = mix(getFromColor(uv).rgb, getToColor(src).rgb, fill(r - gate, 0.02));
  return vec4(col + vec3(0.4, 0.5, 1.0) * ring * 1.3 * (1.0 - smoothstep(0.85, 1.0, progress)), 1.0);
}` },
  {
    id: 'fog-of-war', label: 'Fog of war', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  vec2 cell = floor(q * 14.0);
  float dist = length((cell + 0.5) / 14.0);
  float cleared = step(dist + 0.15 * hash21(cell), progress * 1.25 * length(vec2(ratio, 1.0)) * 0.5 + 0.02);
  float fog = (1.0 - cleared) * smoothstep(0.0, 0.35, progress);
  vec3 smoke = vec3(0.12, 0.13, 0.16) * (0.8 + 0.4 * fbm(q * 6.0 + progress));
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, cleared);
  return vec4(mix(col, smoke, fog * 0.9), 1.0);
}` },
  {
    id: 'hazard-stripes', label: 'Hazard stripes', family: 'game', glsl: `
// One hazard tape is laid along a diagonal and later pulled off; a second one sweeps across the frame on the other
// diagonal and the cut runs under its middle, so the incoming picture is laid down behind it. Both tapes wobble like
// cloth and cast a shadow. Tape sizes scale with the shorter frame side (s), so a portrait frame is not mostly tape.
float tape(vec2 q, vec2 dir, float centre, float start, float end, out vec3 colour) {
  float s = min(ratio, 1.0), along = dot(q, dir) / s, wave = sin(along * 11.0 + progress * 14.0);
  float across = (dot(q, vec2(-dir.y, dir.x)) - centre) / s + 0.008 * wave;
  float t = fract((along + across) * 7.0 / 1.4142);
  float black = fill((abs(t - 0.5) - 0.25) * 1.4142 / 7.0 * s, 0.0);
  float sheen = 0.8 + 0.2 * cos(across / 0.11 * PI * 0.5) + 0.06 * wave + 0.25 * exp(-(across + 0.06) * (across + 0.06) / 0.000144);
  colour = mix(vec3(1.0, 0.8, 0.05), vec3(0.06), black) * sheen;
  return fill((abs(across) - 0.11) * s, 0.0) * fill(start - along * s, 0.0) * fill(along * s - end, 0.0);
}
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float s = min(ratio, 1.0), len = length(vec2(ratio, 1.0)), reach = 0.5 * len + 0.15 * s;
  vec2 dA = vec2(ratio, 1.0) / len, dB = vec2(ratio, -1.0) / len, shadow = vec2(0.012, 0.02) * s;
  float startA = reach * (2.0 * smoothstep(0.62, 0.95, progress) - 1.0), endA = reach * (2.0 * smoothstep(0.03, 0.35, progress) - 1.0);
  float span = ratio / len + 0.13 * s, centreB = mix(-span, span, progress);
  vec3 colA, colB, unused;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, fill(dot(q, vec2(-dB.y, dB.x)) - centreB, 0.0));
  col *= 1.0 - 0.45 * tape(q - shadow, dA, 0.0, startA, endA, unused);
  float maskA = tape(q, dA, 0.0, startA, endA, colA);
  col = mix(col, colA, maskA);
  col *= 1.0 - 0.45 * tape(q - shadow, dB, centreB, -9.0, 9.0, unused);
  float maskB = tape(q, dB, centreB, -9.0, 9.0, colB);
  return vec4(mix(col, colB, maskB), 1.0);
}` },
  {
    id: 'dither-wipe', label: 'Dither wipe', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 cell = floor(uv * vec2(60.0 * ratio, 60.0) / 1.7778);
  vec2 m = mod(cell, 4.0);
  // 4x4 Bayer matrix by bit interleaving.
  float bayer = (mod(m.x, 2.0) * 8.0 + mod(m.y, 2.0) * 4.0 + floor(m.x / 2.0) * 2.0 + floor(m.y / 2.0)) / 16.0;
  bayer = fract(bayer * 0.9375 + mod(m.x + m.y, 2.0) * 0.5);
  float ramp = uv.x * 0.7 + 0.15;
  float level = progress * 1.3 - 0.15;
  return vec4(mix(getFromColor(uv).rgb, getToColor(uv).rgb, step(ramp + (bayer - 0.5) * 0.3, level)), 1.0);
}` },
  {
    id: 'voxel-fall', label: 'Voxel fall', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float n = 16.0;
  vec2 grid = vec2(n * ratio, n);
  float column = floor(uv.x * grid.x);
  vec3 col = getToColor(uv).rgb;
  for (int k = 0; k < 4; k++) {
    float row = floor(uv.y * grid.y) - float(k);
    if (row < 0.0) break;
    float start = 0.5 * hash21(vec2(column, row)) + 0.3 * (1.0 - row / n);
    float t = max(progress - start, 0.0);
    float fall = 4.0 * t * t;
    float y = uv.y - fall;
    if (floor(y * grid.y) == row && t < 0.8) { col = getFromColor(vec2(uv.x, y)).rgb * (1.0 - 0.6 * min(t * 2.0, 1.0)); break; }
  }
  return vec4(col, 1.0);
}` },
  {
    id: 'speed-lines', label: 'Speed lines', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  float a = atan(q.y, q.x);
  float lines = step(0.82, hash21(vec2(floor(a * 60.0 / PI), floor(progress * 10.0)))) * smoothstep(0.15, 0.6, length(q));
  float zoom = 1.0 + 0.25 * b;
  vec2 src = unsquare(q / zoom);
  vec3 pic = progress < 0.5 ? getFromColor(src).rgb : getToColor(src).rgb;
  return vec4(mix(pic, vec3(0.02), lines * b), 1.0);
}` },
  {
    id: 'hit-flash', label: 'Hit flash', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv);
  float b = bump(progress);
  vec2 shake = (hash22(vec2(floor(progress * 30.0), 1.0)) - 0.5) * 0.03 * b;
  vec2 p = uv + shake;
  vec2 split = vec2(0.012 * b, 0.0);
  bool late = progress >= 0.5;
  vec3 col = late ? vec3(getToColor(p + split).r, getToColor(p).g, getToColor(p - split).b) : vec3(getFromColor(p + split).r, getFromColor(p).g, getFromColor(p - split).b);
  float vignette = smoothstep(0.25, 0.9, length(q)) * b;
  return vec4(mix(col, vec3(0.55, 0.06, 0.06), vignette * 0.5) + 0.15 * exp(-sq((progress - 0.5) / 0.04)), 1.0);
}` },
  {
    id: 'slot-grid', label: 'Slot grid', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 grid = vec2(8.0, 5.0);
  vec2 cell = min(floor(uv * grid), grid - 1.0);
  float order = cell.y * grid.x + (mod(cell.y, 2.0) < 1.0 ? cell.x : grid.x - 1.0 - cell.x);
  float t = clamp(progress * 1.6 - order / (grid.x * grid.y) * 0.6 - 0.0, 0.0, 1.0);
  float c = cos(t * PI);
  vec2 local = fract(uv * grid) - 0.5;
  float w = max(abs(c), 0.002);
  bool inside = abs(local.x) < 0.46 * w && abs(local.y) < 0.46;
  vec2 src = (cell + 0.5 + vec2(local.x / w, local.y)) / grid;
  vec3 pic = c > 0.0 ? getFromColor(src).rgb : getToColor(src).rgb;
  float frame_ = step(0.46, max(abs(local.x), abs(local.y))) * bump(progress);
  return vec4(inside ? pic * (0.6 + 0.4 * w) + vec3(0.9, 0.8, 0.3) * 0.25 * bump(t) : vec3(0.08) + 0.5 * frame_, 1.0);
}` },
  {
    id: 'side-scroll', label: 'Side scroll', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float steps = 8.0;
  float s = floor(smoothstep(0.0, 1.0, progress) * steps + 0.5) / steps;
  float x = uv.x + s;
  return vec4(x < 1.0 ? getFromColor(vec2(x, uv.y)).rgb : getToColor(vec2(x - 1.0, uv.y)).rgb, 1.0);
}` },
  {
    id: 'shield-hex', label: 'Shield hex', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 p = square(uv) * 12.0;
  vec2 s = vec2(1.0, 1.7320508);
  vec4 h = floor(vec4(p, p - vec2(0.5, 0.8660254)) / s.xyxy) + 0.5;
  vec2 a = p - h.xy * s, b = p - (h.zw + 0.5) * s;
  vec2 local = dot(a, a) < dot(b, b) ? a : b;
  vec2 cell = (dot(a, a) < dot(b, b) ? h.xy : h.zw + 0.5) * s / 12.0;
  float edge = max(abs(local.x), dot(abs(local), vec2(0.5, 0.8660254)));
  float wave = exp(-sq((length(cell) - progress * 1.3) / 0.12));
  float lines = smoothstep(0.42, 0.5, edge) * (0.25 + wave) * bump(progress) * 1.5;
  vec3 col = mix(getFromColor(uv).rgb, getToColor(uv).rgb, smoothstep(-0.05, 0.05, progress * 1.3 - length(cell)));
  return vec4(col + vec3(0.3, 0.7, 1.0) * lines, 1.0);
}` },
  {
    id: 'lag-snap', label: 'Lag snap', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  float t = progress;
  float band = floor(uv.y * 6.0);
  float rubber = sin(t * PI * 4.0) * exp(-t * 3.0) * 0.08 * (1.0 + hash21(vec2(band, 2.0)));
  vec2 p = vec2(uv.x + rubber, uv.y);
  float snap = step(0.62, t);
  vec3 col = mix(getFromColor(p).rgb, getToColor(p).rgb, snap);
  float freeze = step(0.45, t) * step(t, 0.62);
  return vec4(mix(col, posterize(col, 7.0), freeze), 1.0);
}` },
  {
    id: 'glass-impact', label: 'Glass impact', family: 'game', glsl: `
vec4 transition(vec2 uv) {
  vec2 q = square(uv) - vec2(0.12 * ratio, -0.08);
  float a = atan(q.y, q.x), r = length(q);
  float spoke = floor((a + PI) / (2.0 * PI) * 14.0);
  float ring = floor(r * 6.0 + hash21(vec2(spoke, 1.0)) * 0.8);
  vec2 id = vec2(spoke, ring);
  float crackA = abs(fract((a + PI) / (2.0 * PI) * 14.0) - 0.5);
  float crackR = abs(fract(r * 6.0 + hash21(vec2(spoke, 1.0)) * 0.8) - 0.5);
  float spread = smoothstep(0.0, 0.3, progress) * 2.0;
  float cracks = (step(0.47, crackA) + step(0.47, crackR)) * step(r, spread);
  float fall = clamp((progress - 0.35 - 0.4 * hash21(id)) / 0.25, 0.0, 1.0);
  vec2 drop = vec2(0.0, fall * fall * 1.2);
  vec3 pane = getFromColor(uv - drop).rgb * (1.0 - 0.3 * fall);
  vec3 col = fall >= 1.0 ? getToColor(uv).rgb : pane + 0.6 * cracks * (1.0 - fall);
  return vec4(col, 1.0);
}` }
] as const satisfies readonly RunnerTransition[]
