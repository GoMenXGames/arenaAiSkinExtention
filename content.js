/* Терминал Skin — content script для arena.ai
   Включает/выключает скин, добавляет CRT-оверлей, находит существующие
   поля ввода и превращает их в терминальный промпт. */
(() => {
  const ROOT_CLASS = 'atskin-on';
  const CRT_ID = 'atskin-crt';
  const PROMPT_PH = 'Напиши сообщение...';
  let enabled = true;

  // ---------- включение/выключение ----------
  function setPlaceholder(el, on) {
    if (!el.hasAttribute('placeholder') && !('originalPlaceholder' in el.dataset)) return;
    if (!('originalPlaceholder' in el.dataset)) {
      el.dataset.originalPlaceholder = el.getAttribute('placeholder') || '';
    }
    el.setAttribute('placeholder', on ? PROMPT_PH : el.dataset.originalPlaceholder);
  }

  function dressInput(el) {
    if (el.dataset.atskinDressed) {
      setPlaceholder(el, enabled);
      return;
    }
    el.dataset.atskinDressed = '1';
    el.classList.add('atskin-input');
    setPlaceholder(el, enabled);

    // Контейнер ввода: маленький блок (≤180px высоты) — вешаем промпт-метку.
    const host = el.parentElement;
    if (host && host !== document.body && host !== document.documentElement && host.children.length <= 6) {
      const rect = host.getBoundingClientRect();
      if (rect.height > 0 && rect.height <= 180) host.classList.add('atskin-host');
    }
  }

  function scanInputs(root) {
    if (!enabled) return;
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll('textarea, [contenteditable="true"], input[type="text"], input[type="search"]').forEach(dressInput);
    if (root && root.matches && root.matches('textarea, [contenteditable="true"], input[type="text"], input[type="search"]')) {
      dressInput(root);
    }
  }

  function ensureCrt() {
    if (enabled && !document.getElementById(CRT_ID)) {
      const crt = document.createElement('div');
      crt.id = CRT_ID;
      crt.setAttribute('aria-hidden', 'true');
      document.documentElement.appendChild(crt);
    }
    if (!enabled) {
      const crt = document.getElementById(CRT_ID);
      if (crt) crt.remove();
    }
  }

  function apply(on) {
    enabled = on;
    document.documentElement.classList.toggle(ROOT_CLASS, on);
    ensureCrt();
    if (on) scanInputs(document);
  }

  // ---------- наблюдение за DOM (SPA перерисовки) ----------
  let scheduled = false;
  function scheduleScan(nodes) {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (!enabled) return;
      nodes.forEach(n => {
        if (n.nodeType === Node.ELEMENT_NODE) scanInputs(n);
        else if (n.nodeType === Node.DOCUMENT_FRAGMENT_NODE) scanInputs(n);
      });
      scanInputs(document);
    });
  }

  const observer = new MutationObserver(mutations => {
    const nodes = [];
    for (const m of mutations) {
      for (const n of m.addedNodes) nodes.push(n);
    }
    if (nodes.length) scheduleScan(nodes);
  });

  // ---------- управление ----------
  function toggle() {
    const next = !enabled;
    chrome.storage.local.set({ atskinEnabled: next });
    apply(next); // мгновенно; storage.onChanged подтвердит
  }

  document.addEventListener('keydown', e => {
    if (e.altKey && e.shiftKey && (e.key === 'S' || e.key === 'Ы' || e.key === 's')) {
      e.preventDefault();
      toggle();
    }
  });

  chrome.storage.local.get({ atskinEnabled: true }, vals => {
    apply(Boolean(vals.atskinEnabled));
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.atskinEnabled) {
      apply(Boolean(changes.atskinEnabled.newValue));
    }
  });
})();
