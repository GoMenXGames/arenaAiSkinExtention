const stateEl = document.getElementById('state');
const dotEl = document.getElementById('dot');
const btn = document.getElementById('toggle');
const bulgePanel = document.getElementById('bulge-panel');
const bulgeLabel = document.getElementById('bulge-label');
const bulgeButtons = Array.from(document.querySelectorAll('[data-bulge]'));

const BULGE_NAMES = {
  off: 'выкл',
  mild: 'лёгкий',
  strong: 'сильный',
};

function normalizeBulge(val) {
  return Object.prototype.hasOwnProperty.call(BULGE_NAMES, val) ? val : 'mild';
}

function render(on, bulge) {
  const mode = normalizeBulge(bulge);
  stateEl.textContent = on ? 'скин: вкл' : 'скин: выкл';
  btn.textContent = on ? 'ВЫКЛЮЧИТЬ' : 'ВКЛЮЧИТЬ';
  dotEl.classList.toggle('off', !on);
  bulgePanel.classList.toggle('dim', !on);
  bulgeLabel.textContent = `пузатый экран: ${BULGE_NAMES[mode]}`;
  for (const b of bulgeButtons) {
    const active = b.dataset.bulge === mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  }
}

let currentEnabled = true;
let currentBulge = 'mild';

chrome.storage.local.get({ atskinEnabled: true, atskinBulge: 'mild' }, vals => {
  currentEnabled = Boolean(vals.atskinEnabled);
  currentBulge = normalizeBulge(vals.atskinBulge);
  render(currentEnabled, currentBulge);
});

btn.addEventListener('click', () => {
  currentEnabled = !currentEnabled;
  chrome.storage.local.set({ atskinEnabled: currentEnabled }, () => {
    render(currentEnabled, currentBulge);
  });
});

for (const b of bulgeButtons) {
  b.addEventListener('click', () => {
    currentBulge = normalizeBulge(b.dataset.bulge);
    chrome.storage.local.set({ atskinBulge: currentBulge }, () => {
      render(currentEnabled, currentBulge);
    });
  });
}
