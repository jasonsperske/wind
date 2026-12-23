import * as THREE from 'three';
import { QUALITY } from './config.js';
import { settings, setSetting } from './settings.js';
import { createHud } from './hud.js';
import { createInput } from './input.js';
import { createGame } from './game.js';
import { loadWorld } from './regions.js';
import { loadMapList, pickMap, mapUrl } from './maps.js';
import { conditions, TIMES, WEATHERS, CYCLE } from './daylight.js';
import { setField } from './field.js';
import { startAudio } from './audio.js';

const hud = createHud();

/* -------------------------------- world --------------------------------- */
// The map has to be read and baked before anything can ask how high the ground
// is, which is the first thing the game does. It happens behind the title
// screen; if it fails, loadWorld hands back one endless meadow with no edges.
const mapList = await loadMapList();
const mapEntry = pickMap(mapList, settings.map);
const world = await loadWorld(mapUrl(mapEntry));
setField(world);
if (mapList.error) hud.note(mapList.error);
if (world.error) hud.note(world.error);

// The map asks for an hour and a weather; the title screen may override either.
// An override means the map's own intensity no longer applies — you asked for
// rain, not for this map's idea of how much of it.
const sky = conditions(
  settings.time || world.time,
  settings.weather || world.weather,
  settings.weather ? 1 : world.weatherAmount
);

/* ------------------------------ renderer -------------------------------- */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const sharpest = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(sharpest);
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.1, 1000);
camera.rotation.order = 'YXZ';
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);

const input = createInput(renderer.domElement, () => {});
const game = createGame({ renderer, scene, camera, rig, input, hud, world, conditions: sky });

// `?debug=1` exposes the innards for poking at from the console.
if (new URLSearchParams(location.search).has('debug')) {
  window.wind = {
    renderer, scene, camera, rig, game, settings, world, sky,
    mapList, mapEntry, minimap: game.minimap, daylight: game.daylight,
  };
}

/* -------------------------------- WebXR --------------------------------- */
const vrBtn = document.getElementById('vr');

if (navigator.xr && navigator.xr.isSessionSupported) {
  navigator.xr.isSessionSupported('immersive-vr')
    .then((ok) => { if (ok) vrBtn.hidden = false; })
    .catch(() => {});
} else if (!window.isSecureContext) {
  // The usual cause on a headset: the page was opened over plain http on a LAN
  // address. WebXR only exists in a secure context, and adb port forwarding to
  // localhost is exactly the trick that makes http count as one.
  hud.note('WebXR is unavailable because this page is not a secure context. '
    + 'Reach it over <code>http://localhost</code> via <code>adb reverse</code>, or over https.');
}

renderer.xr.addEventListener('sessionstart', () => game.onSessionStart());
renderer.xr.addEventListener('sessionend', () => game.onSessionEnd());

vrBtn.addEventListener('click', () => {
  startAudio();
  // The framebuffer scale is baked in when the session starts, so it has to be
  // set before requestSession rather than in applyQuality with the rest.
  const q = QUALITY[settings.quality] || QUALITY.medium;
  if (renderer.xr.setFramebufferScaleFactor) renderer.xr.setFramebufferScaleFactor(q.scale);
  navigator.xr.requestSession('immersive-vr', {
    optionalFeatures: ['local-floor', 'bounded-floor'],
  }).then((session) => {
    renderer.xr.setReferenceSpaceType('local-floor');
    return renderer.xr.setSession(session);
  }).catch((err) => {
    hud.note('The headset session did not start: ' + err.message);
  });
});

/* -------------------------------- world --------------------------------- */
// Picking a map rebakes the field, rebuilds every material and moves you — far
// simpler, and far harder to get subtly wrong, to start the page again. The
// choice is in localStorage by then, so the reload lands where you asked.
//
// The hour and the weather are only numbers in uniforms, so those just change.
(function wireWorld() {
  const mapPick = document.getElementById('mapPick');
  const timePick = document.getElementById('timePick');
  const weatherPick = document.getElementById('weatherPick');

  function fill(sel, entries, current) {
    sel.textContent = '';
    for (const [value, label] of entries) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    sel.value = current;
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
  }

  fill(mapPick, mapList.maps.map((m) => [m.id, m.name || m.id]), mapEntry.id);
  fill(timePick, [
    ['', 'As the map says'],
    [CYCLE, 'Let the hours run on'],
    ...Object.entries(TIMES).map(([k, t]) => [k, t.label]),
  ], settings.time || '');
  fill(weatherPick, [
    ['', 'As the map says'],
    [CYCLE, 'Let it change'],
    ...Object.entries(WEATHERS).map(([k, w]) => [k, w.label]),
  ], settings.weather || '');

  function reloadWith(key, value) {
    setSetting(key, value);
    // Drop any query override so the stored choice is what actually wins.
    const q = new URLSearchParams(location.search);
    q.delete(key);
    location.search = q.toString();
  }

  mapPick.addEventListener('change', () => reloadWith('map', mapPick.value));

  function setTime(value) {
    setSetting('time', value);
    timePick.value = value;
    game.daylight.setTime(value || world.time);
    hud.say(game.daylight.describe());
  }
  function setWeather(value) {
    setSetting('weather', value);
    weatherPick.value = value;
    if (value) game.daylight.setWeather(value);
    else game.daylight.setWeather(world.weather, world.weatherAmount);
    hud.say(game.daylight.describe());
  }
  timePick.addEventListener('change', () => setTime(timePick.value));
  weatherPick.addEventListener('change', () => setWeather(weatherPick.value));

  // T and R, or A/X and B/Y in the headset, step through them in flight.
  const after = (list, now) => list[(list.indexOf(now) + 1) % list.length];
  const nextTime = () => setTime(after([...Object.keys(TIMES), CYCLE], game.daylight.time));
  const nextWeather = () => setWeather(after([...Object.keys(WEATHERS), CYCLE], game.daylight.kind));
  addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('select, input')) return;
    if (e.code === 'KeyT') nextTime();
    if (e.code === 'KeyR') nextWeather();
  });
  game.onSkyButton = (which) => (which === 'time' ? nextTime() : nextWeather());
})();

/* ------------------------------- settings ------------------------------- */
(function wireSettings() {
  const turnMode = document.getElementById('turnMode');
  const turnSpeed = document.getElementById('turnSpeed');
  const turnSpeedOut = document.getElementById('turnSpeedOut');
  const snapAngle = document.getElementById('snapAngle');
  const snapAngleOut = document.getElementById('snapAngleOut');
  const vignette = document.getElementById('vignette');
  const quality = document.getElementById('quality');
  const snapRow = snapAngle.closest('label');
  const speedRow = turnSpeed.closest('label');

  function paint() {
    turnMode.value = settings.turnMode;
    turnSpeed.value = settings.turnSpeed;
    snapAngle.value = settings.snapAngle;
    vignette.checked = settings.vignette;
    quality.value = settings.quality;
    turnSpeedOut.textContent = settings.turnSpeed.toFixed(1) + ' rad/s';
    snapAngleOut.textContent = settings.snapAngle + '°';
    const snap = settings.turnMode === 'snap';
    snapRow.hidden = !snap;
    speedRow.hidden = snap;
  }

  turnMode.addEventListener('change', () => { setSetting('turnMode', turnMode.value); paint(); });
  turnSpeed.addEventListener('input', () => { setSetting('turnSpeed', parseFloat(turnSpeed.value)); paint(); });
  snapAngle.addEventListener('input', () => { setSetting('snapAngle', parseInt(snapAngle.value, 10)); paint(); });
  vignette.addEventListener('change', () => setSetting('vignette', vignette.checked));
  quality.addEventListener('change', () => { setSetting('quality', quality.value); game.applyQuality(); });
  paint();
})();

/* --------------------------------- loop --------------------------------- */
const clock = new THREE.Clock();

document.getElementById('start').addEventListener('click', () => {
  startAudio();
  game.begin();
});

// On a flat screen, if frames keep arriving late, draw fewer pixels. It only
// steps down, one notch at a time, so the picture never hunts back and forth.
// The headset has its own scale, picked before the session starts.
let sharpness = 1, late = 0, watched = 0;
function keepUp(raw) {
  if (renderer.xr.isPresenting || document.hidden || raw > 0.25) return;
  watched++;
  if (raw > 1 / 48) late++;
  if (watched < 90) return;
  if (late > 45 && sharpness > 0.55) {
    sharpness = Math.max(0.55, sharpness - 0.15);
    renderer.setPixelRatio(sharpest * sharpness);
  }
  watched = late = 0;
}

renderer.setAnimationLoop(() => {
  const raw = clock.getDelta(), dt = Math.min(raw, 0.05);
  keepUp(raw);
  if (game.isStarted() || renderer.xr.isPresenting) game.update(dt);
  else game.idle(dt);
  renderer.render(scene, camera);
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
