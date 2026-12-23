import * as THREE from 'three';
import { GLSL_FIELD, fieldUniforms, fieldAt, heightOf } from './field.js';
import { GLSL_MEADOW } from './meadow.js';
import { GLSL_AIR, GLSL_GUST, airUniforms } from './air.js';
import { GLSL_TURF } from './terrain.js';
import { GRASS_R } from './config.js';

// Grass is planted in square patches nailed to the world, in three weights: a
// thicket of full blades underfoot, simpler ones past that, and single slivers
// out to where the ground takes over. Each frame picks the patches that are in
// front of you and have anything growing in them, nearest first, and only those
// are drawn. Most of a field is behind you.
//
// Every patch of a weight is the same few hundred blades, turned and mirrored by
// a hash of where it stands, with their height and colour read off the world.
const WEIGHTS = [
  { size: 3,  inner: 0,  reach: 15,      density: 56,  segs: 3, width: 0.0170 },
  { size: 6,  inner: 11, reach: 40,      density: 15,  segs: 2, width: 0.030 },
  { size: 12, inner: 32, reach: GRASS_R, density: 3.6, segs: 1, width: 0.072 },
];
export const GRASS_LIFT = 27;          // metres up, where the last blade lies down

function patchGeometry({ size, density, segs, width }) {
  const count = Math.round(size * size * density), verts = segs * 2 + 1;
  const pos = new Float32Array(count * verts * 3), root = new Float32Array(count * verts * 4);
  const idx = [];
  // Jittered off a grid, then shuffled: even cover, and cutting the draw short
  // thins the patch all over instead of clearing one corner of it.
  const side = Math.ceil(Math.sqrt(count)), cells = [];
  for (let i = 0; i < side * side; i++) cells.push(i);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  for (let b = 0, v = 0; b < count; b++) {
    const x = (cells[b] % side + Math.random()) / side * size;
    const z = (Math.floor(cells[b] / side) + Math.random()) / side * size;
    const turn = Math.random(), tall = Math.random(), first = v;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs, tip = i === segs, w = tip ? 0 : width * Math.pow(1 - t, 0.7);
      for (const s of tip ? [0] : [-1, 1]) {
        pos.set([s * w, t, s], v * 3);
        root.set([x, z, turn, tall], v * 4);
        v++;
      }
      if (i < segs) {
        const a = first + i * 2;
        if (i + 1 < segs) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        else idx.push(a, a + 1, a + 2);
      }
    }
  }
  return { pos, root, idx, perBlade: (segs * 2 - 1) * 3, count };
}

export function createGrass(meadow) {
  const group = new THREE.Group();
  const eye = { value: new THREE.Vector3() }, vel = { value: new THREE.Vector3() };
  const force = { value: 0 };

  const vertexShader = GLSL_AIR + GLSL_GUST + GLSL_FIELD + GLSL_MEADOW + GLSL_TURF + `
    attribute vec4 aRoot; attribute vec3 aPatch;
    uniform vec3 uEye, uVel, uReach; uniform float uForce;
    varying vec3 vCol;
    void main(){
      // turned and mirrored, but always filling the same square
      vec2 q = aRoot.xy;
      if (aPatch.z >= 4.0) q = q.yx;
      if (mod(aPatch.z, 4.0) >= 2.0) q.x = uReach.z - q.x;
      if (mod(aPatch.z, 2.0) >= 1.0) q.y = uReach.z - q.y;
      vec2 base = aPatch.xy + q;
      float r1 = aRoot.z, r2 = aRoot.w;
      float r3 = fract(r1*7.31 + r2*3.77 + aPatch.z*0.137);

      float dist = length(base - uEye.xz);
      float edge = (1.0 - smoothstep(uReach.y*0.74, uReach.y, dist))
                 * (uReach.x > 0.0 ? smoothstep(uReach.x*0.72, uReach.x*1.1, dist) : 1.0);

      // one pair of lookups, for the ground height and for what grows on it
      vec4 f = fieldA(base), b = fieldB(base);
      float gh = heightOf(f, b.a, base);
      vec3 lw = b.rgb / max(b.r + b.g + b.b, 1e-3);
      vec4 land = texture2D(uNoise, base*0.0173 + 0.4);
      // a meadow, then: on snow and on sand, a tussock here and there
      float clump = smoothstep(0.60, 0.74, land.g);
      float cover = lw.x + lw.z*0.42*clump*step(0.55 + uGround.y*0.25, r3) + lw.y*0.60*clump*step(0.90, r3);
      cover *= 1.0 - clamp(b.a*2.4, 0.0, 1.0);
      cover *= smoothstep(-16.0, 1.0, f.z);     // it gives out before the ground does

      // Climb, and a blade is thinner than the pixel it lands in. The field lies
      // down as you go up, and the shading on the ground carries it from there.
      float alt = max(uEye.y - gh, 0.0);
      float lift = 1.0 - smoothstep(9.0, ${GRASS_LIFT.toFixed(1)}, alt);

      float tuft = land.g;
      float clearing = flowerClearing(base);
      float H = (0.34 + r2*0.46) * mix(0.55, 1.45, tuft)
              * mix(1.0, 0.30, clearing) * edge * cover * lift * (1.0 - uGround.y*0.30);
      if (H < 0.012) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); return; }

      // you part what is right in front of your face
      H *= mix(0.40, 1.0, smoothstep(0.30, 1.3, distance(vec3(base.x, gh + 0.4, base.y), uEye)));

      float t = position.y;
      float ry = r1*6.2832, cs = cos(ry), sn = sin(ry);
      // the same argument sideways: hold a pixel's width with distance
      float wide = position.x*(1.0 + max(dist - uReach.y*0.5, 0.0)*0.022);

      // the gusts everything else leans in, and your own
      float gust = gustAt(base)*uGust.y;
      float flutter = sin(uTime*(2.6 + r3*1.4) + dot(base, uWind)*0.9 + r1*6.0);
      vec2 bend = uWind*(0.20 + gust*0.72 + flutter*(0.030 + gust*0.055));
      bend += vec2(-uWind.y, uWind.x)*sin(uTime*0.8 + r3*6.0 + base.x*0.3)*0.06;
      vec2 d = base - uEye.xz;
      float dl = max(length(d), 0.001);
      float mine = exp(-dl*0.12 - alt*0.20)*(0.55 + uForce*1.9);
      bend += (d/dl)*mine*1.35 + uVel.xz*mine*0.075;
      bend *= 1.0 - uGround.x*0.18;                // wet grass is heavy
      float bl = length(bend);
      bend *= min(bl, 1.35)/max(bl, 0.0001);
      bend += vec2(cs, sn)*(0.10 + r3*0.34);       // and each has its own curl

      // Bent along an arc, so a blade keeps its length however hard it blows.
      float angle = max(length(bend), 0.001);
      float ca = cos(t*angle), sa = sin(t*angle);
      vec3 w = vec3(base.x, gh, base.y);
      w.xz += bend/angle*H*(1.0 - ca)/angle + vec2(cs, sn)*wide;
      w.y += H*sa/angle;

      /* ---- light ---- */
      vec3 view = normalize(cameraPosition - w);
      // The two edges face a little apart, which rounds a flat blade.
      vec3 across = vec3(cs, 0.0, sn);
      vec3 n = normalize(vec3(-sn, 0.0, cs)*sign(dot(vec2(-sn, cs), view.xz) + 0.001)
             + across*position.z*0.55 + vec3(0.0, 0.55 + sa*0.7, 0.0));
      vec3 root3 = vec3(base.x, gh + H*0.6, base.y);
      float shade = cloudShade(base)*shadowTap(root3 + uKey*0.15);

      vec3 soil = turf(base, land.g);
      vec3 tip = soil*2.1 + vec3(0.030,0.050,0.004)*(0.4 + r2);
      tip = mix(tip, vec3(0.30,0.25,0.095), smoothstep(0.80, 1.0, r3 + land.r*0.12)*0.75);
      vec3 dark = soil*0.55;
      dark = mix(dark, vec3(0.22,0.15,0.07), lw.y); tip = mix(tip, vec3(0.50,0.37,0.17), lw.y);
      dark = mix(dark, vec3(0.26,0.29,0.29), lw.z); tip = mix(tip, vec3(0.40,0.39,0.30), lw.z);
      // snow settles on the ends of it
      tip = mix(tip, vec3(0.70,0.76,0.84), uGround.y*smoothstep(0.05, 0.8, t)*0.92);
      dark = mix(dark, vec3(0.42,0.47,0.52), uGround.y*0.55);
      vec3 albedo = mix(dark, tip, t*t*0.45 + t*0.55)*(1.0 - uGround.x*0.20);

      float open = mix(mix(0.40, 0.62, max(uGround.y, 1.0 - lw.x)), 1.0, t);              // light has to get down there
      float lam = max(dot(n, uKey)*0.65 + 0.35, 0.0);
      float back = pow(max(dot(-view, uKey), 0.0), 4.0);
      vec3 c = albedo*(uKeyCol*lam*shade*open + ambient(n)*open);
      // sun through a blade is greener and brighter than sun off one
      c += tip*vec3(1.05,1.20,0.35)*uKeyCol*shade*back*t*t*(1.5 - uGround.y);
      // a gust turns the blades over and their backs shine
      float shine = pow(max(dot(n, normalize(view + uKey)), 0.0), 18.0);
      c += (uKeyCol*shade*(0.035 + shine*0.16) + uAmbSky*0.030)*gust*t*(1.0 + uGround.x*1.4);

      // Far ones, and ones lying down, give their contrast up to the ground they
      // are about to join.
      c = mix(c, soil*1.35*(uKeyCol*0.62*shade + uAmbSky), max(smoothstep(uReach.y*0.45, uReach.y, dist)*step(30.0, uReach.x)*0.65, (1.0 - lift)*lw.x));
      vCol = grade(mix(c, airColour(-view), airAmount(w)));
      gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
    }`;

  const layers = WEIGHTS.map((weight, l) => {
    const patch = patchGeometry(weight), { size, reach, inner } = weight;
    const across = Math.ceil(reach / size) + 1, most = (across * 2 + 1) ** 2;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(patch.pos, 3));
    geometry.setAttribute('aRoot', new THREE.BufferAttribute(patch.root, 4));
    geometry.setIndex(patch.idx);
    const aPatch = new THREE.InstancedBufferAttribute(new Float32Array(most * 3), 3);
    aPatch.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aPatch', aPatch);
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide, vertexShader,
      uniforms: airUniforms(Object.assign({
        uEye: eye, uVel: vel, uForce: force,
        uReach: { value: new THREE.Vector3(inner, reach, size) },
      }, fieldUniforms(), meadow.uniforms)),
      // Everything was decided at the vertices. Grass is most of the pixels on
      // the screen, several deep, and this is all each of them costs.
      fragmentShader: 'varying vec3 vCol; void main(){ gl_FragColor = vec4(vCol, 1.0); }',
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = l;        // near to far, so near hides far
    group.add(mesh);
    return { size, reach, inner, across, patch, geometry, mesh, aPatch, known: new Map(), order: [] };
  });

  // What a patch stands on: the height of its middle, or NaN if nothing grows.
  function look(layer, i, j) {
    const key = (i + 32768) * 65536 + (j + 32768);
    let y = layer.known.get(key);
    if (y !== undefined) return y;
    const s = layer.size;
    let grows = false, middle = 0;
    for (const [u, v] of [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]]) {
      const x = (i + u) * s, z = (j + v) * s, f = fieldAt(x, z);
      if (u === 0.5) middle = heightOf(f, x, z);
      if (f[2] > -16 && f[7] < 0.42 && f[4] + f[5] * 0.4 + f[6] > 0.02) grows = true;
    }
    y = grows ? middle : NaN;
    if (layer.known.size > 20000) layer.known.clear();
    layer.known.set(key, y);
    return y;
  }

  const ball = new THREE.Sphere();
  const nearest = (a, b) => a.d - b.d;
  let drawn = 0;

  // frustum: what can be seen, in the headset by either eye.
  function cull(at, frustum, altitude) {
    drawn = 0;
    group.visible = altitude < GRASS_LIFT + 4;
    if (!group.visible) return;
    for (const L of layers) {
      const { size, across, order } = L, half = size / 2, rad = size * 0.71;
      const ci = Math.floor(at.x / size), cj = Math.floor(at.z / size);
      let n = 0;
      for (let i = ci - across; i <= ci + across; i++) for (let j = cj - across; j <= cj + across; j++) {
        const x = i * size + half, z = j * size + half, d = Math.hypot(x - at.x, z - at.z);
        if (d - rad > L.reach || d + rad < L.inner * 0.72) continue;
        const y = look(L, i, j);
        if (y !== y) continue;
        ball.center.set(x, y + 0.5, z);
        ball.radius = rad + 1.2 + size * 0.12;     // room for the slope, and for a gale
        if (!frustum.intersectsSphere(ball)) continue;
        const o = order[n] || (order[n] = { d: 0, x: 0, z: 0, turn: 0 });
        o.d = d; o.x = i * size; o.z = j * size;
        o.turn = ((Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) >>> 5) & 7;
        n++;
      }
      order.length = n;
      order.sort(nearest);
      for (let k = 0; k < n; k++) {
        L.aPatch.array[k * 3] = order[k].x;
        L.aPatch.array[k * 3 + 1] = order[k].z;
        L.aPatch.array[k * 3 + 2] = order[k].turn;
      }
      L.aPatch.updateRange.count = n * 3;
      L.aPatch.needsUpdate = n > 0;
      L.geometry.instanceCount = n;
      L.mesh.visible = n > 0;
      drawn += n * L.geometry.drawRange.count / L.patch.perBlade;
    }
  }

  // 0..1 of the blades. They were shuffled, so fewer means airier, not barer.
  function setDensity(share) {
    for (const L of layers) {
      L.geometry.setDrawRange(0, Math.max(1, Math.round(L.patch.count * Math.min(1, share))) * L.patch.perBlade);
    }
  }
  setDensity(1);

  return {
    mesh: group, layers, cull, setDensity, blades: () => drawn,
    update(camPos, velocity, f) { eye.value.copy(camPos); vel.value.copy(velocity); force.value = f; },
  };
}
