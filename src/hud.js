import { GUSTS, gustIndex } from './config.js';

export function createHud() {
  const veil = document.getElementById('veil');
  const hud = document.getElementById('hud');
  const petalsEl = document.getElementById('petals');
  const gustEl = document.getElementById('gust');
  const sayEl = document.getElementById('say');
  let lastGust = -1, quiet = 0;

  return {
    show() {
      veil.classList.add('gone');
      hud.classList.add('on');
      gustEl.classList.add('on');
    },
    update(petals, force) {
      petalsEl.textContent = petals;
      const gi = gustIndex(force);
      if (gi !== lastGust) {
        lastGust = gi;
        gustEl.textContent = GUSTS[gi];
      }
    },
    // a line that comes up and goes away again
    say(text) {
      if (!veil.classList.contains('gone')) return;
      sayEl.textContent = text;
      sayEl.classList.add('on');
      clearTimeout(quiet);
      quiet = setTimeout(() => sayEl.classList.remove('on'), 2600);
    },
    note(html) {
      veil.insertAdjacentHTML('beforeend', '<p class="sub">' + html + '</p>');
    },
  };
}
