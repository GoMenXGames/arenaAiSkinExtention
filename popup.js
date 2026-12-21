const stateEl = document.getElementById('state');
const dotEl = document.getElementById('dot');
const btn = document.getElementById('toggle');
const fisheyePanel = document.getElementById('fisheye-panel');
const fisheyeDial = document.getElementById('fisheye-dial');
const fisheyeOutput = document.getElementById('fisheye-value');
const fisheyeQuickButtons = Array.from(document.querySelectorAll('[data-fisheye]'));
const bulgePanel = document.getElementById('bulge-panel');
const bulgeLabel = document.getElementById('bulge-label');
const bulgeButtons = Array.from(document.querySelectorAll('[data-bulge]'));

const BULGE_NAMES = {
  off: 'выкл',
  mild: 'лёгкий',
  strong: 'сильный',
};
const FISHEYE_DEFAULT = 40;

function normalizeBulge(val) {
  return Object.prototype.hasOwnProperty.call(BULGE_NAMES, val) ? val : 'mild';
}

function normalizeFisheye(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return FISHEYE_DEFAULT;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function render(on, bulge, fisheye) {
  const mode = normalizeBulge(bulge);
  const f = normalizeFisheye(fisheye);

  stateEl.textContent = on ? 'скин: вкл' : 'скин: выкл';
  btn.textContent = on ? 'ВЫКЛЮЧИТЬ' : 'ВКЛЮЧИТЬ';
  dotEl.classList.toggle('off', !on);
  fisheyePanel.classList.toggle('dim', !on);
  bulgePanel.classList.toggle('dim', !on);

  fisheyeDial.style.setProperty('--dial-angle', `${-135 + f * 2.7}deg`);
  fisheyeDial.setAttribute('aria-valuenow', String(f));
  fisheyeDial.setAttribute('aria-valuetext', `${f}%`);
  fisheyeOutput.textContent = `${f}%`;
  for (const b of fisheyeQuickButtons) {
    const active = Number(b.dataset.fisheye) === f;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  }

  bulgeLabel.textContent = `рамка CRT: ${BULGE_NAMES[mode]}`;
  for (const b of bulgeButtons) {
    const active = b.dataset.bulge === mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  }
}

let currentEnabled = true;
let currentBulge = 'mild';
let currentFisheye = FISHEYE_DEFAULT;

function setFisheye(next) {
  currentFisheye = normalizeFisheye(next);
  render(currentEnabled, currentBulge, currentFisheye);
  chrome.storage.local.set({ atskinFisheye: currentFisheye });
}

function updateDialFromPointer(event) {
  const rect = fisheyeDial.getBoundingClientRect();
  const x = event.clientX - (rect.left + rect.width / 2);
  const y = event.clientY - (rect.top + rect.height / 2);
  if (Math.hypot(x, y) < 3) return;
  let angle = Math.atan2(x, -y) * 180 / Math.PI;
  angle = Math.max(-135, Math.min(135, angle));
  setFisheye((angle + 135) / 270 * 100);
}

chrome.storage.local.get({ atskinEnabled: true, atskinBulge: 'mild', atskinFisheye: FISHEYE_DEFAULT }, vals => {
  currentEnabled = Boolean(vals.atskinEnabled);
  currentBulge = normalizeBulge(vals.atskinBulge);
  currentFisheye = normalizeFisheye(vals.atskinFisheye);
  render(currentEnabled, currentBulge, currentFisheye);
});

btn.addEventListener('click', () => {
  currentEnabled = !currentEnabled;
  chrome.storage.local.set({ atskinEnabled: currentEnabled }, () => {
    render(currentEnabled, currentBulge, currentFisheye);
  });
});

fisheyeDial.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  fisheyeDial.focus();
  fisheyeDial.setPointerCapture?.(event.pointerId);
  updateDialFromPointer(event);
});

fisheyeDial.addEventListener('pointermove', event => {
  if (fisheyeDial.hasPointerCapture?.(event.pointerId)) {
    updateDialFromPointer(event);
  }
});

fisheyeDial.addEventListener('keydown', event => {
  const keys = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 };
  if (event.key === 'Home') setFisheye(0);
  else if (event.key === 'End') setFisheye(100);
  else if (event.key in keys) setFisheye(currentFisheye + keys[event.key]);
  else return;
  event.preventDefault();
});

for (const b of fisheyeQuickButtons) {
  b.addEventListener('click', () => setFisheye(b.dataset.fisheye));
}

for (const b of bulgeButtons) {
  b.addEventListener('click', () => {
    currentBulge = normalizeBulge(b.dataset.bulge);
    chrome.storage.local.set({ atskinBulge: currentBulge }, () => {
      render(currentEnabled, currentBulge, currentFisheye);
    });
  });
}
