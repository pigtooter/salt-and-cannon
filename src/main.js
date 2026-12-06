import { runGame } from './game.js';
import { initFullscreen } from './fullscreen.js';
import { initInputMode } from './inputmode.js';

// Phones: when the on-screen keyboard closes, iOS can leave the page scrolled
// up or sideways. The game is a fixed full-screen layout, so snap it back.
addEventListener('focusout', e => {
  if (!e.target.matches || !e.target.matches('input, textarea')) return;
  setTimeout(() => {
    if (document.activeElement && document.activeElement.matches('input, textarea')) return; // moved to another field
    scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
  }, 60);
});

initInputMode();
runGame();
initFullscreen();
