/**
 * GLSL shared by every runner transition. An entry defines `vec4 transition(vec2 uv)` and may use:
 *   progress  0 at the first overlap frame (the outgoing picture), 1 at the incoming picture; already on the export frame grid
 *   ratio     canvas width / height;  px  one output pixel in uv height units, for anti-aliasing only
 *   getFromColor(uv), getToColor(uv)  the two pictures, uv origin top-left, clamped at the frame edge
 *   posterize(c, levels)  colour steps that preview and export round alike
 * Sizes are in uv or square units (`square(uv)`), never in pixels, and noise comes from the integer hash: that is what
 * makes a small preview, a 4K export and software GL draw the same picture. The runner returns the exact pictures at
 * progress 0 and 1 and clamps the result to the displayable range, as the preview canvas does.
 */
export const glslLibrary = `
const float PI = 3.14159265358979;
float bump(float p) { return sin(PI * clamp(p, 0.0, 1.0)); }
float sq(float x) { return x * x; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec2 square(vec2 uv) { return (uv - 0.5) * vec2(ratio, 1.0); }
vec2 unsquare(vec2 q) { return q / vec2(ratio, 1.0) + 0.5; }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float fill(float d, float soft) { return 1.0 - smoothstep(-soft - px, soft + px, d); }
// Rounds to the given number of levels, each step soft over about eight 8-bit levels: with hard steps the rounding
// of an 8-bit picture would flip pixels to the next step, so preview and export would differ there by a whole step.
vec3 posterize(vec3 c, float levels) {
  float n = max(levels - 1.0, 1.0), e = min(4.0 * n / 255.0, 0.5);
  vec3 x = c * n, i = floor(x);
  return (i + smoothstep(vec3(0.5 - e), vec3(0.5 + e), x - i)) / n;
}
uint hashu(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v.x ^ v.y;
}
float hash21(vec2 cell) { return float(hashu(uvec2(ivec2(floor(cell)) + 65536)) & 0xffffffu) / 16777216.0; }
vec2 hash22(vec2 cell) { return vec2(hash21(cell), hash21(cell + vec2(57.0, 113.0))); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), u.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) { sum += amp * noise(p); p = p * 2.03 + 17.0; amp *= 0.5; }
  return sum;
}
`

export const vertexShader = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2), float((gl_VertexID & 2) << 1)) - 1.0;
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`

const header = `#version 300 es
precision highp float;
precision highp int;
uniform float progress;
uniform float ratio;
uniform float px;
`

/** Preview: two RGBA textures (video frames) placed in the canvas through uv rectangles, as the player fits them. */
const previewSampling = `
uniform sampler2D uFrom;
uniform sampler2D uTo;
uniform vec4 uRectFrom;
uniform vec4 uRectTo;
uniform vec4 uViewport;
out vec4 outColor;
vec4 placed(sampler2D tex, vec4 rect, vec2 uv) {
  vec2 q = rect.xy + clamp(uv, 0.0, 1.0) * rect.zw;
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0, 0.0, 0.0, 1.0);
  return vec4(texture(tex, q).rgb, 1.0);
}
vec4 getFromColor(vec2 uv) { return placed(uFrom, uRectFrom, uv); }
vec4 getToColor(vec2 uv) { return placed(uTo, uRectTo, uv); }
`

// uv from the pixel centre and the viewport, computed as the export pass computes it, so that a floor() or step() at an
// exact pixel centre falls the same way in both (an interpolated varying differs in the last bits).
const previewMain = `
void main() {
  vec2 uv = vec2(gl_FragCoord.x - uViewport.x, uViewport.y + uViewport.w - gl_FragCoord.y) / uViewport.zw;
  vec4 color = progress <= 0.0 ? getFromColor(uv) : progress >= 1.0 ? getToColor(uv) : transition(uv);
  outColor = vec4(clamp(color.rgb, 0.0, 1.0), 1.0);
}
`

/** Limited-range BT.709 between the planes and the RGB an entry sees. */
const planeMath = `
vec3 toRgb(vec3 p) {
  float y = (p.x * 255.0 - 16.0) / 219.0, u = (p.y * 255.0 - 128.0) / 224.0, v = (p.z * 255.0 - 128.0) / 224.0;
  return vec3(y + 1.5748 * v, y - 0.18732 * u - 0.46812 * v, y + 1.8556 * u);
}
vec3 toPlanes(vec3 c) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return vec3(16.0 + 219.0 * y, 128.0 + 224.0 * (c.b - y) / 1.8556, 128.0 + 224.0 * (c.r - y) / 1.5748) / 255.0;
}
`

/**
 * Export, first pass: yuv420p planes of the outgoing picture stacked above the incoming one, already conformed to the
 * canvas by FFmpeg, in; the entry's RGB picture at full size out, as the preview canvas shows it.
 */
const exportSampling = `
uniform highp sampler2D uY;
uniform highp sampler2D uU;
uniform highp sampler2D uV;
uniform vec2 uSize;
out vec4 outColor;
${planeMath}
vec3 planesAt(vec2 uv, float side) {
  vec2 c = uSize * 0.5;
  vec2 l = clamp(uv * uSize, vec2(0.5), uSize - 0.5);
  vec2 k = clamp(uv * c, vec2(0.5), c - 0.5);
  float y = texture(uY, vec2(l.x / uSize.x, (l.y + side * uSize.y) / (2.0 * uSize.y))).r;
  vec2 ck = vec2(k.x / c.x, (k.y + side * c.y) / (2.0 * c.y));
  return vec3(y, texture(uU, ck).r, texture(uV, ck).r);
}
vec4 getFromColor(vec2 uv) { return vec4(toRgb(planesAt(uv, 0.0)), 1.0); }
vec4 getToColor(vec2 uv) { return vec4(toRgb(planesAt(uv, 1.0)), 1.0); }
`

const exportMain = `
void main() { outColor = vec4(clamp(transition(gl_FragCoord.xy / uSize).rgb, 0.0, 1.0), 1.0); }
`

/**
 * Export, second pass: the RGB picture to NV12, packed four bytes per RGBA8 texel: rows 0..H-1 hold luma, rows
 * H..3H/2-1 interleaved chroma, each the mean of its 2x2 block as an RGB-to-yuv420p conversion makes it (one sample
 * per block would alias fine patterns into colour fringes). At progress 0 and 1 the bytes are copied unconverted, so
 * the first overlap frame equals its source exactly and the first pass is skipped.
 */
export const packShader = `#version 300 es
precision highp float;
precision highp int;
uniform float progress;
uniform highp sampler2D uY;
uniform highp sampler2D uU;
uniform highp sampler2D uV;
uniform highp sampler2D uRgb;
uniform vec2 uSize;
out vec4 outColor;
${planeMath}
vec3 rgbAt(int x, int y) { return texelFetch(uRgb, ivec2(x, y), 0).rgb; }
float lumaAt(int x, int y) {
  int w = int(uSize.x), h = int(uSize.y);
  x = min(x, w - 1);
  if (progress <= 0.0) return texelFetch(uY, ivec2(x, y), 0).r;
  if (progress >= 1.0) return texelFetch(uY, ivec2(x, y + h), 0).r;
  return toPlanes(rgbAt(x, y)).x;
}
vec2 chromaAt(int x, int y) {
  ivec2 c = ivec2(uSize) / 2;
  x = min(x, c.x - 1);
  if (progress <= 0.0) return vec2(texelFetch(uU, ivec2(x, y), 0).r, texelFetch(uV, ivec2(x, y), 0).r);
  if (progress >= 1.0) return vec2(texelFetch(uU, ivec2(x, y + c.y), 0).r, texelFetch(uV, ivec2(x, y + c.y), 0).r);
  vec3 mean = (rgbAt(2 * x, 2 * y) + rgbAt(2 * x + 1, 2 * y) + rgbAt(2 * x, 2 * y + 1) + rgbAt(2 * x + 1, 2 * y + 1)) * 0.25;
  return toPlanes(mean).yz;
}
void main() {
  ivec2 t = ivec2(gl_FragCoord.xy);
  int h = int(uSize.y);
  if (t.y < h) {
    int x = t.x * 4;
    outColor = vec4(lumaAt(x, t.y), lumaAt(x + 1, t.y), lumaAt(x + 2, t.y), lumaAt(x + 3, t.y));
  } else {
    int x = t.x * 2;
    outColor = vec4(chromaAt(x, t.y - h), chromaAt(x + 1, t.y - h));
  }
}
`

export type RunnerMode = 'preview' | 'export'

export function fragmentShader(mode: RunnerMode, transition: string): string {
  return mode === 'preview'
    ? `${header}${previewSampling}${glslLibrary}${transition}${previewMain}`
    : `${header}${exportSampling}${glslLibrary}${transition}${exportMain}`
}
