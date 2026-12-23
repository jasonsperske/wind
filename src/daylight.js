// What hour it is, and what the sky is doing.
//
// A map asks for an hour with `data-time` and for weather with `data-weather`;
// either can be overridden from the title screen, the URL, or in flight. An hour
// is a real hour: the sun and moon are placed by it, and the colours are read
// off a table of moments through the day. A weather is a handful of numbers laid
// over that. Both are always moving toward what was last asked for, so changing
// them is a dawn or a storm coming in rather than a cut.
//
// Everything ends up in the shared uniforms in air.js.

import * as THREE from 'three';
import { AIR } from './air.js';
import { DEG } from './config.js';

/* ------------------------------ the hours ------------------------------- */

export const TIMES = {
  dawn:         { label: 'Dawn',             hour: 6.05, moon: 1 },
  morning:      { label: 'Morning',          hour: 8.6,  moon: 1 },
  day:          { label: 'Day',              hour: 12.6, moon: 1 },
  golden:       { label: 'Golden hour',      hour: 17.7, moon: 1 },
  dusk:         { label: 'Dusk',             hour: 18.75, moon: 1 },
  twilight:     { label: 'Twilight',         hour: 19.5, moon: 1 },
  'night-full': { label: 'Night, full moon', hour: 23.2, moon: 1 },
  'night-new':  { label: 'Night, new moon',  hour: 1.5,  moon: 0 },
};
export const CYCLE = 'cycle';          // the hours run on by themselves
export const DAY_LENGTH = 600;         // seconds for a whole day when they do

const TIME_ALIAS = {
  '': 'day', noon: 'day', midday: 'day', daylight: 'day', clear: 'day',
  sunrise: 'dawn', daybreak: 'dawn',
  afternoon: 'golden', 'golden-hour': 'golden',
  evening: 'dusk', sunset: 'dusk', gloaming: 'twilight',
  night: 'night-full', moon: 'night-full', fullmoon: 'night-full',
  'full-moon': 'night-full', 'night-moon': 'night-full',
  newmoon: 'night-new', 'new-moon': 'night-new', dark: 'night-new',
  midnight: 'night-new', starlight: 'night-new',
  flowing: CYCLE, living: CYCLE,
};

export function timeKey(name) {
  const k = String(name || '').trim().toLowerCase();
  if (TIMES[k] || k === CYCLE) return k;
  return TIME_ALIAS[k] || 'day';
}

/* ----------------------------- the weather ------------------------------ */

// cover  how much of the sky has cloud in it
// over   how far that has closed into a lid, which is what steals the light
// far    metres you can see
// mist   how much of it is lying on the ground
// rain, snow   how much is falling;  wet, white   how much is lying
// wind   how hard the gusts blow;  storm   whether there is lightning in it
const W = (label, o) => Object.assign({
  label, cover: 0.35, over: 0, far: 800, mist: 0, rain: 0, snow: 0,
  wet: 0, white: 0, wind: 1, storm: 0,
}, o);
export const WEATHERS = {
  clear:    W('Clear',        {}),
  cloudy:   W('Broken cloud', { cover: 0.66, over: 0.16, far: 700, wind: 1.15 }),
  overcast: W('Overcast',     { cover: 0.95, over: 0.82, far: 430 }),
  mist:     W('Mist',         { cover: 0.45, over: 0.22, far: 330, mist: 1.0, wet: 0.25, wind: 0.6 }),
  fog:      W('Fog',          { cover: 0.90, over: 0.80, far: 118, mist: 1.3, wet: 0.35, wind: 0.4 }),
  drizzle:  W('Sun shower',   { cover: 0.62, over: 0.34, far: 420, mist: 0.15, rain: 0.32, wet: 0.6 }),
  rain:     W('Rain',         { cover: 0.95, over: 0.88, far: 250, mist: 0.25, rain: 0.65, wet: 0.9, wind: 1.3 }),
  downpour: W('Downpour',     { cover: 1.00, over: 0.97, far: 150, mist: 0.45, rain: 1.0, wet: 1.0, wind: 1.6 }),
  storm:    W('Thunderstorm', { cover: 0.98, over: 1.00, far: 260, mist: 0.20, rain: 0.9, wet: 1.0, wind: 2.0, storm: 1 }),
  snow:     W('Snow',         { cover: 0.92, over: 0.78, far: 210, mist: 0.10, snow: 0.45, white: 0.85, wind: 0.7 }),
  blizzard: W('Blizzard',     { cover: 1.00, over: 0.95, far: 78,  mist: 0.30, snow: 1.0, white: 1.0, wind: 2.2 }),
};
// Visibility is blended as thickness, not distance: half a fog is still foggy.
for (const w of Object.values(WEATHERS)) w.thick = 1 / w.far;
const FIELDS = ['cover', 'over', 'thick', 'mist', 'rain', 'snow', 'wet', 'white', 'wind', 'storm'];

const WEATHER_ALIAS = {
  '': 'clear', none: 'clear', fine: 'clear', sunny: 'clear',
  clouds: 'cloudy', cloud: 'cloudy', grey: 'overcast', gray: 'overcast',
  haze: 'mist', hazy: 'mist', misty: 'mist', foggy: 'fog',
  raining: 'rain', shower: 'drizzle', light: 'drizzle', rainbow: 'drizzle',
  thunder: 'storm', thunderstorm: 'storm', lightning: 'storm',
  heavy: 'downpour', 'heavy-rain': 'downpour',
  snowing: 'snow', snowy: 'snow', blizzarding: 'blizzard', 'heavy-snow': 'blizzard',
};
// Weather that comes and goes by itself wanders through these.
const WANDER = ['clear', 'cloudy', 'drizzle', 'clear', 'mist', 'overcast', 'rain', 'storm', 'drizzle', 'cloudy'];

export function weatherKey(name) {
  const k = String(name || '').trim().toLowerCase();
  if (WEATHERS[k] || k === CYCLE) return k;
  return WEATHER_ALIAS[k] || (TIME_ALIAS[k] === CYCLE ? CYCLE : 'clear');
}

// Resolve an hour and a weather into one set of conditions. `amount` scales the
// weather back toward clear, so a map can ask for half a rainstorm.
export function conditions(time, weather, amount) {
  return {
    time: timeKey(time), weather: weatherKey(weather),
    amount: Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 1,
  };
}

export function weatherMix(key, amount, out = {}) {
  const w = WEATHERS[key] || WEATHERS.clear;
  for (const f of FIELDS) out[f] = WEATHERS.clear[f] + (w[f] - WEATHERS.clear[f]) * amount;
  return out;
}

/* ------------------------------ the table ------------------------------- */

// Colours are written as you would pick them on a screen, with a gain, and kept
// as linear light. `key` is the sun by day and the moon by night; it passes
// through nothing at the two moments one hands over to the other, which are when
// the sun crosses the horizon — see RISE and SET.
const COLOURS = ['zen', 'hor', 'glow', 'key', 'sky', 'gnd', 'lit', 'dark'];
const lin = ([hex, gain]) => new THREE.Color(hex).convertSRGBToLinear().multiplyScalar(gain);
const at = (hour, zen, hor, glow, key, sky, gnd, lit, dark, stars, mist, exposure) => ({
  hour, stars, mist, exposure,
  zen: lin(zen), hor: lin(hor), glow: lin(glow), key: lin(key),
  sky: lin(sky), gnd: lin(gnd), lit: lin(lit), dark: lin(dark),
});
//      zenith          horizon         glow            key light       from above      from below      cloud, lit      cloud, shaded
const MOMENTS = [
  at(0.0,  [0x0b1530,1.0], [0x1d3153,1.0], [0x000000,0.0], [0xa9c4ff,0.62], [0x455a88,0.62], [0x18243c,0.8], [0x6b80ab,0.75], [0x101a30,1.0], 1.0,  0.10, 1.25),
  at(4.4,  [0x0e1c40,1.0], [0x2a3f68,1.0], [0x5a4a70,0.3], [0xa9c4ff,0.40], [0x405a92,0.65], [0x1c2842,0.8], [0x5f7098,0.75], [0x17223c,1.0], 0.85, 0.25, 1.25),
  at(5.54, [0x24427c,1.0], [0x8a83a8,0.9], [0xe08078,0.7], [0xffa070,0.00], [0x6a80b8,0.70], [0x3a3c50,0.8], [0xd09aa0,0.80], [0x474f74,1.0], 0.30, 0.45, 1.15),
  at(6.05, [0x4474b4,1.0], [0xd8b4ac,0.95],[0xff9a5c,1.6], [0xffa668,1.90], [0x94a8d4,0.90], [0x5c5450,0.8], [0xffc4a0,1.10], [0x78789c,0.9], 0.03, 0.60, 1.05),
  at(7.0,  [0x4a86c8,1.0], [0xe8d2b8,1.0], [0xffb870,1.1], [0xffd09c,2.40], [0x98b4dc,0.80], [0x6a6450,0.7], [0xffe6cc,1.20], [0x8c98b4,0.9], 0.0,  0.38, 1.0),
  at(8.6,  [0x3c82cc,1.0], [0xc4dcec,1.0], [0xffe2b4,0.6], [0xffeacc,2.90], [0xa0c0e8,0.85], [0x6c7050,0.7], [0xfffaf0,1.25], [0x98a8c0,0.9], 0.0,  0.12, 1.0),
  at(12.6, [0x2c74c4,1.0], [0xb0d2ea,1.0], [0xfff0d4,0.4], [0xfff5e4,3.20], [0xa4c6ee,0.90], [0x70784e,0.7], [0xffffff,1.30], [0x9cb0c8,0.9], 0.0,  0.0,  1.0),
  at(16.2, [0x3478c0,1.0], [0xccd8dc,1.0], [0xffdca4,0.7], [0xffe6b8,2.90], [0xa0bce0,0.85], [0x746e4c,0.7], [0xfff4dc,1.25], [0x98a0b4,0.9], 0.0,  0.0,  1.0),
  at(17.7, [0x3a70b2,1.0], [0xdcc8a8,0.95],[0xffa850,1.7], [0xffbe6c,2.70], [0x98a4cc,0.80], [0x6c5c40,0.7], [0xffdca0,1.25], [0x8c84a0,0.9], 0.0,  0.10, 1.0),
  at(18.75,[0x35558f,1.0], [0xdc9a78,0.95],[0xff7a34,2.1], [0xff8c44,2.00], [0x8c90bc,0.90], [0x604e48,0.8], [0xffa478,1.10], [0x645c84,0.9], 0.06, 0.18, 1.05),
  at(19.28,[0x20376c,1.0], [0x7d6a84,0.85],[0xe8703c,0.75],[0xff7c50,0.00], [0x6c7cb0,0.90], [0x3c3e58,0.9], [0xc07080,0.80], [0x3a3c62,1.0], 0.40, 0.18, 1.2),
  at(20.6, [0x0f1c40,1.0], [0x2f3f68,1.0], [0x704458,0.3], [0xa9c4ff,0.42], [0x405a92,0.65], [0x1c2842,0.8], [0x67789f,0.75], [0x17223c,1.0], 0.85, 0.10, 1.25),
];
MOMENTS.push(Object.assign({}, MOMENTS[0], { hour: 24 }));

// The bearing you start out facing. The sun rises a little to the left of it and
// sets a little to the right, like a sun seen from the north looking south.
const FACING = 0.7;
const RISE = 5.55, SET = 19.25;

function place(out, yaw, elevation) {
  const c = Math.cos(elevation);
  return out.set(-Math.sin(yaw) * c, Math.sin(elevation), -Math.cos(yaw) * c);
}
export function sunAt(hour, out) {
  const day = (hour - RISE) / (SET - RISE);
  const up = day >= 0 && day <= 1;
  // below the horizon it only has to be somewhere sensible, and continuous
  const night = ((hour - SET + 24) % 24) / (24 - (SET - RISE));
  const el = up ? Math.sin(day * Math.PI) * 54 : -Math.sin(night * Math.PI) * 40;
  const swing = up ? day : 1 - night;
  return place(out, FACING + (52 - swing * 88) * DEG, el * DEG);
}
export function moonAt(hour, out) {
  const p = ((hour - 19.3 + 24) % 24) / 10.4;
  const el = p <= 1 ? Math.sin(p * Math.PI) * 25 + 1 : -20;
  return place(out, FACING + (30 - Math.min(p, 1) * 62) * DEG, el * DEG);
}

/* ------------------------------ the engine ------------------------------ */

// The air over a desert is not the air over ice, and you can see it coming.
const LAND_TINT = [[1, 1, 1], [1.12, 0.98, 0.80], [0.94, 1.0, 1.10]];
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createDaylight(start) {
  const now = {};                       // the moment, interpolated
  for (const c of COLOURS) now[c] = new THREE.Color();
  const w = weatherMix(start.weather, start.amount);
  const want = Object.assign({}, w);
  const tint = new THREE.Vector3(1, 1, 1), sun = new THREE.Vector3(), moon = new THREE.Vector3();
  const grey = new THREE.Color(), tmp = new THREE.Color();
  let time = start.time, weather = start.weather;
  let hour = TIMES[time] ? TIMES[time].hour : 7.2;
  let ahead = 0;                        // hours still to run to reach what was asked
  let phase = TIMES[time] ? TIMES[time].moon : 1;
  let wander = 0, step = 0, tundra = 0, floor = 0;
  let flash = 0, nextFlash = 3, struck = 0;

  if (weather === CYCLE) weatherMix(WANDER[0], 1, want), Object.assign(w, want);

  function setTime(name) {
    time = timeKey(name);
    if (time === CYCLE) { ahead = 0; return; }
    ahead = (TIMES[time].hour - hour + 24) % 24;   // time only goes forward
  }
  function setWeather(name, amount = 1) {
    weather = weatherKey(name);
    if (weather === CYCLE) { wander = 0; step = -1; } else weatherMix(weather, amount, want);
  }

  function interpolate() {
    let i = 1;
    while (MOMENTS[i].hour < hour) i++;
    const a = MOMENTS[i - 1], b = MOMENTS[i], t = (hour - a.hour) / (b.hour - a.hour);
    for (const c of COLOURS) now[c].copy(a[c]).lerp(b[c], t);
    for (const k of ['stars', 'mist', 'exposure']) now[k] = a[k] + (b[k] - a[k]) * t;
  }

  // Returns whether lightning struck this frame.
  function lightning(dt) {
    flash *= Math.exp(-dt * 5.5);
    struck = 0;
    if (w.storm < 0.4) return;
    nextFlash -= dt;
    if (nextFlash > 0) return;
    struck = 0.4 + Math.random() * 0.6;
    // A single swell of light, never a strobe, and never more often than this.
    if (!calm) flash = struck;
    nextFlash = 5 + Math.random() * 11;
  }

  // f is the field sample under you, or nothing before there is one.
  function update(dt, f) {
    if (time === CYCLE) hour += dt * 24 / DAY_LENGTH;
    else if (ahead > 1e-4) {
      const move = Math.min(ahead, dt * (0.25 + ahead * 0.75));
      hour += move; ahead -= move;
    }
    hour = (hour % 24 + 24) % 24;
    if (weather === CYCLE) {
      wander -= dt;
      if (wander <= 0) {
        wander = 45 + Math.random() * 45;
        step = (step + 1) % WANDER.length;
        weatherMix(WANDER[step], 1, want);
      }
    }
    const k = 1 - Math.exp(-dt * 0.55);
    for (const name of FIELDS) w[name] += (want[name] - w[name]) * k;
    const fullness = TIMES[time] ? TIMES[time].moon : 1;
    phase += (fullness - phase) * k;
    lightning(dt);

    if (f) {
      const sum = Math.max(f[4] + f[5] + f[6], 1e-3), ease = dt > 0.5 ? 1 : 1 - Math.exp(-dt * 0.7);
      const c = (i) => (LAND_TINT[0][i] * f[4] + LAND_TINT[1][i] * f[5] + LAND_TINT[2][i] * f[6]) / sum;
      tint.x += (c(0) - tint.x) * ease;
      tint.y += (c(1) - tint.y) * ease;
      tint.z += (c(2) - tint.z) * ease;
      tundra += (f[6] / sum - tundra) * ease;
      floor += ((f[7] > 0.5 ? f[3] : f[0] - f[1] * 3) - floor) * ease;
    }
    write();
  }

  function write() {
    interpolate();
    const over = w.over, clear = 1 - over, U = AIR;
    const night = smooth(0.3, 0.9, now.stars), dark = night * (1 - phase);
    sunAt(hour, sun); moonAt(hour, moon);
    const byMoon = sun.y < -0.005;

    // A lid of cloud: colour drains out, light comes evenly from all of it.
    const y = (c) => c.r * 0.25 + c.g * 0.6 + c.b * 0.15;
    const bright = y(now.hor) * 0.62 + y(now.zen) * 0.4;
    grey.setRGB(bright * 0.93, bright * 1.0, bright * 1.08);
    const gloom = (1 - 0.42 * smooth(0.85, 1, over) - w.storm * 0.40) * (1 + night * phase * 0.7);
    const lid = (col, scale) => col.lerp(tmp.copy(grey).multiplyScalar(scale * gloom), over * 0.93);

    U.uZen.value.copy(lid(now.zen, 0.86));
    U.uHor.value.copy(lid(now.hor, 1.06));
    U.uHor.value.r *= tint.x; U.uHor.value.g *= tint.y; U.uHor.value.b *= tint.z;
    U.uGlow.value.copy(now.glow).multiplyScalar(clear * clear + 0.05 * over);
    U.uKeyCol.value.copy(now.key).multiplyScalar(Math.pow(clear, 1.4) * 0.97 + 0.03);
    U.uAmbSky.value.copy(now.sky);
    lid(U.uAmbSky.value, 1.5 + w.storm * 1.3);
    U.uAmbGnd.value.copy(now.gnd).multiplyScalar((0.55 + clear * 0.45) * (1 + w.white * 0.9));
    U.uCloudLit.value.copy(lid(now.lit, 1.12));
    U.uCloudDark.value.copy(lid(now.dark, 0.50));
    if (dark > 0) {
      for (const u of ['uZen', 'uHor', 'uCloudLit', 'uCloudDark']) U[u].value.multiplyScalar(1 - dark * 0.45);
      U.uAmbSky.value.multiplyScalar(1 - dark * 0.35);
      U.uKeyCol.value.multiplyScalar(1 - dark * 0.93);
    }
    if (flash > 0.002) {
      for (const u of ['uZen', 'uHor', 'uAmbSky', 'uCloudLit', 'uCloudDark']) {
        const c = U[u].value;
        c.r += flash * 0.30; c.g += flash * 0.34; c.b += flash * 0.46;
      }
    }

    U.uSun.value.copy(sun);
    U.uMoon.value.set(moon.x, moon.y, moon.z, phase * night * clear);
    U.uKey.value.copy(byMoon ? moon : sun);
    U.uKey.value.y = Math.max(U.uKey.value.y, 0.045);
    U.uKey.value.normalize();

    U.uCloud.value.x = w.cover;
    // dapples need gaps: strongest under broken cloud, none under a lid
    U.uCloud.value.y = smooth(0.25, 0.6, w.cover) * (1 - smooth(0.3, 0.75, over)) * 0.72;
    U.uHaze.value.set(w.thick, (now.mist * 0.55 * clear + w.mist) * 0.021, 0.16, floor);
    U.uGround.value.set(w.wet, w.white, w.rain, flash);
    U.uStars.value.set(
      now.stars * clear * clear,
      night * clear * clear * smooth(0.25, 0.8, tundra),
      smooth(0.05, 0.3, w.rain) * smooth(0.75, 0.4, over) * smooth(0.02, 0.12, sun.y) * smooth(0.72, 0.5, sun.y),
      smooth(-0.03, 0.01, sun.y) * Math.pow(clear, 2) + 0.012 * (1 - night));
    U.uExposure.value = now.exposure;
  }

  function drift(dt, elapsed) {
    AIR.uTime.value = elapsed;
    AIR.uGust.value.x += dt * (3.5 + w.wind * 5.0);
    AIR.uGust.value.y = 0.55 + w.wind * 0.45;
    AIR.uCloud.value.z -= dt * 0.0011 * (0.4 + w.wind) * AIR.uWind.value.x;
    AIR.uCloud.value.w -= dt * 0.0011 * (0.4 + w.wind) * AIR.uWind.value.y;
  }

  write();
  return {
    update, drift, setTime, setWeather, weather: w,
    get time() { return time; },
    get kind() { return weather; },
    get hour() { return hour; },
    get night() { return smooth(0.3, 0.9, now.stars); },
    get struck() { return struck; },
    // how much of the light is casting shadows at all
    get shadows() { return smooth(0.02, 0.25, Math.pow(1 - w.over, 1.4)) * smooth(0.01, 0.12, y3(now.key)); },
    describe() {
      const t = time === CYCLE ? 'The hours run on' : TIMES[time].label;
      const s = weather === CYCLE ? 'changing weather' : WEATHERS[weather].label.toLowerCase();
      return t + ' · ' + s;
    },
  };
}
function y3(c) { return c.r * 0.25 + c.g * 0.6 + c.b * 0.15; }
