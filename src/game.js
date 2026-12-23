import * as THREE from 'three';
import { terrainH, fieldAt, heightOf, hash2 } from './field.js';
import { QUALITY, DESKTOP, SHADOW_SIZE, WIND_DIR, PET_FULL, MAX_DOWN, SINK, DEG } from './config.js';
import { settings } from './settings.js';
import { Turner, approach } from './turning.js';
import { createBoundary, turnRate, pushSpeed, wrapAngle } from './boundary.js';
import { createSky } from './sky.js';
import { createPropWind } from './propwind.js';
import { createTerrain, terrainShadow, TERRAIN_STEP } from './terrain.js';
import { createGrass } from './grass.js';
import { createMeadow } from './meadow.js';
import { createFlowers } from './flowers.js';
import { createFlyingPetals, createCarriedPetals } from './petals.js';
import { createVignette } from './vignette.js';
import { createVrHud } from './vrhud.js';
import { createMinimap } from './minimap.js';
import { createProps } from './props.js';
import { createWeather } from './weather.js';
import { createShadow } from './shadow.js';
import { createDaylight } from './daylight.js';
import { chime, updateWind, updateWeatherSound, thunder } from './audio.js';
import { readXRInput } from './xrinput.js';

function forceOf(n) { return Math.min(1, n / PET_FULL); }
function maxUp(f) { return (2 + f * 36) * DEG; }

export function createGame({ renderer, scene, camera, rig, input, hud, world, conditions }) {
  // The hour and the weather live in uniforms every material shares, so this is
  // the only thing that has to be told when either changes.
  const daylight = createDaylight(conditions);

  const sky = createSky();
  scene.add(sky.mesh);
  const meadow = createMeadow();
  const terrain = createTerrain(meadow);
  scene.add(terrain.mesh);
  const shadow = createShadow(renderer, SHADOW_SIZE);
  const groundShadow = terrainShadow();
  shadow.scene.add(groundShadow);
  const grass = createGrass(meadow);
  scene.add(grass.mesh);
  const flowers = createFlowers(scene, meadow, world.home);
  const flying = createFlyingPetals(scene);
  const carried = createCarriedPetals(scene);
  const vignette = createVignette(camera);
  const vrHud = createVrHud(scene);
  const boundary = createBoundary(world);
  const propWind = createPropWind();
  const propFlow = { turn: 0, amount: 0, x: 0, z: 0 };
  const minimap = createMinimap(world);
  const props = createProps(scene, world, shadow.scene);
  const weather = createWeather(scene);

  const player = {
    pos: new THREE.Vector3(world.home.x, 0, world.home.z),
    yaw: 0.7, pitch: 0,
    petals: 0, force: 0, speed: 9, boost: 0,
  };
  player.pos.y = terrainH(player.pos.x, player.pos.z) + 1.2;

  const turner = new Turner(settings);
  let pitchRate = 0;
  let rigYaw = 0;
  let elapsed = 0;
  let started = false;
  let heading = 0;               // where the wind was pointing last frame

  const camPos = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const headOff = new THREE.Vector3();
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4();
  const yawE = new THREE.Euler(0, 0, 0, 'YXZ');
  const edge = { push: 0, beyond: 0, ix: 0, iz: 0 };

  /* ------------------------------ presentation ---------------------------- */
  let foveationPending = false;
  const held = { time: false, weather: false };   // so a press counts once

  function applyQuality() {
    const q = renderer.xr.isPresenting ? QUALITY[settings.quality] || QUALITY.medium : DESKTOP;
    grass.setDensity(q.grass);
    props.setBudget(q.props, q.far);
    weather.setShare(q.drops, q.motes);
    foveationPending = true;
  }

  // three r128 has no setFoveation, so go at the layer directly. The base layer
  // only appears once the session's render state has been applied, which is a
  // frame or two after sessionstart — hence the retry rather than a one-shot.
  function tryFoveation() {
    if (!foveationPending || !renderer.xr.isPresenting) return;
    const session = renderer.xr.getSession();
    const layer = session && session.renderState && session.renderState.baseLayer;
    if (!layer || !('fixedFoveation' in layer)) return;
    layer.fixedFoveation = (QUALITY[settings.quality] || QUALITY.medium).foveation;
    foveationPending = false;
  }

  function begin() {
    if (started) return;
    started = true;
    hud.show();
  }

  function onSessionStart() {
    turner.reset();
    pitchRate = 0;
    // In the headset the horizon is the headset's; only yaw is ours.
    player.pitch = 0;
    applyQuality();
    begin();
  }

  function onSessionEnd() {
    turner.reset();
    applyQuality();
    foveationPending = false;
  }

  /* -------------------------------- placement ----------------------------- */
  // Put the rig where the *head* lands on the flight position. In a headset the
  // camera carries the XR pose offset, so subtract it (rotated by the rig yaw).
  function placeRig(inXR) {
    if (inXR) {
      yawE.y = rigYaw;
      headOff.copy(camera.position).applyEuler(yawE);
      rig.position.set(
        player.pos.x - headOff.x,
        player.pos.y - headOff.y,
        player.pos.z - headOff.z
      );
    } else {
      rig.position.copy(player.pos);
    }
    rig.updateMatrixWorld(true);
  }

  /* ------------------------------- what is seen --------------------------- */
  // Everything that depends on where you are looking: which grass, trees and
  // rocks are in front of you, and whether the shadows need drawing again.
  function look(altitude) {
    let eye = camera;
    if (renderer.xr.isPresenting) {
      eye = renderer.xr.getCamera(camera);       // spans both eyes
    }
    clip.copy(eye.matrixWorld).invert().premultiply(eye.projectionMatrix);
    frustum.setFromProjectionMatrix(clip);
    grass.cull(camPos, frustum, altitude);
    props.cull(frustum);

    if (props.takeMoved()) shadow.invalidate();
    groundShadow.position.set(Math.round(camPos.x / 2.5) * 2.5, 0, Math.round(camPos.z / 2.5) * 2.5);
    shadow.update(camPos, daylight.shadows);
  }

  /* ---------------------------------- loop -------------------------------- */
  function update(dt) {
    elapsed += dt;
    const inXR = renderer.xr.isPresenting;

    /* ---- the edge of the world ---- */
    // Worked out before the stick is read, off last frame's heading, so the
    // turn-back and your own steering arrive together and add up rather than
    // fighting over the same yaw a frame apart.
    boundary(player.pos.x, player.pos.z, edge);
    let turnBack = 0;
    if (edge.push > 0) {
      const want = Math.atan2(edge.ix, edge.iz);
      const off = wrapAngle(want - heading);
      const most = turnRate(edge.push) * dt;
      turnBack = Math.abs(off) < most ? off : Math.sign(off) * most;
    }

    // Read the current view in both desktop and XR, then lean around trees and boulders.
    // The boundary keeps priority where woodland meets the map edge.
    camera.getWorldDirection(fwd);
    const propHeading = Math.atan2(fwd.x, fwd.z);
    propWind(player.pos, propHeading, player.speed, props.nearbyObstacles(player.pos), dt, propFlow);
    const propWeight = 1 - edge.push;
    turnBack += propFlow.turn * dt * propWeight;

    /* ---- steering ---- */
    if (inXR) {
      tryFoveation();
      const xi = readXRInput(renderer.xr.getSession());
      rigYaw += turner.update(dt, xi.turn) + turnBack;
      player.boost = Math.max(0, xi.boost);
      if (xi.time && !held.time) api.onSkyButton('time');
      if (xi.weather && !held.weather) api.onSkyButton('weather');
      held.time = xi.time; held.weather = xi.weather;
    } else {
      const look = input.takeMouseLook();
      player.yaw += turner.update(dt, input.turn()) + look.yaw + turnBack;
      pitchRate = approach(pitchRate, -input.pitch() * 1.2, settings.ramp, dt);
      player.pitch += pitchRate * dt + look.pitch;
      player.boost = input.boost();
    }

    player.force = forceOf(player.petals);
    const up = maxUp(player.force);

    if (!inXR) {
      player.pitch = Math.max(-MAX_DOWN, Math.min(up, player.pitch));
      camera.rotation.order = 'YXZ';
      camera.rotation.set(player.pitch, player.yaw, 0);
      rig.rotation.y = 0;
      camera.position.set(0, 0, 0);
    } else {
      rig.rotation.y = rigYaw;
    }

    vignette.set(settings.vignette ? Math.max(turner.amount * 0.9, edge.push * 0.6, propFlow.amount * propWeight * 0.7) : 0);

    /* ---- where the wind actually is ---- */
    placeRig(inXR);
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(fwd);

    // clamp the flight pitch to what this much force can push
    const horiz = Math.sqrt(fwd.x * fwd.x + fwd.z * fwd.z);
    let pitch = Math.atan2(fwd.y, Math.max(horiz, 1e-4));
    pitch = Math.max(-MAX_DOWN, Math.min(up, pitch));
    const hy = Math.atan2(fwd.x, fwd.z);
    heading = hy;
    fwd.set(Math.sin(hy) * Math.cos(pitch), Math.sin(pitch), Math.cos(hy) * Math.cos(pitch));

    const base = 9 + player.force * 17;
    const target = base * (1 + player.boost * 0.55);
    player.speed += (target - player.speed) * Math.min(1, dt * 1.6);

    vel.copy(fwd).multiplyScalar(player.speed);
    vel.y -= SINK;
    const horizontalSpeed = Math.hypot(vel.x, vel.z);
    vel.x += propFlow.x * propWeight;
    vel.z += propFlow.z * propWeight;
    const steeredSpeed = Math.hypot(vel.x, vel.z);
    if (steeredSpeed > 0) {
      vel.x *= horizontalSpeed / steeredSpeed;
      vel.z *= horizontalSpeed / steeredSpeed;
    }
    // and the headwind itself, so a nose held stubbornly outward still loses
    if (edge.push > 0) {
      const shove = pushSpeed(edge.push, edge.beyond);
      vel.x += edge.ix * shove;
      vel.z += edge.iz * shove;
    }
    player.pos.addScaledVector(vel, dt);

    /* ---- the ground, and what it is made of ---- */
    // terrainH inline, because the same lookup also says which landscape this
    // is — and the sample it returns is only good until the next call.
    const f = fieldAt(player.pos.x, player.pos.z);
    const gh = heightOf(f, player.pos.x, player.pos.z);
    daylight.update(dt, f);
    daylight.drift(dt, elapsed);
    if (daylight.struck) thunder(daylight.struck);

    if (player.pos.y < gh + 0.55) player.pos.y = gh + 0.55;
    if (player.pos.y > gh + 90) player.pos.y = gh + 90;

    placeRig(inXR);
    camera.getWorldPosition(camPos);

    /* ---- flowers and petals ---- */
    const opened = flowers.update(dt, camPos, player.pos);
    for (const f of opened) {
      chime(f.hue);
      flying.spawn(f, 3 + Math.floor(hash2(f.x, f.z) * 3));
    }
    player.petals += flying.update(dt, camPos, elapsed);

    /* ---- follow-the-player geometry ---- */
    // On a whole number of its largest squares, so the vertices always land on
    // the same world lattice and the hills hold still.
    terrain.mesh.position.set(Math.round(camPos.x / TERRAIN_STEP) * TERRAIN_STEP, 0,
                              Math.round(camPos.z / TERRAIN_STEP) * TERRAIN_STEP);
    sky.mesh.position.copy(camPos);

    /* ---- uniforms ---- */
    grass.update(camPos, vel, player.force);
    terrain.material.uniforms.uEye.value.copy(camPos);
    // how high the wind is above its own ground — the ground shades itself as
    // grass once the blades below have given out
    terrain.material.uniforms.uBlades.value.y = camPos.y - gh;
    flowers.setUniforms(camPos);
    props.update(camPos, player.pos, elapsed, player.force);
    weather.update(dt, camPos, vel, daylight.weather, WIND_DIR, daylight.night);
    look(camPos.y - gh);
    carried.update(camPos, fwd, elapsed, player.speed, player.petals);

    /* ---- sound + hud ---- */
    updateWind(dt, player.speed, player.boost);
    updateWeatherSound(dt, daylight.weather, daylight.night);
    if (inXR) {
      // The DOM hud does not exist inside the headset, so the count goes into
      // the world instead. hy/horiz are the head's own facing, taken before the
      // flight pitch was clamped.
      if (!vrHud.mesh.visible) vrHud.show(hy);
      vrHud.update(dt, camPos, hy, horiz, player.petals, player.force);
    } else {
      if (vrHud.mesh.visible) vrHud.hide();
      if (started) hud.update(player.petals, player.force);
    }
    minimap.update(dt, player.pos.x, player.pos.z, hy, edge.push, inXR);
  }

  // Behind the title screen: you are not moving, but the world is, and changing
  // the hour or the weather shows there straight away.
  const still = new THREE.Vector3();
  function idle(dt) {
    elapsed += dt;
    daylight.update(dt);
    daylight.drift(dt, elapsed);
    weather.update(dt, camPos, still, daylight.weather, WIND_DIR, daylight.night);
    look(camPos.y - terrainH(camPos.x, camPos.z));
  }

  const api = {
    update, idle, begin, applyQuality, onSessionStart, onSessionEnd, player,
    vrHud, minimap, props, grass, weather, daylight, shadow, isStarted: () => started,
    onSkyButton() {},             // main.js knows what to step through
  };

  // place the rig and fill the uniforms before the first frame
  camera.rotation.order = 'YXZ';
  applyQuality();
  daylight.update(1, fieldAt(player.pos.x, player.pos.z));
  update(0.0001);

  return api;
}
