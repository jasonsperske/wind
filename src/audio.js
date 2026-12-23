// Filtered noise that rises with speed, plus a chime when a flower opens and,
// when the hour and the weather call for them, rain, thunder and crickets.
let actx = null, windGain = null, windFilter = null;
let rainGain = null, rainFilter = null, nightGain = null, rumble = null;

// Brown-ish noise: white, integrated a little, which is what wind and rain both
// sound like once a filter has been at them.
function noiseBuffer(seconds, roll, gain) {
  const len = Math.floor(actx.sampleRate * seconds);
  const buf = actx.createBuffer(1, len, actx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    last = (last + roll * w) / (1 + roll);
    d[i] = last * gain;
  }
  return buf;
}

function loop(buf, node) {
  const src = actx.createBufferSource();
  src.buffer = buf; src.loop = true;
  src.connect(node);
  src.start();
  return src;
}

export function startAudio() {
  if (actx) {
    if (actx.state === 'suspended') actx.resume();
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    actx = new AC();

    windFilter = actx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 420;
    windGain = actx.createGain();
    windGain.gain.value = 0.0;
    loop(noiseBuffer(2, 0.03, 3.2), windFilter);
    windFilter.connect(windGain); windGain.connect(actx.destination);

    // Rain sits much higher up — near-white through a gentle lowpass, so
    // drizzle is a whisper and a downpour is a wash.
    rainFilter = actx.createBiquadFilter();
    rainFilter.type = 'lowpass';
    rainFilter.frequency.value = 2000;
    rainGain = actx.createGain();
    rainGain.gain.value = 0.0;
    loop(noiseBuffer(3, 0.5, 0.9), rainFilter);
    rainFilter.connect(rainGain); rainGain.connect(actx.destination);

    nightGain = actx.createGain();
    nightGain.gain.value = 0.0;
    nightGain.connect(actx.destination);
    for (const [pitch, chirps, rest, pan] of [[4300, 3, 1.13, -0.6], [4720, 4, 1.71, 0.5], [3950, 2, 2.37, 0.1]]) {
      cricket(pitch, chirps, rest, pan);
    }
    rumble = noiseBuffer(6, 0.012, 7.0);
  } catch (err) {
    actx = null;
  }
}

// A few chirps and a silence, drawn once and looped. The three have rests of
// different lengths, so between them they never quite repeat.
function cricket(pitch, chirps, rest, pan) {
  const rate = actx.sampleRate, len = Math.floor(rate * rest);
  const buf = actx.createBuffer(1, len, rate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const t = i / rate, k = Math.floor(t / 0.055), u = (t % 0.055) / 0.038;
    if (k < chirps && u < 1) d[i] = Math.sin(t * pitch * 6.2832) * Math.sin(u * Math.PI) ** 2;
  }
  let out = nightGain;
  if (actx.createStereoPanner) {
    out = actx.createStereoPanner();
    out.pan.value = pan;
    out.connect(nightGain);
  }
  loop(buf, out);
}

// Arrives a moment after the light does, as it should.
export function thunder(strength) {
  if (!actx || !rumble) return;
  const at = actx.currentTime + 0.6 + (1 - strength) * 4;
  const src = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain();
  src.buffer = rumble;
  f.type = 'lowpass';
  f.frequency.setValueAtTime(160 + strength * 260, at);
  f.frequency.exponentialRampToValueAtTime(60, at + 4.5);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.10 + strength * 0.22, at + 0.12);
  g.gain.exponentialRampToValueAtTime(0.05 + strength * 0.06, at + 1.4);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 5.4);
  src.connect(f); f.connect(g); g.connect(actx.destination);
  src.start(at); src.stop(at + 5.6);
}

// Rain hisses, snow is silent, which is the point of snow, and a still dry night
// has crickets in it. Eased rather than switched, so nothing clicks.
export function updateWeatherSound(dt, w, night) {
  if (!rainGain) return;
  const k = Math.min(1, dt * 1.2);
  const rain = w.rain > 0.02 ? 0.012 + w.rain * 0.075 : 0;
  const still = night * Math.max(0, 1 - w.rain * 5) * (1 - w.white) * Math.max(0, 1.4 - w.wind * 0.5);
  rainGain.gain.value += (rain - rainGain.gain.value) * k;
  rainFilter.frequency.value += (1300 + w.rain * 3400 - rainFilter.frequency.value) * k;
  nightGain.gain.value += (still * 0.011 - nightGain.gain.value) * k;
}

export function chime(hue) {
  if (!actx) return;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = 'sine';
  o.frequency.value = 520 + hue * 380;
  g.gain.setValueAtTime(0.0001, actx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.10, actx.currentTime + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 1.1);
  o.connect(g); g.connect(actx.destination);
  o.start(); o.stop(actx.currentTime + 1.2);
}

export function updateWind(dt, speed, boost) {
  if (!windGain) return;
  const loud = 0.02 + speed * 0.006 + boost * 0.02;
  const k = Math.min(1, dt * 3);
  windGain.gain.value += (loud - windGain.gain.value) * k;
  windFilter.frequency.value += ((300 + speed * 46) - windFilter.frequency.value) * k;
}
