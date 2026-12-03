// Full-screen button. Works on desktop, Android and iPad (including inside
// itch.io's game frame). iPhones don't allow web pages to go full screen, so
// the button stays hidden there.
const d = document, el = d.documentElement;
const enabled = () => !!(d.fullscreenEnabled || d.webkitFullscreenEnabled);
const current = () => d.fullscreenElement || d.webkitFullscreenElement;

function enter() {
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req) return;
  const p = req.call(el, { navigationUI: 'hide' });
  // Phones and tablets: try to stay in landscape once full screen
  Promise.resolve(p).then(() => { try { screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {}); } catch (e) {} }).catch(() => {});
}
function exit() { const x = d.exitFullscreen || d.webkitExitFullscreen; if (x) x.call(d); }

export function initFullscreen() {
  const btn = d.getElementById('fsBtn');
  if (!btn || !enabled()) return;
  btn.hidden = false;
  const label = () => { btn.textContent = current() ? 'Exit full screen' : 'Full screen'; };
  btn.addEventListener('click', () => (current() ? exit() : enter()));
  d.addEventListener('fullscreenchange', label);
  d.addEventListener('webkitfullscreenchange', label);
  label();
}
