const stateEl = document.getElementById('state');
const btn = document.getElementById('toggle');

function render(on) {
  stateEl.textContent = on ? 'скин: вкл' : 'скин: выкл';
  btn.textContent = on ? 'ВЫКЛЮЧИТЬ' : 'ВКЛЮЧИТЬ';
}

chrome.storage.local.get({ atskinEnabled: true }, vals => render(Boolean(vals.atskinEnabled)));

btn.addEventListener('click', () => {
  chrome.storage.local.get({ atskinEnabled: true }, vals => {
    const next = !Boolean(vals.atskinEnabled);
    chrome.storage.local.set({ atskinEnabled: next }, () => render(next));
  });
});
