// Half floats, because the alternative is eight bits of altitude and terraced
// hills. RGBA16F is filterable in WebGL2, which is every browser with WebXR.
const f32 = new Float32Array(1);
const i32 = new Int32Array(f32.buffer);

export function toHalf(v) {
  f32[0] = v;
  const x = i32[0];
  let bits = (x >> 16) & 0x8000;
  const e = (x >> 23) & 0xff;
  let m = (x >> 12) & 0x07ff;
  if (e < 103) return bits;
  if (e > 142) return bits | 0x7c00 | ((e === 255 ? 0 : 1) && (x & 0x007fffff));
  if (e < 113) {
    m |= 0x0800;
    return bits + (m >> (114 - e)) + ((m >> (113 - e)) & 1);
  }
  bits |= ((e - 112) << 10) | (m >> 1);
  return bits + (m & 1);
}
