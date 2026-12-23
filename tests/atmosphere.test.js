import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { AIR } from '../src/air.js';
import {
  TIMES, WEATHERS, conditions, createDaylight, moonAt, sunAt, timeKey, weatherKey, weatherMix,
} from '../src/daylight.js';
import { setField } from '../src/field.js';
import { flatWorld } from '../src/regions.js';
import { createGrass, GRASS_LIFT } from '../src/grass.js';
import { createMeadow } from '../src/meadow.js';
import { terrainGeometry, TERRAIN_STEP } from '../src/terrain.js';

const finite = () => {
  for (const [name, u] of Object.entries(AIR)) {
    const v = u.value;
    const parts = typeof v === 'number' ? [v] : v?.isColor ? [v.r, v.g, v.b] : v?.toArray ? v.toArray() : [];
    assert.ok(parts.every(Number.isFinite), name);
  }
};

test('names from maps and links resolve, and nonsense falls back', () => {
  for (const [name, key] of [['sunset', 'dusk'], ['Midnight', 'night-new'], ['cycle', 'cycle'], ['?', 'day'], [null, 'day']]) assert.equal(timeKey(name), key);
  for (const [name, key] of [['heavy', 'downpour'], ['thunder', 'storm'], ['cycle', 'cycle'], ['?', 'clear'], ['', 'clear']]) assert.equal(weatherKey(name), key);
});

test('every hour in every weather gives finite light', () => {
  for (const time of Object.keys(TIMES)) for (const weather of Object.keys(WEATHERS)) {
    createDaylight(conditions(time, weather, 1));
    finite();
    assert.ok(AIR.uKey.value.y > 0, 'light never comes from underground');
    assert.ok(Math.abs(AIR.uKey.value.length() - 1) < 1e-6);
  }
});

test('the sun and moon move without jumping, right round the clock', () => {
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (const at of [sunAt]) for (let h = 0; h < 24; h += 0.05) {
    assert.ok(at(h, a).distanceTo(at((h + 0.05) % 24, b)) < 0.05, `hour ${h.toFixed(2)}`);
  }
  assert.ok(sunAt(12.5, a).y > 0.7 && sunAt(0, a).y < 0 && moonAt(0, b).y > 0.3);
});

test('the light is out at the moment it passes from sun to moon', () => {
  const day = createDaylight(conditions('dusk', 'clear', 1));
  day.setTime('night-full');
  let before = AIR.uKey.value.clone(), swaps = 0;
  for (let i = 0; i < 2000; i++) {
    day.update(1 / 60);
    if (AIR.uKey.value.distanceTo(before) > 0.2) {
      swaps++;
      assert.ok(AIR.uKeyCol.value.g < 0.03, `swapped at brightness ${AIR.uKeyCol.value.g}`);
    }
    before = AIR.uKey.value.clone();
  }
  assert.equal(swaps, 1);
  assert.ok(Math.abs(day.hour - TIMES['night-full'].hour) < 0.01);
});

test('asking for an earlier hour goes on through the night to reach it', () => {
  const day = createDaylight(conditions('dusk', 'clear', 1));
  day.setTime('dawn');
  let last = day.hour, travelled = 0;
  for (let i = 0; i < 3000; i++) {
    day.update(1 / 60);
    const step = (day.hour - last + 24) % 24;
    assert.ok(step < 0.5);
    travelled += step; last = day.hour;
  }
  assert.ok(Math.abs(travelled - (TIMES.dawn.hour + 24 - TIMES.dusk.hour)) < 0.05);
});

test('half a fog is still foggy', () => {
  assert.deepEqual(weatherMix('fog', 0), weatherMix('clear', 1));
  assert.ok(1 / weatherMix('fog', 0.5).thick < 230);
});

test('ground rings meet exactly: every rim vertex lands on the ring outside it', () => {
  const g = terrainGeometry(), p = g.attributes.position, lod = g.attributes.aLod;
  const vertices = new Set(), rims = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), step = lod.getX(i), r = Math.max(Math.abs(x), Math.abs(z));
    assert.ok(Math.abs(x % step) === 0 && Math.abs(z % step) === 0);
    vertices.add(`${step}:${x},${z}`);
    if (r === step * 32 && step < 20) rims.push([x, z, step]);
    // still untouched where the next ring in hands over to it, wherever in a
    // step you happen to be
    if (step > 2.5 && r === step * 16) assert.ok(r + TERRAIN_STEP / 2 <= lod.getY(i));
    if (step < 20 && r === step * 32) assert.ok(r - TERRAIN_STEP / 2 >= lod.getZ(i));
  }
  assert.ok(rims.length > 300);
  const down = (v, s) => Math.floor(v / (2 * s)) * 2 * s;
  for (const [x, z, s] of rims) assert.ok(vertices.has(`${2 * s}:${down(x, s)},${down(z, s)}`), `${x},${z}`);
  assert.ok(g.index.count / 3 < 30000);
});

test('grass is only drawn where you can see it, where it grows, and near the ground', () => {
  setField(flatWorld());
  const grass = createGrass(createMeadow()), eye = new THREE.Vector3(0, 8, 0);
  const cam = new THREE.PerspectiveCamera(72, 16 / 9, 0.1, 1000);
  const look = (yaw) => {
    cam.position.copy(eye); cam.rotation.set(0, yaw, 0); cam.updateMatrixWorld(true);
    const m = new THREE.Matrix4().copy(cam.matrixWorld).invert().premultiply(cam.projectionMatrix);
    return new THREE.Frustum().setFromProjectionMatrix(m);
  };
  const patches = () => grass.layers.reduce((n, l) => n + l.geometry.instanceCount, 0);
  const everywhere = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));
  grass.cull(eye, everywhere, 1);
  const all = patches(), blades = grass.blades();
  grass.cull(eye, look(0), 1);
  assert.ok(patches() > 0 && patches() < all * 0.6, `${patches()} of ${all}`);
  // nothing well behind you is among them, and the nearest come first
  for (const l of grass.layers) {
    let last = -1;
    for (let i = 0; i < l.geometry.instanceCount; i++) {
      const x = l.aPatch.array[i * 3] + l.size / 2, z = l.aPatch.array[i * 3 + 1] + l.size / 2;
      assert.ok(z < l.size * 2);
      assert.ok(Math.hypot(x, z) >= last - 1e-3); last = Math.hypot(x, z);
    }
  }
  grass.setDensity(0.5); grass.cull(eye, everywhere, 1);
  assert.ok(Math.abs(grass.blades() / blades - 0.5) < 0.02);
  grass.cull(eye, everywhere, GRASS_LIFT + 5);
  assert.equal(grass.mesh.visible, false);

  const lake = flatWorld(), sample = lake.sample.bind(lake);
  lake.sample = (x, z, out) => { const f = sample(x, z, out); f[7] = 1; return f; };
  setField(lake);
  const wet = createGrass(createMeadow());
  wet.cull(eye, everywhere, 1);
  assert.equal(wet.blades(), 0);
});
