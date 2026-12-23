// Shadows from the sun, or the moon.
//
// Trees, rocks and hills do not move, and the sun barely does, so there is no
// reason to draw the map every frame. It is drawn when you have flown far enough
// to need a different piece of it, or when the light has turned — about once a
// second at full tilt — and read the rest of the time. Sway is left out of it.

import * as THREE from 'three';
import { AIR } from './air.js';

const REACH = 105;            // metres either side of you that shadows cover
const DEPTH = 260;
const STRAY = 12;             // how far you may drift before it is redrawn
const TURN = Math.cos(0.35 * Math.PI / 180);

export function createShadow(renderer, size) {
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-REACH, REACH, REACH, -REACH, 0, DEPTH * 2);
  const target = new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, stencilBuffer: false,
  });
  target.texture.generateMipmaps = false;
  target.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  target.depthTexture.minFilter = target.depthTexture.magFilter = THREE.NearestFilter;
  AIR.uShadow.value = target.depthTexture;

  const at = new THREE.Vector3(1e9, 0, 0), light = new THREE.Vector3();
  const right = new THREE.Vector3(), up = new THREE.Vector3(), centre = new THREE.Vector3();
  const toUv = new THREE.Matrix4().set(0.5,0,0,0.5, 0,0.5,0,0.5, 0,0,0.5,0.5, 0,0,0,1);
  let stale = true, draws = 0;

  function draw(pos) {
    at.copy(pos); light.copy(AIR.uKey.value); stale = false; draws++;
    right.set(light.z, 0, -light.x).normalize();
    up.crossVectors(light, right);
    // Sit on a whole number of texels in the light's own plane. Otherwise every
    // redraw resamples each edge and the shadows twitch as you fly.
    const texel = 2 * REACH / size;
    const r = pos.dot(right), u = pos.dot(up);
    centre.copy(pos)
      .addScaledVector(right, Math.round(r / texel) * texel - r)
      .addScaledVector(up, Math.round(u / texel) * texel - u);
    cam.up.copy(up);
    cam.position.copy(centre).addScaledVector(light, DEPTH);
    cam.lookAt(centre);
    cam.updateMatrixWorld(true);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    AIR.uShadowM.value.multiplyMatrices(toUv, cam.projectionMatrix).multiply(cam.matrixWorldInverse);

    // In a headset the renderer would swap in the eyes' cameras, so XR has to
    // step aside for this one pass.
    const before = renderer.getRenderTarget(), xr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.setRenderTarget(before);
    renderer.xr.enabled = xr;
  }

  AIR.uShadowP.value.set(size, 0.0011, 0, 0);
  return {
    scene,
    invalidate() { stale = true; },
    // strength is how much of the light is direct: none under an overcast sky,
    // and then there is nothing to draw
    update(pos, strength) {
      AIR.uShadowP.value.z = strength;
      if (strength < 0.02) return;
      if (stale || pos.distanceToSquared(at) > STRAY * STRAY || light.dot(AIR.uKey.value) < TURN) draw(pos);
    },
    draws: () => draws,
  };
}
