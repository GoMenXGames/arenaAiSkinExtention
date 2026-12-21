/* Терминал Skin — content script для arena.ai
   Включает/выключает скин, применяет настраиваемый fisheye-фильтр
   (SVG feDisplacementMap из arenaSandbox с пересчётом координат кликов),
   рисует CRT-оверлей с эффектом пузатого экрана и привязывает
   промпт [ты@терминал]# строго внутрь границ самого поля ввода. */
(() => {
  const ROOT_CLASS = 'atskin-on';
  const BULGE_ATTR = 'data-atskin-bulge';
  const FISHEYE_READY_CLASS = 'atskin-fisheye-ready';
  const CRT_ID = 'atskin-crt';
  const CRT_SVG_ID = 'atskin-crt-svg';
  const CRT_GLASS_ID = 'atskin-crt-glass';
  const FISHEYE_SVG_ID = 'atskin-fisheye-svg';
  const FISHEYE_FILTER_ID = 'atskin-fisheye-filter';
  const FISHEYE_MAP_ID = 'atskin-fisheye-map';
  const FISHEYE_DISP_ID = 'atskin-fisheye-displacement';
  const PROMPT_TEXT = '[ты@терминал]#';
  const PROMPT_PH = 'Напиши сообщение...';
  const PROMPT_GAP = 8;
  const INPUT_SELECTOR = 'textarea, [contenteditable="true"], input[type="text"], input[type="search"], input:not([type])';
  const CONTROL_SELECTOR = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="option"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], input, textarea, select, [contenteditable="true"], label[for], summary';
  const BULGE_MODES = ['off', 'mild', 'strong'];
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const XLINK_NS = 'http://www.w3.org/1999/xlink';
  const FISHEYE_DEFAULT = 40;
  const FISHEYE_MAX_BULGE = 0.38;
  const FISHEYE_EDGE_K = 0.70;
  const FISHEYE_NORM_MAX = 2 / (3 * Math.sqrt(3));
  const FISHEYE_MAP_SIZE = 512;

  let enabled = true;
  let bulgeMode = 'mild';
  let fisheyeValue = FISHEYE_DEFAULT;
  let fisheyeLastNonZero = FISHEYE_DEFAULT;
  let cachedPromptWidth = 0;
  let fisheyeMapUrl = '';
  let fisheyeMapOrient = '';
  let fisheyeMapRatio = 0;
  let fisheyeMapFailed = false;
  let fisheyeGeom = { x: 0, y: 0, scale: 0, vw: 0, vh: 0, bulge: 0 };

  const trackedInputs = new Set();
  const inputToHost = new Map();
  const hostToInput = new Map();

  // ---------- вспомогательные утилиты ----------
  function normalizeBulge(val) {
    return BULGE_MODES.includes(val) ? val : 'mild';
  }

  function normalizeFisheye(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return FISHEYE_DEFAULT;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function fmt(n) {
    return (Math.round(n * 100) / 100).toString();
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
    }
    return node;
  }

  function measurePromptWidth() {
    if (cachedPromptWidth > 0) return cachedPromptWidth;
    if (!document.documentElement) return 112;
    const probe = document.createElement('span');
    probe.textContent = PROMPT_TEXT;
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = [
      'position:fixed',
      'left:-9999px',
      'top:-9999px',
      'visibility:hidden',
      'pointer-events:none',
      'white-space:nowrap',
      'padding:0',
      'margin:0',
      'border:0',
      'font-family:"Courier New","SF Mono",Menlo,Consolas,monospace',
      'font-size:12px',
      'font-weight:400',
      'font-style:normal',
      'letter-spacing:.04em',
      'text-transform:none',
      'line-height:1',
    ].join(';');
    document.documentElement.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    cachedPromptWidth = w > 40 ? Math.ceil(w) : 112;
    return cachedPromptWidth;
  }

  function isEligibleInput(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.disabled || el.readOnly) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.isContentEditable && el.parentElement && el.parentElement.isContentEditable) return false;
    if (el.tagName === 'INPUT') {
      const t = (el.getAttribute('type') || '').toLowerCase();
      if (t && t !== 'text' && t !== 'search') return false;
    }
    return true;
  }

  function hasForeignBeforePseudo(host) {
    if (host.classList.contains('atskin-host')) return false;
    try {
      const c = getComputedStyle(host, '::before').content;
      return Boolean(c && c !== 'none' && c !== 'normal' && c !== '""' && c !== "''");
    } catch {
      return false;
    }
  }

  function pickHost(el) {
    const existing = inputToHost.get(el);
    if (existing && existing.isConnected && existing.contains(el)) {
      return existing;
    }
    const maxHostH = Math.max(260, Math.round(window.innerHeight * 0.45));
    let candidate = el.parentElement;
    for (let depth = 0; depth < 3 && candidate; depth++) {
      if (candidate === document.body || candidate === document.documentElement) return null;
      const cs = getComputedStyle(candidate);
      if (cs.display === 'contents' || cs.display === 'inline') {
        candidate = candidate.parentElement;
        continue;
      }
      if (hasForeignBeforePseudo(candidate)) {
        candidate = candidate.parentElement;
        continue;
      }
      const owner = hostToInput.get(candidate);
      if (owner && owner !== el && owner.isConnected) return null;
      const rect = candidate.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      if (rect.height <= maxHostH && candidate.children.length <= 10) {
        return candidate;
      }
      return null;
    }
    return null;
  }

  function clearHostVars(host) {
    if (!host) return;
    host.classList.remove('atskin-host', 'atskin-host-rel');
    host.style.removeProperty('--atskin-px');
    host.style.removeProperty('--atskin-py');
    host.style.removeProperty('--atskin-pt');
    host.style.removeProperty('--atskin-plh');
    host.style.removeProperty('--atskin-pz');
  }

  function clearPrompt(el) {
    el.classList.remove('atskin-prompted');
    el.style.removeProperty('--atskin-pl');
    const host = inputToHost.get(el);
    if (host) {
      if (hostToInput.get(host) === el) {
        hostToInput.delete(host);
        clearHostVars(host);
        resizeObserver.unobserve(host);
      }
      inputToHost.delete(el);
    }
  }

  // ---------- плейсхолдер ----------
  function setPlaceholder(el, on) {
    if (!el.hasAttribute('placeholder') && !('originalPlaceholder' in el.dataset)) return;
    if (!('originalPlaceholder' in el.dataset)) {
      el.dataset.originalPlaceholder = el.getAttribute('placeholder') || '';
    }
    const target = on ? PROMPT_PH : el.dataset.originalPlaceholder;
    if (el.getAttribute('placeholder') !== target) {
      el.setAttribute('placeholder', target);
    }
  }

  // ---------- точное позиционирование промпта внутри поля ----------
  function positionPrompt(el) {
    if (!enabled || !el.isConnected || !isEligibleInput(el)) {
      clearPrompt(el);
      return;
    }

    const elStyle = getComputedStyle(el);
    if (elStyle.display === 'none' || elStyle.visibility === 'hidden') {
      clearPrompt(el);
      return;
    }

    // Сохраняем исходные отступы до того, как сработает .atskin-prompted
    if (!el.classList.contains('atskin-prompted')) {
      if (!('atskinOrigPadLeft' in el.dataset)) {
        el.dataset.atskinOrigPadLeft = String(parseFloat(elStyle.paddingLeft) || 0);
      }
      if (!('atskinOrigPadTop' in el.dataset)) {
        el.dataset.atskinOrigPadTop = String(parseFloat(elStyle.paddingTop) || 0);
      }
      if (!('atskinOrigLineHeight' in el.dataset)) {
        const lh = parseFloat(elStyle.lineHeight);
        const fs = parseFloat(elStyle.fontSize) || 14;
        el.dataset.atskinOrigLineHeight = String(Number.isFinite(lh) && lh > 0 ? lh : Math.round(fs * 1.4));
      }
    }

    const elRect = el.getBoundingClientRect();
    const promptWidth = measurePromptWidth();
    const origPadLeft = parseFloat(el.dataset.atskinOrigPadLeft) || 0;
    const origPadTop = parseFloat(el.dataset.atskinOrigPadTop) || 0;
    const origLineHeight = parseFloat(el.dataset.atskinOrigLineHeight) || 20;
    const insetLeft = Math.min(Math.max(10, Math.round(origPadLeft)), 64);
    const minWidth = Math.max(220, insetLeft + promptWidth + PROMPT_GAP + 72);

    if (elRect.width < minWidth || elRect.height < 22) {
      clearPrompt(el);
      return;
    }

    const host = pickHost(el);
    if (!host) {
      clearPrompt(el);
      return;
    }

    const prevHost = inputToHost.get(el);
    if (prevHost && prevHost !== host) {
      if (hostToInput.get(prevHost) === el) {
        hostToInput.delete(prevHost);
        clearHostVars(prevHost);
        resizeObserver.unobserve(prevHost);
      }
    }

    const hostRect = host.getBoundingClientRect();
    if (hostRect.width === 0 || hostRect.height === 0) {
      clearPrompt(el);
      return;
    }

    // Учитываем возможный CSS transform: scale() на контейнере
    const sx = host.offsetWidth > 0 ? hostRect.width / host.offsetWidth : 1;
    const sy = host.offsetHeight > 0 ? hostRect.height / host.offsetHeight : 1;
    const safeSx = Number.isFinite(sx) && sx > 0.01 ? sx : 1;
    const safeSy = Number.isFinite(sy) && sy > 0.01 ? sy : 1;

    const relLeft = (elRect.left - hostRect.left) / safeSx - (host.clientLeft || 0) + (host.scrollLeft || 0);
    const relTop = (elRect.top - hostRect.top) / safeSy - (host.clientTop || 0) + (host.scrollTop || 0);
    const elH = elRect.height / safeSy;

    const promptX = relLeft + (el.clientLeft || 0) + insetLeft;
    const totalPadLeft = insetLeft + promptWidth + PROMPT_GAP;
    const isMultiLine = elH > 56;
    const promptY = isMultiLine
      ? relTop + (el.clientTop || 0) + Math.max(4, origPadTop)
      : relTop + elH / 2;
    const promptTransform = isMultiLine ? 'none' : 'translateY(-50%)';
    const promptLh = isMultiLine ? `${Math.max(16, Math.round(origLineHeight))}px` : '1';

    let promptZ = 2;
    if (elStyle.position !== 'static') {
      const z = parseInt(elStyle.zIndex, 10);
      if (Number.isFinite(z) && z >= 2) promptZ = Math.min(20, z + 1);
    }

    const hostStyle = getComputedStyle(host);
    if (hostStyle.position === 'static') {
      host.classList.add('atskin-host-rel');
    } else if (!host.classList.contains('atskin-host-rel')) {
      host.classList.remove('atskin-host-rel');
    }

    host.classList.add('atskin-host');
    host.style.setProperty('--atskin-px', `${fmt(promptX)}px`);
    host.style.setProperty('--atskin-py', `${fmt(promptY)}px`);
    host.style.setProperty('--atskin-pt', promptTransform);
    host.style.setProperty('--atskin-plh', promptLh);
    host.style.setProperty('--atskin-pz', String(promptZ));

    el.classList.add('atskin-prompted');
    el.style.setProperty('--atskin-pl', `${totalPadLeft}px`);

    inputToHost.set(el, host);
    hostToInput.set(host, el);
    resizeObserver.observe(host);
  }

  function dressInput(el) {
    if (!isEligibleInput(el)) return;
    if (!trackedInputs.has(el)) {
      trackedInputs.add(el);
      resizeObserver.observe(el);
    }
    setPlaceholder(el, enabled);
    positionPrompt(el);
  }

  function updateAllPrompts() {
    if (!enabled) return;
    for (const el of Array.from(trackedInputs)) {
      if (!el.isConnected) {
        clearPrompt(el);
        resizeObserver.unobserve(el);
        trackedInputs.delete(el);
        continue;
      }
      setPlaceholder(el, true);
      positionPrompt(el);
    }
  }

  function restoreAllInputs() {
    for (const el of Array.from(trackedInputs)) {
      if (el.isConnected) {
        setPlaceholder(el, false);
        clearPrompt(el);
      } else {
        clearPrompt(el);
        resizeObserver.unobserve(el);
        trackedInputs.delete(el);
      }
    }
    for (const [host] of Array.from(hostToInput)) {
      clearHostVars(host);
      resizeObserver.unobserve(host);
      hostToInput.delete(host);
    }
    inputToHost.clear();
  }

  function scanInputs(root) {
    if (!enabled) return;
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll(INPUT_SELECTOR).forEach(dressInput);
    if (root && root.matches && root.matches(INPUT_SELECTOR)) {
      dressInput(root);
    }
  }

  // ---------- реальный radial fisheye (SVG feDisplacementMap без чёрных полос) ----------
  // Используем edge-pinned выпуклую линзу:
  //   u(nx, ny) = nx * (1 - c * (1 - nx^2) * (1 - k * ny^2))
  //   v(nx, ny) = ny * (1 - c * (1 - ny^2) * (1 - k * nx^2))
  // Центр экрана увеличивает и выгибает картинку наружу (fisheye), а все 4 края
  // остаются точно на границах viewport (0 чёрных полос и 0 обрезанного текста).
  // Соотношение сторон vw/vh кодируется в R/G-каналы, т.к. у feDisplacementMap один scale.
  function getFisheyeMapUrl(vw, vh) {
    const maxDim = Math.max(vw, vh) || 1;
    const ax = vw / maxDim;
    const ay = vh / maxDim;
    const orient = vw >= vh ? 'h' : 'v';
    const ratio = Math.min(vw, vh) / maxDim;
    if (fisheyeMapUrl && fisheyeMapOrient === orient && Math.abs(ratio - fisheyeMapRatio) <= 0.01) {
      return fisheyeMapUrl;
    }
    if (fisheyeMapFailed) return '';
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = FISHEYE_MAP_SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        fisheyeMapFailed = true;
        return '';
      }
      const img = ctx.createImageData(FISHEYE_MAP_SIZE, FISHEYE_MAP_SIZE);
      const data = img.data;
      const denom = FISHEYE_MAP_SIZE - 1;
      for (let y = 0; y < FISHEYE_MAP_SIZE; y++) {
        const ny = (y / denom - 0.5) * 2;
        const ny2 = ny * ny;
        const fx = 1 - FISHEYE_EDGE_K * ny2;
        const gyBase = ny * (1 - ny2);
        for (let x = 0; x < FISHEYE_MAP_SIZE; x++) {
          const nx = (x / denom - 0.5) * 2;
          const nx2 = nx * nx;
          const du = -(nx * (1 - nx2) * fx) / FISHEYE_NORM_MAX;
          const dv = -(gyBase * (1 - FISHEYE_EDGE_K * nx2)) / FISHEYE_NORM_MAX;
          let rVal = Math.round(127.5 + du * ax * 127);
          let gVal = Math.round(127.5 + dv * ay * 127);
          // Крайние пиксели прижимаем на ≤0.5px внутрь, чтобы не было выборки за краем
          if (x === 0 && rVal < 128) rVal = 128;
          if (x === denom && rVal > 127) rVal = 127;
          if (y === 0 && gVal < 128) gVal = 128;
          if (y === denom && gVal > 127) gVal = 127;
          const offset = (y * FISHEYE_MAP_SIZE + x) * 4;
          data[offset] = clamp(rVal, 0, 255);
          data[offset + 1] = clamp(gVal, 0, 255);
          data[offset + 2] = 128;
          data[offset + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      fisheyeMapUrl = canvas.toDataURL();
      fisheyeMapOrient = orient;
      fisheyeMapRatio = ratio;
      return fisheyeMapUrl;
    } catch {
      fisheyeMapFailed = true;
      return '';
    }
  }

  function applyFisheyeMapHref(feImg, mapUrl) {
    if (!feImg || !mapUrl) return;
    if (feImg.getAttribute('href') === mapUrl) return;
    feImg.setAttribute('href', mapUrl);
    if (feImg.setAttributeNS) {
      feImg.setAttributeNS(XLINK_NS, 'href', mapUrl);
    }
  }

  function ensureFisheyeFilter() {
    if (!enabled || fisheyeValue <= 0) {
      document.documentElement.classList.remove(FISHEYE_READY_CLASS);
      const existing = document.getElementById(FISHEYE_SVG_ID);
      if (existing) existing.remove();
      fisheyeGeom = { x: 0, y: 0, scale: 0, vw: 0, vh: 0, bulge: 0 };
      return;
    }

    const vw = Math.max(100, Math.round(document.documentElement.clientWidth || window.innerWidth));
    const vh = Math.max(100, Math.round(document.documentElement.clientHeight || window.innerHeight));
    const mapUrl = getFisheyeMapUrl(vw, vh);
    if (!mapUrl) {
      document.documentElement.classList.remove(FISHEYE_READY_CLASS);
      return;
    }

    let svg = document.getElementById(FISHEYE_SVG_ID);
    if (!svg) {
      svg = svgEl('svg', {
        id: FISHEYE_SVG_ID,
        'aria-hidden': 'true',
        focusable: 'false',
        width: '0',
        height: '0',
      });
      const filter = svgEl('filter', {
        id: FISHEYE_FILTER_ID,
        filterUnits: 'userSpaceOnUse',
        primitiveUnits: 'userSpaceOnUse',
        x: '0',
        y: '0',
        width: '100',
        height: '100',
        'color-interpolation-filters': 'sRGB',
      });
      const feImg = svgEl('feImage', {
        id: FISHEYE_MAP_ID,
        x: '0',
        y: '0',
        width: '100',
        height: '100',
        preserveAspectRatio: 'none',
        result: 'map',
      });
      applyFisheyeMapHref(feImg, mapUrl);
      const disp = svgEl('feDisplacementMap', {
        id: FISHEYE_DISP_ID,
        in: 'SourceGraphic',
        in2: 'map',
        scale: '0',
        xChannelSelector: 'R',
        yChannelSelector: 'G',
      });
      filter.appendChild(feImg);
      filter.appendChild(disp);
      svg.appendChild(filter);
      document.documentElement.appendChild(svg);
    }

    updateFisheyeGeometry(true);
    document.documentElement.classList.add(FISHEYE_READY_CLASS);
  }

  function updateFisheyeGeometry(force) {
    if (!enabled || fisheyeValue <= 0 || !document.body) return;
    const filter = document.getElementById(FISHEYE_FILTER_ID);
    const feImg = document.getElementById(FISHEYE_MAP_ID);
    const disp = document.getElementById(FISHEYE_DISP_ID);
    if (!filter || !feImg || !disp) return;

    const vw = Math.max(100, Math.round(document.documentElement.clientWidth || window.innerWidth));
    const vh = Math.max(100, Math.round(document.documentElement.clientHeight || window.innerHeight));
    const mapUrl = getFisheyeMapUrl(vw, vh);
    if (mapUrl) applyFisheyeMapHref(feImg, mapUrl);

    const bodyRect = document.body.getBoundingClientRect();
    const bulge = (fisheyeValue / 100) * FISHEYE_MAX_BULGE;
    const maxDim = Math.max(vw, vh);

    // Всегда якорим фильтр и карту смещения строго к видимому viewport
    // в координатах border-box body (userSpaceOnUse). Так центр линзы
    // остаётся в центре экрана при любой высоте страницы и любой прокрутке,
    // а края экрана притянуты точно к границам viewport без чёрных полос.
    const localX = Math.round(-bodyRect.left * 100) / 100;
    const localY = Math.round(-bodyRect.top * 100) / 100;
    const pxScale = Math.round(bulge * FISHEYE_NORM_MAX * (maxDim / 2) * (255 / 127) * 100) / 100;

    if (
      !force &&
      fisheyeGeom.x === localX &&
      fisheyeGeom.y === localY &&
      fisheyeGeom.vw === vw &&
      fisheyeGeom.vh === vh &&
      fisheyeGeom.scale === pxScale &&
      fisheyeGeom.bulge === bulge
    ) {
      return;
    }

    const sx = String(localX);
    const sy = String(localY);
    const sw = String(vw);
    const sh = String(vh);
    filter.setAttribute('filterUnits', 'userSpaceOnUse');
    filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
    filter.setAttribute('x', sx);
    filter.setAttribute('y', sy);
    filter.setAttribute('width', sw);
    filter.setAttribute('height', sh);
    feImg.setAttribute('x', sx);
    feImg.setAttribute('y', sy);
    feImg.setAttribute('width', sw);
    feImg.setAttribute('height', sh);
    disp.setAttribute('scale', pxScale.toFixed(2));
    fisheyeGeom = { x: localX, y: localY, scale: pxScale, vw, vh, bulge };
  }

  // Пересчёт видимой точки указателя в неискажённые координаты DOM.
  // SVG-фильтр сдвигает только пиксели, поэтому без этого пересчёта клики промахиваются.
  function sourcePoint(clientX, clientY) {
    if (!document.body || fisheyeValue <= 0 || fisheyeGeom.bulge <= 0) {
      return { clientX, clientY };
    }
    const vw = fisheyeGeom.vw || Math.max(1, window.innerWidth);
    const vh = fisheyeGeom.vh || Math.max(1, window.innerHeight);
    const nx = clamp((clientX / vw - 0.5) * 2, -1, 1);
    const ny = clamp((clientY / vh - 0.5) * 2, -1, 1);
    const nx2 = nx * nx;
    const ny2 = ny * ny;
    const c = fisheyeGeom.bulge;
    return {
      clientX: clientX - (vw / 2) * c * nx * (1 - nx2) * (1 - FISHEYE_EDGE_K * ny2),
      clientY: clientY - (vh / 2) * c * ny * (1 - ny2) * (1 - FISHEYE_EDGE_K * nx2),
    };
  }

  function closestControl(el) {
    if (!el || !el.closest) return null;
    let control = el.closest(CONTROL_SELECTOR);
    if (control && control.tagName === 'LABEL' && control.htmlFor) {
      const target = document.getElementById(control.htmlFor);
      if (target) control = target;
    }
    if (!control) return null;
    if (control.disabled || control.getAttribute('aria-disabled') === 'true') return null;
    return control;
  }

  function controlAt(point) {
    if (!document.elementFromPoint) return null;
    const el = document.elementFromPoint(point.clientX, point.clientY);
    if (!el || !document.body || !document.body.contains(el)) return null;
    return closestControl(el);
  }

  function isTextControl(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
    if (el.tagName === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(t);
    }
    return false;
  }

  function adjustRange(control, point) {
    const rect = control.getBoundingClientRect();
    const inset = Math.min(rect.height / 2, rect.width / 2);
    const fraction = clamp((point.clientX - rect.left - inset) / Math.max(1, rect.width - 2 * inset), 0, 1);
    const min = Number(control.min || 0);
    const max = Number(control.max || 100);
    const step = Number(control.step) || 1;
    control.value = String(min + Math.round((fraction * (max - min)) / step) * step);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function placeCaret(control, point) {
    if (control.tagName === 'TEXTAREA') {
      const caret = document.caretPositionFromPoint?.(point.clientX, point.clientY);
      if (caret && caret.offsetNode === control && control.setSelectionRange) {
        control.setSelectionRange(caret.offset, caret.offset);
      }
      return;
    }
    if (control.isContentEditable && window.getSelection) {
      const sel = window.getSelection();
      if (!sel) return;
      const pos = document.caretPositionFromPoint?.(point.clientX, point.clientY);
      if (pos && pos.offsetNode && control.contains(pos.offsetNode)) {
        const range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else if (document.caretRangeFromPoint) {
        const range = document.caretRangeFromPoint(point.clientX, point.clientY);
        if (range && control.contains(range.startContainer)) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    }
  }

  function dispatchSyntheticPointer(type, target, point, pointerId) {
    try {
      if (typeof PointerEvent === 'function' && (type === 'pointerdown' || type === 'pointerup')) {
        target.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: point.clientX,
          clientY: point.clientY,
          button: 0,
          pointerId,
          pointerType: 'mouse',
        }));
        return;
      }
      target.dispatchEvent(new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: point.clientX,
        clientY: point.clientY,
        button: 0,
      }));
    } catch {
      // старые окружения без конструктора PointerEvent
    }
  }

  let activePointer = null;
  let suppressClickUntil = 0;

  document.addEventListener('pointerdown', event => {
    if (!enabled || fisheyeValue <= 0 || !event.isTrusted || event.button !== 0) return;
    if (!document.documentElement.classList.contains(FISHEYE_READY_CLASS)) return;

    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    if (event.clientX < 0 || event.clientY < 0 || event.clientX >= vw || event.clientY >= vh) return;

    updateFisheyeGeometry();
    const point = sourcePoint(event.clientX, event.clientY);
    if (Math.hypot(point.clientX - event.clientX, point.clientY - event.clientY) < 2) return;

    const control = controlAt(point);
    const originalControl = closestControl(event.target);
    if (!control && !originalControl) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClickUntil = performance.now() + 1000;
    if (!control) return;

    activePointer = { control, pointerId: event.pointerId };
    try {
      document.documentElement.setPointerCapture?.(event.pointerId);
    } catch {
      // игнорируем, если захват указателя недоступен
    }
    control.focus?.({ preventScroll: true });

    if (control.type === 'range') {
      adjustRange(control, point);
    } else if (isTextControl(control)) {
      placeCaret(control, point);
    } else {
      dispatchSyntheticPointer('pointerdown', control, point, event.pointerId);
      dispatchSyntheticPointer('mousedown', control, point, event.pointerId);
    }
  }, true);

  document.addEventListener('pointermove', event => {
    if (!activePointer || event.pointerId !== activePointer.pointerId) return;
    if (activePointer.control.type === 'range') {
      adjustRange(activePointer.control, sourcePoint(event.clientX, event.clientY));
      event.preventDefault();
    }
  }, true);

  document.addEventListener('pointerup', event => {
    if (!activePointer || event.pointerId !== activePointer.pointerId) return;
    const { control, pointerId } = activePointer;
    activePointer = null;
    const point = sourcePoint(event.clientX, event.clientY);
    if (control.type === 'range') {
      control.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (!isTextControl(control)) {
      dispatchSyntheticPointer('pointerup', control, point, pointerId);
      dispatchSyntheticPointer('mouseup', control, point, pointerId);
      if (controlAt(point) === control) control.click();
    }
    event.preventDefault();
  }, true);

  document.addEventListener('pointercancel', () => {
    activePointer = null;
  }, true);

  document.addEventListener('click', event => {
    if (event.isTrusted && event.detail !== 0 && performance.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClickUntil = 0;
    }
  }, true);

  // ---------- CRT-оверлей и пузатый экран (SVG) ----------
  function buildTubePath(w, h, mode) {
    const strong = mode === 'strong';
    const minSide = Math.min(w, h);
    const pad = strong
      ? Math.max(4, Math.round(minSide * 0.008))
      : Math.max(1, Math.round(minSide * 0.002));
    const bow = strong
      ? Math.min(14, Math.max(4, Math.round(minSide * 0.015)))
      : Math.min(7, Math.max(2, Math.round(minSide * 0.007)));
    const cornerR = strong
      ? Math.max(24, Math.min(68, Math.round(minSide * 0.068)))
      : Math.max(14, Math.min(36, Math.round(minSide * 0.034)));

    const cx = w / 2;
    const cy = h / 2;
    const inset = pad + bow;
    const safeR = Math.min(cornerR, cx - inset - 4, cy - inset - 4);
    const r = Math.max(4, safeR);

    const xL = inset + r;
    const xR = w - (inset + r);
    const yT = inset + r;
    const yB = h - (inset + r);

    const u = cx > 0 ? (xR - cx) / cx : 0;
    const v = cy > 0 ? (cy - yT) / cy : 0;

    const topEndY = pad + bow * u * u;
    const botEndY = h - pad - bow * u * u;
    const rightEndX = w - pad - bow * v * v;
    const leftEndX = pad + bow * v * v;

    const topCtrlY = pad - bow * u * u;
    const botCtrlY = h - pad + bow * u * u;
    const rightCtrlX = w - pad + bow * v * v;
    const leftCtrlX = pad - bow * v * v;

    const k = 0.55228475 * r;
    const dTopX = xR - cx;
    const dTopY = topEndY - topCtrlY;
    const lTop = Math.hypot(dTopX, dTopY) || 1;
    const txTop = dTopX / lTop;
    const tyTop = dTopY / lTop;

    const dSideX = rightEndX - rightCtrlX;
    const dSideY = yT - cy;
    const lSide = Math.hypot(dSideX, dSideY) || 1;
    const sxSide = dSideX / lSide;
    const sySide = dSideY / lSide;

    return [
      `M ${fmt(xL)} ${fmt(topEndY)}`,
      `Q ${fmt(cx)} ${fmt(topCtrlY)} ${fmt(xR)} ${fmt(topEndY)}`,
      `C ${fmt(xR + txTop * k)} ${fmt(topEndY + tyTop * k)} ${fmt(rightEndX + sxSide * k)} ${fmt(yT + sySide * k)} ${fmt(rightEndX)} ${fmt(yT)}`,
      `Q ${fmt(rightCtrlX)} ${fmt(cy)} ${fmt(rightEndX)} ${fmt(yB)}`,
      `C ${fmt(rightEndX + sxSide * k)} ${fmt(yB - sySide * k)} ${fmt(xR + txTop * k)} ${fmt(botEndY - tyTop * k)} ${fmt(xR)} ${fmt(botEndY)}`,
      `Q ${fmt(cx)} ${fmt(botCtrlY)} ${fmt(xL)} ${fmt(botEndY)}`,
      `C ${fmt(xL - txTop * k)} ${fmt(botEndY - tyTop * k)} ${fmt(leftEndX - sxSide * k)} ${fmt(yB - sySide * k)} ${fmt(leftEndX)} ${fmt(yB)}`,
      `Q ${fmt(leftCtrlX)} ${fmt(cy)} ${fmt(leftEndX)} ${fmt(yT)}`,
      `C ${fmt(leftEndX - sxSide * k)} ${fmt(yT + sySide * k)} ${fmt(xL - txTop * k)} ${fmt(topEndY + tyTop * k)} ${fmt(xL)} ${fmt(topEndY)}`,
      'Z',
    ].join(' ');
  }

  function buildScanlinePaths(w, h, mode) {
    const strong = mode === 'strong';
    const cx = w / 2;
    const cy = h / 2;
    const bowY = h * (strong ? 0.042 : 0.022);
    const bowX = w * (strong ? 0.026 : 0.014);
    const hStep = h > 1400 ? 5 : 4;
    const vStep = w > 1800 ? 12 : 10;

    const hParts = [];
    const yStart = -Math.ceil(bowY * 2);
    const yEnd = h + Math.ceil(bowY * 2);
    for (let y = yStart; y <= yEnd; y += hStep) {
      const ny = cy > 0 ? (y - cy) / cy : 0;
      const dy = ny * 2 * bowY;
      hParts.push(`M 0 ${fmt(y)} Q ${fmt(cx)} ${fmt(y + dy)} ${w} ${fmt(y)}`);
    }

    const vParts = [];
    const xStart = -Math.ceil(bowX * 2);
    const xEnd = w + Math.ceil(bowX * 2);
    for (let x = xStart; x <= xEnd; x += vStep) {
      const nx = cx > 0 ? (x - cx) / cx : 0;
      const dx = nx * 2 * bowX;
      vParts.push(`M ${fmt(x)} 0 Q ${fmt(x + dx)} ${fmt(cy)} ${fmt(x)} ${h}`);
    }

    return { hPath: hParts.join(' '), vPath: vParts.join(' ') };
  }

  function renderCrtSvg() {
    const crt = document.getElementById(CRT_ID);
    if (!crt) return;
    const svg = document.getElementById(CRT_SVG_ID);
    if (!svg) return;

    if (!enabled || bulgeMode === 'off') {
      svg.textContent = '';
      return;
    }

    const w = Math.max(100, Math.round(document.documentElement.clientWidth || window.innerWidth));
    const h = Math.max(100, Math.round(document.documentElement.clientHeight || window.innerHeight));
    const strong = bulgeMode === 'strong';

    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.textContent = '';

    const defs = svgEl('defs');
    const rimGrad = svgEl('linearGradient', { id: 'atskin-rim-grad', x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
    rimGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': strong ? 'rgba(205, 240, 210, 0.34)' : 'rgba(192, 228, 198, 0.22)' }));
    rimGrad.appendChild(svgEl('stop', { offset: '45%', 'stop-color': strong ? 'rgba(148, 173, 151, 0.14)' : 'rgba(148, 173, 151, 0.08)' }));
    rimGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': strong ? 'rgba(116, 158, 134, 0.22)' : 'rgba(116, 158, 134, 0.12)' }));
    defs.appendChild(rimGrad);
    svg.appendChild(defs);

    const { hPath, vPath } = buildScanlinePaths(w, h, bulgeMode);
    const tubePath = buildTubePath(w, h, bulgeMode);

    // 1. Изогнутые горизонтальные скан-линии
    svg.appendChild(svgEl('path', {
      d: hPath,
      fill: 'none',
      stroke: strong ? 'rgba(0, 0, 0, 0.24)' : 'rgba(0, 0, 0, 0.17)',
      'stroke-width': strong ? '1.35' : '1.05',
    }));

    // 2. Едва заметная изогнутая вертикальная решётка кинескопа
    svg.appendChild(svgEl('path', {
      d: vPath,
      fill: 'none',
      stroke: strong ? 'rgba(0, 0, 0, 0.055)' : 'rgba(0, 0, 0, 0.028)',
      'stroke-width': '1',
    }));

    // 3. Мягкая внутренняя тень углубления экрана (под маской рамки)
    svg.appendChild(svgEl('path', {
      d: tubePath,
      fill: 'none',
      stroke: strong ? 'rgba(0, 0, 0, 0.22)' : 'rgba(0, 0, 0, 0.14)',
      'stroke-width': strong ? '48' : '28',
    }));
    svg.appendChild(svgEl('path', {
      d: tubePath,
      fill: 'none',
      stroke: strong ? 'rgba(0, 0, 0, 0.34)' : 'rgba(0, 0, 0, 0.2)',
      'stroke-width': strong ? '22' : '12',
    }));

    // 4. Тонкий хроматический отблеск толстого стекла в режиме strong
    if (strong) {
      svg.appendChild(svgEl('path', {
        d: tubePath,
        fill: 'none',
        stroke: 'rgba(120, 215, 190, 0.11)',
        'stroke-width': '6',
      }));
      svg.appendChild(svgEl('path', {
        d: tubePath,
        fill: 'none',
        stroke: 'rgba(215, 130, 145, 0.06)',
        'stroke-width': '11',
      }));
    }

    // 5. Тёмный корпус-рамка кинескопа вокруг выпуклого стекла
    svg.appendChild(svgEl('path', {
      d: `M -2 -2 H ${w + 2} V ${h + 2} H -2 Z ${tubePath}`,
      fill: '#030504',
      'fill-rule': 'evenodd',
    }));

    // 6. Тонкий световой блик фаски по краю стекла
    svg.appendChild(svgEl('path', {
      d: tubePath,
      fill: 'none',
      stroke: 'url(#atskin-rim-grad)',
      'stroke-width': strong ? '2' : '1.4',
    }));
  }

  function ensureCrt() {
    if (!enabled) {
      const existing = document.getElementById(CRT_ID);
      if (existing) existing.remove();
      return;
    }

    let crt = document.getElementById(CRT_ID);
    if (!crt) {
      crt = document.createElement('div');
      crt.id = CRT_ID;
      crt.setAttribute('aria-hidden', 'true');

      const glass = document.createElement('div');
      glass.id = CRT_GLASS_ID;
      crt.appendChild(glass);

      const svg = svgEl('svg', { id: CRT_SVG_ID, 'aria-hidden': 'true' });
      crt.appendChild(svg);

      document.documentElement.appendChild(crt);
    }
    renderCrtSvg();
  }

  // ---------- применение состояния ----------
  function apply() {
    document.documentElement.classList.toggle(ROOT_CLASS, enabled);
    document.documentElement.setAttribute(BULGE_ATTR, bulgeMode);
    ensureFisheyeFilter();
    ensureCrt();
    if (enabled) {
      scanInputs(document);
      updateAllPrompts();
    } else {
      restoreAllInputs();
    }
  }

  // ---------- наблюдатели (Resize + Scroll + Mutation + Focus) ----------
  let promptRaf = false;
  function schedulePromptUpdate() {
    if (promptRaf) return;
    promptRaf = true;
    requestAnimationFrame(() => {
      promptRaf = false;
      updateFisheyeGeometry();
      updateAllPrompts();
    });
  }

  let resizeRaf = false;
  function scheduleResize() {
    if (resizeRaf) return;
    resizeRaf = true;
    requestAnimationFrame(() => {
      resizeRaf = false;
      if (!enabled) return;
      updateFisheyeGeometry();
      renderCrtSvg();
      updateAllPrompts();
    });
  }

  function handleScroll() {
    if (!enabled || fisheyeValue <= 0) return;
    updateFisheyeGeometry();
  }

  const resizeObserver = new ResizeObserver(() => {
    schedulePromptUpdate();
  });

  let pendingNodes = [];
  let mutationRaf = false;
  function scheduleScan(nodes) {
    for (const n of nodes) pendingNodes.push(n);
    if (mutationRaf) return;
    mutationRaf = true;
    requestAnimationFrame(() => {
      mutationRaf = false;
      const batch = pendingNodes;
      pendingNodes = [];
      if (!enabled) return;
      for (const n of batch) {
        if (n.nodeType === Node.ELEMENT_NODE || n.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
          scanInputs(n);
        }
      }
      updateFisheyeGeometry();
      updateAllPrompts();
    });
  }

  const observer = new MutationObserver(mutations => {
    const nodes = [];
    for (const m of mutations) {
      for (const n of m.addedNodes) nodes.push(n);
    }
    if (nodes.length) scheduleScan(nodes);
  });

  window.addEventListener('resize', scheduleResize, { passive: true });
  window.addEventListener('scroll', handleScroll, { passive: true });
  document.addEventListener('scroll', handleScroll, { passive: true, capture: true });
  if (document.documentElement) {
    resizeObserver.observe(document.documentElement);
  }
  document.addEventListener('focusin', e => {
    if (!enabled) return;
    const t = e.target;
    if (t && t.matches && t.matches(INPUT_SELECTOR)) {
      dressInput(t);
    }
  }, true);

  // ---------- управление ----------
  function toggleEnabled() {
    enabled = !enabled;
    chrome.storage.local.set({ atskinEnabled: enabled });
    apply();
  }

  function cycleBulge() {
    const idx = BULGE_MODES.indexOf(bulgeMode);
    bulgeMode = BULGE_MODES[(idx + 1) % BULGE_MODES.length];
    chrome.storage.local.set({ atskinBulge: bulgeMode });
    apply();
  }

  function toggleFisheye() {
    if (fisheyeValue > 0) {
      fisheyeLastNonZero = fisheyeValue;
      fisheyeValue = 0;
    } else {
      fisheyeValue = fisheyeLastNonZero > 0 ? fisheyeLastNonZero : FISHEYE_DEFAULT;
    }
    chrome.storage.local.set({ atskinFisheye: fisheyeValue });
    apply();
  }

  document.addEventListener('keydown', e => {
    if (!e.altKey || !e.shiftKey) return;
    if (e.key === 'S' || e.key === 'Ы' || e.key === 's' || e.key === 'ы') {
      e.preventDefault();
      toggleEnabled();
    } else if (e.key === 'B' || e.key === 'И' || e.key === 'b' || e.key === 'и') {
      e.preventDefault();
      cycleBulge();
    } else if (e.key === 'F' || e.key === 'А' || e.key === 'f' || e.key === 'а') {
      e.preventDefault();
      toggleFisheye();
    }
  });

  chrome.storage.local.get({ atskinEnabled: true, atskinBulge: 'mild', atskinFisheye: FISHEYE_DEFAULT }, vals => {
    enabled = Boolean(vals.atskinEnabled);
    bulgeMode = normalizeBulge(vals.atskinBulge);
    fisheyeValue = normalizeFisheye(vals.atskinFisheye);
    if (fisheyeValue > 0) fisheyeLastNonZero = fisheyeValue;
    apply();
    if (document.body) {
      resizeObserver.observe(document.body);
      observer.observe(document.body, { childList: true, subtree: true });
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let changed = false;
    if (changes.atskinEnabled) {
      enabled = Boolean(changes.atskinEnabled.newValue);
      changed = true;
    }
    if (changes.atskinBulge) {
      bulgeMode = normalizeBulge(changes.atskinBulge.newValue);
      changed = true;
    }
    if (changes.atskinFisheye) {
      fisheyeValue = normalizeFisheye(changes.atskinFisheye.newValue);
      if (fisheyeValue > 0) fisheyeLastNonZero = fisheyeValue;
      changed = true;
    }
    if (changed) apply();
  });
})();
