// Shows touch controls only on touchscreens. PCs get a compact key bar instead.
// Switches live: touch the screen and the touch controls appear; go back to the
// mouse and they tuck away again (touchscreen laptops, iPads with a mouse).
export function initInputMode() {
  const body = document.body;
  const set = desk => body.classList.toggle('desk', desk);
  const coarse = matchMedia('(pointer:coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(pointer:fine)').matches);
  set(!coarse);
  addEventListener('pointerdown', e => { if (e.pointerType === 'touch' || e.pointerType === 'pen') set(false); else if (e.pointerType === 'mouse') set(true); }, true);
  addEventListener('keydown', e => { if (/^Key[WASDQEXC]$|^Space$/.test(e.code)) set(true); }, true);
}
