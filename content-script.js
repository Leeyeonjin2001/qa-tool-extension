(function() {
  'use strict';
  console.log('[QA Feedback] Script start');

  /* ===== State ===== */
  const STATE = {
    active: false,
    mode: 'element',
    feedbacks: [],
    nextId: 1,
    detailLevel: 'standard',
    animPaused: false,
    dragStart: null,
    panelCollapsed: false,
    panelPos: null,
    reviewMode: false,
    reviewSessionId: null,
    savedFeedbacksBeforeReview: null,
  };

  /* ===== Storage (chrome.storage.local) ===== */
  const STORAGE_KEY = 'qa-feedbacks-' + location.pathname;
  const SESSIONS_KEY = 'qa-sessions';
  const ALERTS_KEY = 'qa-alerts';

  async function saveFeedbacks() {
    try {
      const data = STATE.feedbacks.map(fb => ({ ...fb, el: null }));
      await chrome.storage.local.set({ [STORAGE_KEY]: { feedbacks: data, nextId: STATE.nextId } });
    } catch(e) { console.warn('[QA Feedback] saveFeedbacks 실패:', e); }
  }

  async function restoreFeedbacks() {
    try {
      const result = await chrome.storage.local.get(STORAGE_KEY);
      const saved = result[STORAGE_KEY];
      if (!saved) return;
      const { feedbacks, nextId } = saved;
      if (!feedbacks || feedbacks.length === 0) return;

      STATE.feedbacks = feedbacks;
      STATE.nextId = nextId || feedbacks.length + 1;

      feedbacks.forEach(fb => {
        if (fb.selector) {
          const el = document.querySelector(fb.selector);
          if (el) {
            fb.el = el;
            addOverlay(el, fb.id);
          }
        } else if (fb.areaBox) {
          addAreaOverlay(fb.areaBox, fb.id);
        }
      });

      updateCount();
    } catch(e) { console.warn('[QA Feedback] restoreFeedbacks 실패:', e); }
  }

  async function getSessionsData() {
    try {
      const result = await chrome.storage.local.get(SESSIONS_KEY);
      return result[SESSIONS_KEY] || { sessions: [] };
    } catch(e) { console.warn('[QA Feedback] getSessionsData 실패:', e); return { sessions: [] }; }
  }

  async function saveSessionsData(data) {
    await chrome.storage.local.set({ [SESSIONS_KEY]: data });
  }

  async function cleanOldSessions(data) {
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const old = data.sessions.filter(s => new Date(s.createdAt).getTime() < thirtyDaysAgo);
    if (old.length > 0) {
      data.sessions = data.sessions.filter(s => new Date(s.createdAt).getTime() >= thirtyDaysAgo);
      await saveSessionsData(data);
    }
    return old;
  }

  /* ===== Helpers ===== */
  function qs(s, root) { return (root || document).querySelector(s); }
  function ce(tag, cls, html) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html) el.innerHTML = html;
    return el;
  }

  function getSelector(el) {
    if (el.id) return '#' + el.id;
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && parts.length < 5) {
      let s = cur.tagName.toLowerCase();
      if (cur.id) { parts.unshift('#' + cur.id); break; }
      if (cur.className && typeof cur.className === 'string') {
        const cls = cur.className.trim().split(/\s+/).filter(c => !c.startsWith('qa-feedback-')).slice(0, 2).join('.');
        if (cls) s += '.' + cls;
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
        if (siblings.length > 1) s += ':nth-child(' + (Array.from(parent.children).indexOf(cur) + 1) + ')';
      }
      parts.unshift(s);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function getSection(el) {
    let cur = el;
    while (cur) {
      if (cur.tagName === 'SECTION' || cur.tagName === 'FOOTER' || cur.tagName === 'HEADER' || cur.tagName === 'NAV') {
        return cur.id || cur.className.split(/\s+/)[0] || cur.tagName.toLowerCase();
      }
      cur = cur.parentElement;
    }
    return 'body';
  }

  function truncate(s, n) { return s && s.length > n ? s.slice(0, n) + '...' : s; }

  function getComputedProps(el) {
    const cs = getComputedStyle(el);
    return {
      color: cs.color, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
      backgroundColor: cs.backgroundColor, padding: cs.padding, margin: cs.margin,
      display: cs.display, position: cs.position, border: cs.border,
      lineHeight: cs.lineHeight, textAlign: cs.textAlign
    };
  }

  function captureElement(el) {
    const rect = el.getBoundingClientRect();
    return {
      selector: getSelector(el),
      section: getSection(el),
      tagName: el.tagName,
      classes: Array.from(el.classList).filter(c => !c.startsWith('qa-feedback-')),
      id: el.id || '',
      textContent: truncate((el.textContent || '').trim(), 120),
      bbox: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      styles: getComputedProps(el)
    };
  }

  /* ===== Panel UI ===== */
  let panel, hoverOverlay, areaBox;

  function buildPanel() {
    console.log('[QA Feedback] Building panel');
    panel = ce('div', 'qa-feedback-panel');
    panel.style.position = 'fixed';
    panel.style.bottom = '20px';
    panel.style.right = '20px';
    panel.innerHTML = `
      <div class="qa-feedback-panel-inner">
        <div class="qa-feedback-panel-header" id="qaPanelHeader">
          <span>QA 검수 도구</span>
          <button class="qa-feedback-collapse-btn" id="qaCollapseBtn">\u2212</button>
        </div>
        <div class="qa-feedback-panel-body" id="qaPanelBody">
          <button class="qa-feedback-btn" id="qaToggleMode">
            <span class="qa-fb-icon">\uD83D\uDD0D</span> 검수 모드 OFF <span class="qa-shortcut-hint" style="font-size:10px;color:#64748b;margin-left:auto;">\u2325Q</span>
          </button>
          <div class="qa-feedback-sep"></div>
          <button class="qa-feedback-btn" id="qaModeElement" disabled>
            <span class="qa-fb-icon">\uD83D\uDCCC</span> 요소 선택 <span class="qa-feedback-badge-count" id="qaCount">0</span> <span class="qa-shortcut-hint" data-action="element" style="font-size:10px;color:#64748b;margin-left:auto;">1</span>
          </button>
          <button class="qa-feedback-btn" id="qaModeText" disabled>
            <span class="qa-fb-icon">\uD83D\uDCDD</span> 텍스트 선택 <span class="qa-shortcut-hint" data-action="text" style="font-size:10px;color:#64748b;margin-left:auto;">2</span>
          </button>
          <button class="qa-feedback-btn" id="qaModeArea" disabled>
            <span class="qa-fb-icon">\u25A2</span> 영역 선택 <span class="qa-shortcut-hint" data-action="area" style="font-size:10px;color:#64748b;margin-left:auto;">3</span>
          </button>
          <button class="qa-feedback-btn" id="qaAnimPause" disabled>
            <span class="qa-fb-icon">\u23F8\uFE0F</span> 애니메이션 중지
          </button>
          <div class="qa-feedback-sep"></div>
          <button class="qa-feedback-btn" id="qaExport">
            <span class="qa-fb-icon">\uD83D\uDCCB</span> 마크다운 출력 <span class="qa-shortcut-hint" data-action="export" style="font-size:10px;color:#64748b;margin-left:auto;">E</span>
          </button>
          <button class="qa-feedback-btn" id="qaMarkdownImport">
            <span class="qa-fb-icon">\uD83D\uDCCB</span> 마크다운 가져오기
          </button>
          <button class="qa-feedback-btn" id="qaReset" disabled>
            <span class="qa-fb-icon">\uD83D\uDDD1\uFE0F</span> 초기화 <span class="qa-shortcut-hint" data-action="reset" style="font-size:10px;color:#64748b;margin-left:auto;">R</span>
          </button>
          <div class="qa-feedback-sep"></div>
          <button class="qa-feedback-btn" id="qaSessionSave">
            <span class="qa-fb-icon">\uD83D\uDCBE</span> 세션 저장
          </button>
          <button class="qa-feedback-btn" id="qaSessionLoad">
            <span class="qa-fb-icon">\uD83D\uDCC2</span> 세션 불러오기
          </button>
          <div class="qa-feedback-sep"></div>
          <button class="qa-feedback-btn" id="qaAlertList">
            <span class="qa-fb-icon">\uD83D\uDD14</span> 캡처된 알림 (0)
          </button>
          <div class="qa-feedback-sep"></div>
          <button class="qa-feedback-btn" id="qaSettingsToggle">
            <span class="qa-fb-icon">\u2699\uFE0F</span> 단축키 설정
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(panel);

    hoverOverlay = ce('div', 'qa-feedback-hover-overlay');
    hoverOverlay.style.display = 'none';
    document.body.appendChild(hoverOverlay);

    areaBox = ce('div', 'qa-feedback-area-select');
    areaBox.style.display = 'none';
    document.body.appendChild(areaBox);

    qs('#qaCollapseBtn').onclick = toggleCollapse;
    qs('#qaToggleMode').onclick = toggleActive;
    qs('#qaModeElement').onclick = () => setMode('element');
    qs('#qaModeText').onclick = () => setMode('text');
    qs('#qaModeArea').onclick = () => setMode('area');
    qs('#qaAnimPause').onclick = toggleAnimPause;
    qs('#qaExport').onclick = showOutput;
    qs('#qaReset').onclick = resetAll;
    qs('#qaSessionSave').onclick = saveSession;
    qs('#qaSessionLoad').onclick = loadSessionList;
    qs('#qaAlertList').onclick = showAlertListPopup;
    qs('#qaMarkdownImport').onclick = showMarkdownImport;

    initPanelDrag();
  }

  function toggleCollapse() {
    STATE.panelCollapsed = !STATE.panelCollapsed;
    qs('#qaPanelBody').style.display = STATE.panelCollapsed ? 'none' : '';
    qs('#qaCollapseBtn').textContent = STATE.panelCollapsed ? '+' : '\u2212';
  }

  function toggleActive() {
    STATE.active = !STATE.active;
    const btn = qs('#qaToggleMode');
    btn.classList.toggle('active', STATE.active);
    btn.innerHTML = `<span class="qa-fb-icon">\uD83D\uDD0D</span> 검수 모드 ${STATE.active ? 'ON' : 'OFF'}`;
    const modeBtns = ['#qaModeElement','#qaModeText','#qaModeArea','#qaAnimPause','#qaReset'];
    modeBtns.forEach(s => { qs(s).disabled = !STATE.active; });
    if (STATE.active) {
      setMode('element');
    } else {
      hoverOverlay.style.display = 'none';
      document.body.style.cursor = '';
    }
    updateModeButtons();
  }

  function setMode(m) {
    STATE.mode = m;
    updateModeButtons();
    document.body.style.cursor = m === 'area' ? 'crosshair' : (STATE.active ? 'pointer' : '');
  }

  function updateModeButtons() {
    ['element','text','area'].forEach(m => {
      const id = '#qaMode' + m.charAt(0).toUpperCase() + m.slice(1);
      const btn = qs(id);
      if (btn) btn.classList.toggle('active', STATE.active && STATE.mode === m);
    });
  }

  function toggleAnimPause() {
    STATE.animPaused = !STATE.animPaused;
    document.documentElement.style.setProperty('--qa-anim', STATE.animPaused ? 'paused' : 'running');
    if (STATE.animPaused) {
      if (!qs('#qaAnimStyle')) {
        const s = ce('style');
        s.id = 'qaAnimStyle';
        s.textContent = '*, *::before, *::after { animation-play-state: paused !important; transition-duration: 0s !important; }';
        document.head.appendChild(s);
      }
    } else {
      const s = qs('#qaAnimStyle');
      if (s) s.remove();
    }
    qs('#qaAnimPause').classList.toggle('active', STATE.animPaused);
    qs('#qaAnimPause').innerHTML = `<span class="qa-fb-icon">\u23F8\uFE0F</span> 애니메이션 ${STATE.animPaused ? '재개' : '중지'}`;
  }

  function updateCount() {
    qs('#qaCount').textContent = STATE.feedbacks.length;
  }

  /* ===== Panel Drag ===== */
  function initPanelDrag() {
    const header = qs('#qaPanelHeader');
    let dragging = false, offX, offY;
    header.addEventListener('mousedown', e => {
      if (e.target.closest('.qa-feedback-collapse-btn')) return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      offX = e.clientX - rect.left;
      offY = e.clientY - rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      panel.style.left = (e.clientX - offX) + 'px';
      panel.style.top = (e.clientY - offY) + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  }

  /* ===== Event Handlers ===== */
  function isQaElement(el) {
    return el && (el.closest('.qa-feedback-panel') || el.closest('.qa-feedback-popup') || el.closest('.qa-feedback-review-popup') || el.closest('.qa-feedback-output-overlay') || el.closest('.qa-settings-overlay') || el.classList.contains('qa-feedback-hover-overlay') || el.classList.contains('qa-feedback-area-select') || el.classList.contains('qa-feedback-selected-overlay') || el.classList.contains('qa-feedback-number-badge') || el.classList.contains('qa-feedback-review-overlay') || el.classList.contains('qa-feedback-review-badge') || el.classList.contains('qa-feedback-toast'));
  }

  function onMouseMove(e) {
    if (!hoverOverlay) return;
    if (!STATE.active || STATE.mode !== 'element' || isQaElement(e.target)) {
      hoverOverlay.style.display = 'none';
      return;
    }
    const rect = e.target.getBoundingClientRect();
    hoverOverlay.style.display = 'block';
    hoverOverlay.style.left = rect.left + 'px';
    hoverOverlay.style.top = rect.top + 'px';
    hoverOverlay.style.width = rect.width + 'px';
    hoverOverlay.style.height = rect.height + 'px';
  }

  function onClick(e) {
    if (!STATE.active || isQaElement(e.target)) return;
    if (STATE.mode === 'element') {
      e.preventDefault();
      e.stopPropagation();
      if (hoverOverlay) hoverOverlay.style.display = 'none';
      showFeedbackPopup(e.target, e.shiftKey);
    }
  }

  function onMouseUp(e) {
    if (!STATE.active || STATE.mode !== 'text') return;
    const sel = window.getSelection();
    const text = sel.toString().trim();
    if (text.length > 0) {
      const anchorEl = sel.anchorNode.parentElement;
      if (!isQaElement(anchorEl)) {
        showFeedbackPopup(anchorEl, false, text);
      }
    }
  }

  function onAreaDown(e) {
    if (!areaBox || !STATE.active || STATE.mode !== 'area' || isQaElement(e.target)) return;
    e.preventDefault();
    STATE.dragStart = { x: e.clientX, y: e.clientY };
    areaBox.style.display = 'block';
    areaBox.style.left = e.clientX + 'px';
    areaBox.style.top = e.clientY + 'px';
    areaBox.style.width = '0';
    areaBox.style.height = '0';
  }
  function onAreaMove(e) {
    if (!areaBox || !STATE.dragStart) return;
    const x = Math.min(STATE.dragStart.x, e.clientX);
    const y = Math.min(STATE.dragStart.y, e.clientY);
    const w = Math.abs(e.clientX - STATE.dragStart.x);
    const h = Math.abs(e.clientY - STATE.dragStart.y);
    areaBox.style.left = x + 'px';
    areaBox.style.top = y + 'px';
    areaBox.style.width = w + 'px';
    areaBox.style.height = h + 'px';
  }
  function onAreaUp(e) {
    if (!areaBox || !STATE.dragStart) return;
    const x = Math.min(STATE.dragStart.x, e.clientX);
    const y = Math.min(STATE.dragStart.y, e.clientY);
    const w = Math.abs(e.clientX - STATE.dragStart.x);
    const h = Math.abs(e.clientY - STATE.dragStart.y);
    STATE.dragStart = null;
    areaBox.style.display = 'none';
    if (w > 10 && h > 10) {
      showFeedbackPopup(null, false, null, { x: Math.round(x + window.scrollX), y: Math.round(y + window.scrollY), w: Math.round(w), h: Math.round(h) });
    }
  }

  document.addEventListener('mousemove', e => { onMouseMove(e); onAreaMove(e); }, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('mouseup', onMouseUp, true);
  document.addEventListener('mousedown', onAreaDown, true);
  document.addEventListener('mouseup', onAreaUp, true);

  document.addEventListener('touchend', e => {
    if (!STATE.active || STATE.mode !== 'element' || isQaElement(e.target)) return;
    e.preventDefault();
    showFeedbackPopup(e.target, false);
  }, { passive: false });

  /* ===== Popup Drag Helper ===== */
  function makePopupDraggable(popup) {
    const header = popup.querySelector('.qa-feedback-popup-header') || popup.querySelector('.qa-feedback-review-popup-header');
    if (!header) return;
    let dragging = false, offX = 0, offY = 0;
    header.addEventListener('mousedown', e => {
      dragging = true;
      const rect = popup.getBoundingClientRect();
      offX = e.clientX - rect.left;
      offY = e.clientY - rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      popup.style.left = Math.max(0, e.clientX - offX) + 'px';
      popup.style.top = Math.max(0, e.clientY - offY) + 'px';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  }

  /* ===== Feedback Popup ===== */
  let currentPopup = null;

  function showFeedbackPopup(el, isShift, selectedText, areaRect) {
    if (currentPopup) currentPopup.remove();

    if (isShift && STATE.feedbacks.length > 0 && el) {
      const last = STATE.feedbacks[STATE.feedbacks.length - 1];
      if (!last.multiEls) last.multiEls = [];
      last.multiEls.push(captureElement(el));
      addOverlay(el, STATE.feedbacks.length);
      updateCount();
      saveFeedbacks();
      return;
    }

    const info = el ? captureElement(el) : null;
    const popup = ce('div', 'qa-feedback-popup');

    let posY = 100, posX = 100;
    if (el) {
      const r = el.getBoundingClientRect();
      posY = Math.min(r.bottom + 10, window.innerHeight - 300);
      posX = Math.min(r.left, window.innerWidth - 360);
    } else if (areaRect) {
      posY = Math.min(areaRect.y + areaRect.h + 10, window.innerHeight - 300);
      posX = Math.min(areaRect.x, window.innerWidth - 360);
    }
    if (posY < 10) posY = 10;
    if (posX < 10) posX = 10;

    popup.style.top = posY + 'px';
    popup.style.left = posX + 'px';

    const selectorText = info ? info.selector : '(\uC601\uC5ED \uC120\uD0DD)';
    const locationText = info ? info.section : 'x:' + areaRect.x + ' y:' + areaRect.y;
    const textPreview = selectedText ? `<div style="font-size:11px;color:#2563eb;margin-top:4px;">\uC120\uD0DD \uD14D\uC2A4\uD2B8: "${truncate(selectedText, 60)}"</div>` : '';

    popup.innerHTML = `
      <div class="qa-feedback-popup-header">
        <div class="qa-fb-sel">${selectorText}</div>
        <div class="qa-fb-loc">${locationText}</div>
        ${textPreview}
      </div>
      <div class="qa-feedback-type-tabs" id="qaTypeTabs">
        <button class="qa-feedback-type-tab active" data-type="UI">\uD83C\uDFA8 UI</button>
        <button class="qa-feedback-type-tab" data-type="\uAE30\uB2A5">\u2699\uFE0F \uAE30\uB2A5</button>
        <button class="qa-feedback-type-tab" data-type="\uD14D\uC2A4\uD2B8">\uD83D\uDCDD \uD14D\uC2A4\uD2B8</button>
      </div>
      <div class="qa-feedback-popup-body">
        <textarea placeholder="\uD53C\uB4DC\uBC31\uC744 \uC785\uB825\uD558\uC138\uC694..." id="qaFeedbackInput" autofocus></textarea>
      </div>
      <div class="qa-feedback-popup-footer">
        <button class="qa-fb-cancel" id="qaPopupCancel">\uCDE8\uC18C</button>
        <button class="qa-fb-save" id="qaPopupSave">\uC800\uC7A5</button>
      </div>
    `;

    document.body.appendChild(popup);
    currentPopup = popup;
    makePopupDraggable(popup);

    let selectedType = 'UI';
    qs('#qaTypeTabs', popup).querySelectorAll('.qa-feedback-type-tab').forEach(btn => {
      btn.onclick = () => {
        qs('#qaTypeTabs', popup).querySelectorAll('.qa-feedback-type-tab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        selectedType = btn.dataset.type;
      };
    });

    setTimeout(() => qs('#qaFeedbackInput').focus(), 50);

    qs('#qaPopupCancel').onclick = () => { popup.remove(); currentPopup = null; };
    qs('#qaPopupSave').onclick = () => {
      const fb = qs('#qaFeedbackInput').value.trim();
      if (!fb) { qs('#qaFeedbackInput').style.borderColor = '#ef4444'; return; }
      const entry = {
        id: STATE.nextId++,
        el: el,
        selector: info ? info.selector : null,
        section: info ? info.section : null,
        tagName: info ? info.tagName : null,
        classes: info ? info.classes : [],
        textContent: info ? info.textContent : null,
        bbox: info ? info.bbox : areaRect,
        styles: info ? info.styles : null,
        feedback: fb,
        selectedText: selectedText || null,
        areaBox: areaRect || null,
        fbType: selectedType,
      };
      STATE.feedbacks.push(entry);
      if (el) addOverlay(el, entry.id);
      if (areaRect) addAreaOverlay(areaRect, entry.id);
      updateCount();
      saveFeedbacks();
      popup.remove();
      currentPopup = null;
    };

    qs('#qaFeedbackInput').addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) qs('#qaPopupSave').click();
    });
  }

  /* ===== Overlays & Badges ===== */
  function addOverlay(el, id) {
    const rect = el.getBoundingClientRect();
    const ov = ce('div', 'qa-feedback-selected-overlay');
    ov.style.left = (rect.left + window.scrollX) + 'px';
    ov.style.top = (rect.top + window.scrollY) + 'px';
    ov.style.width = rect.width + 'px';
    ov.style.height = rect.height + 'px';
    ov.dataset.qaId = id;

    const badge = ce('div', 'qa-feedback-number-badge', id);
    badge.onclick = (e) => { e.stopPropagation(); e.preventDefault(); showEditPopup(id, ov); };
    ov.appendChild(badge);
    document.body.appendChild(ov);
  }

  function addAreaOverlay(rect, id) {
    const ov = ce('div', 'qa-feedback-selected-overlay');
    ov.style.left = rect.x + 'px';
    ov.style.top = rect.y + 'px';
    ov.style.width = rect.w + 'px';
    ov.style.height = rect.h + 'px';
    ov.style.borderColor = '#f59e0b';
    ov.style.background = 'rgba(245,158,11,0.06)';
    ov.dataset.qaId = id;

    const badge = ce('div', 'qa-feedback-number-badge', id);
    badge.style.background = '#f59e0b';
    badge.onclick = (e) => { e.stopPropagation(); e.preventDefault(); showEditPopup(id, ov); };
    ov.appendChild(badge);
    document.body.appendChild(ov);
  }

  function showEditPopup(id, overlayEl) {
    const entry = STATE.feedbacks.find(f => f.id === id);
    if (!entry) return;
    if (currentPopup) currentPopup.remove();

    const rect = overlayEl.getBoundingClientRect();
    const popup = ce('div', 'qa-feedback-popup');
    popup.style.top = Math.min(rect.bottom + 10, window.innerHeight - 250) + 'px';
    popup.style.left = Math.min(rect.left, window.innerWidth - 360) + 'px';

    const curType = entry.fbType || 'UI';
    popup.innerHTML = `
      <div class="qa-feedback-popup-header">
        <div class="qa-fb-sel">${entry.selector || '(\uC601\uC5ED \uC120\uD0DD)'}</div>
        <div class="qa-fb-loc">${entry.section || ''}</div>
      </div>
      <div class="qa-feedback-type-tabs" id="qaEditTypeTabs">
        <button class="qa-feedback-type-tab${curType==='UI'?' active':''}" data-type="UI">\uD83C\uDFA8 UI</button>
        <button class="qa-feedback-type-tab${curType==='\uAE30\uB2A5'?' active':''}" data-type="\uAE30\uB2A5">\u2699\uFE0F \uAE30\uB2A5</button>
        <button class="qa-feedback-type-tab${curType==='\uD14D\uC2A4\uD2B8'?' active':''}" data-type="\uD14D\uC2A4\uD2B8">\uD83D\uDCDD \uD14D\uC2A4\uD2B8</button>
      </div>
      <div class="qa-feedback-popup-body">
        <textarea id="qaFeedbackInput">${entry.feedback}</textarea>
      </div>
      <div class="qa-feedback-popup-footer">
        <button class="qa-fb-delete" id="qaPopupDelete">\uC0AD\uC81C</button>
        <button class="qa-fb-cancel" id="qaPopupCancel">\uCDE8\uC18C</button>
        <button class="qa-fb-save" id="qaPopupSave">\uC800\uC7A5</button>
      </div>
    `;
    document.body.appendChild(popup);
    currentPopup = popup;
    makePopupDraggable(popup);

    let editType = curType;
    qs('#qaEditTypeTabs', popup).querySelectorAll('.qa-feedback-type-tab').forEach(btn => {
      btn.onclick = () => {
        qs('#qaEditTypeTabs', popup).querySelectorAll('.qa-feedback-type-tab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        editType = btn.dataset.type;
      };
    });

    qs('#qaPopupCancel').onclick = () => { popup.remove(); currentPopup = null; };
    qs('#qaPopupSave').onclick = () => {
      entry.feedback = qs('#qaFeedbackInput').value.trim();
      entry.fbType = editType;
      saveFeedbacks();
      popup.remove(); currentPopup = null;
    };
    qs('#qaPopupDelete').onclick = () => {
      STATE.feedbacks = STATE.feedbacks.filter(f => f.id !== id);
      document.querySelectorAll(`[data-qa-id="${id}"]`).forEach(e => e.remove());
      updateCount();
      saveFeedbacks();
      popup.remove(); currentPopup = null;
    };
  }

  /* ===== Markdown Output ===== */
  function generateMarkdown(level) {
    const now = new Date();
    const dateStr = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0') + ' ' + String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    const page = location.pathname.split('/').pop() || 'index.html';

    let md = `# QA \uD53C\uB4DC\uBC31 \u2014 ${page}\n> \uAC80\uC218\uC77C: ${dateStr}\n> \uCD1D \uD53C\uB4DC\uBC31: ${STATE.feedbacks.length}\uAC74\n> \uC0C1\uC138\uB3C4: ${level}\n\n---\n\n`;

    STATE.feedbacks.forEach((fb, i) => {
      const num = i + 1;
      const sectionLabel = fb.section ? ` \u2014 ${fb.section}` : '';
      const tag = fb.tagName || '\uC601\uC5ED';
      const typeTag = fb.fbType ? `[${fb.fbType}] ` : '';
      md += `## ${circled(num)} ${typeTag}${tag}${sectionLabel}\n`;

      if (fb.selector) md += `- **\uC694\uC18C**: \`${fb.selector}\`\n`;
      if (fb.areaBox) md += `- **\uC601\uC5ED**: x:${fb.areaBox.x} y:${fb.areaBox.y} ${fb.areaBox.w}x${fb.areaBox.h}\n`;

      if (level !== 'compact') {
        if (fb.textContent) md += `- **\uD604\uC7AC \uD14D\uC2A4\uD2B8**: "${truncate(fb.textContent, 80)}"\n`;
        if (fb.selectedText) md += `- **\uC120\uD0DD \uD14D\uC2A4\uD2B8**: "${fb.selectedText}"\n`;
      }

      md += `- **\uD53C\uB4DC\uBC31**: ${fb.feedback}\n`;

      if (level === 'detailed' || level === 'forensic') {
        if (fb.bbox) md += `- **\uC704\uCE58**: x:${fb.bbox.x} y:${fb.bbox.y} ${fb.bbox.w}x${fb.bbox.h}\n`;
        if (fb.multiEls && fb.multiEls.length > 0) {
          md += `- **\uCD94\uAC00 \uC120\uD0DD \uC694\uC18C**: ${fb.multiEls.map(e => '`' + e.selector + '`').join(', ')}\n`;
        }
      }

      if (level === 'forensic' && fb.styles) {
        md += `- **\uACC4\uC0B0\uB41C \uC2A4\uD0C0\uC77C**:\n`;
        Object.entries(fb.styles).forEach(([k, v]) => {
          if (v && v !== 'normal' && v !== 'none' && v !== '0px' && v !== 'rgba(0, 0, 0, 0)' && v !== 'static') {
            md += `  - ${k}: \`${v}\`\n`;
          }
        });
      }

      md += '\n';
    });

    if (capturedAlerts.length > 0) {
      md += `## \uD83D\uDD14 \uCEA1\uCC98\uB41C \uC54C\uB9BC (${capturedAlerts.length}\uAC74)\n\n`;
      capturedAlerts.forEach((a, i) => {
        const time = new Date(a.timestamp);
        const timeStr = String(time.getHours()).padStart(2,'0') + ':' + String(time.getMinutes()).padStart(2,'0');
        const resultStr = a.type === 'confirm' ? ' \u2192 ' + (a.result ? '\uD655\uC778' : '\uCDE8\uC18C') : '';
        md += `- [${a.type}] "${a.message}"${resultStr} \u2014 ${timeStr}\n`;
      });
      md += '\n';
    }

    md += `---\n> \uC774 \uD53C\uB4DC\uBC31\uC744 \uD074\uB85C\uB4DC \uCF54\uB4DC\uC5D0 \uBD99\uC5EC\uB123\uC5B4 \uC218\uC815\uC744 \uC694\uCCAD\uD558\uC138\uC694.\n`;
    return md;
  }

  function generateDevRequest() {
    const now = new Date();
    const dateStr = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0');
    const page = location.pathname.split('/').pop() || 'index.html';

    let md = `# DEV-REQUEST \u2014 ${page}\n> \uC694\uCCAD\uC77C: ${dateStr}\n> \uCD1D \uD53C\uB4DC\uBC31: ${STATE.feedbacks.length}\uAC74\n\n---\n\n`;

    STATE.feedbacks.forEach((fb, i) => {
      const num = i + 1;
      const typeTag = fb.fbType || 'UI';
      const summary = fb.feedback.length > 30 ? fb.feedback.substring(0, 30) + '...' : fb.feedback;
      const categoryMap = { 'UI': '\uC2A4\uD0C0\uC77C/\uB808\uC774\uC544\uC6C3', '\uAE30\uB2A5': '\uB3D9\uC791/\uB85C\uC9C1', '\uD14D\uC2A4\uD2B8': '\uBB38\uAD6C' };
      const category = categoryMap[typeTag] || typeTag;

      md += `### BUG-${String(num).padStart(3,'0')}: [${typeTag}] ${summary}\n`;
      md += `- **\uC0C1\uD0DC**: \uD83D\uDCCB \uC694\uCCAD\n`;
      md += `- **\uC694\uCCAD\uC77C**: ${dateStr}\n`;
      md += `- **\uCE74\uD14C\uACE0\uB9AC**: ${category}\n`;
      md += `- **\uC11C\uBE44\uC2A4 \uBCF8\uC9C8 \uC5F0\uACB0**: (\uC218\uB3D9 \uC785\uB825)\n`;

      if (fb.selector) {
        md += `- **\uC218\uC815 \uC704\uCE58**: \`${fb.selector}\`\n`;
      } else if (fb.areaBox) {
        md += `- **\uC218\uC815 \uC704\uCE58**: \uC601\uC5ED x:${fb.areaBox.x} y:${fb.areaBox.y} ${fb.areaBox.w}x${fb.areaBox.h}\n`;
      }

      if (fb.textContent) {
        md += `- **\uD604\uC7AC \uC0C1\uD0DC**: "${fb.textContent.length > 60 ? fb.textContent.substring(0, 60) + '...' : fb.textContent}"\n`;
      }

      md += `- **\uC218\uC815 \uB0B4\uC6A9**: ${fb.feedback}\n`;
      md += `- **\uD14C\uC2A4\uD2B8 \uBC29\uBC95**: \uD574\uB2F9 \uC694\uC18C \uD655\uC778\n`;
      md += '\n---\n\n';
    });

    return md;
  }

  function circled(n) {
    const chars = '\u2460\u2461\u2462\u2463\u2464\u2465\u2466\u2467\u2468\u2469\u246A\u246B\u246C\u246D\u246E\u246F\u2470\u2471\u2472\u2473';
    return n <= 20 ? chars[n - 1] : '(' + n + ')';
  }

  function showOutput() {
    if (STATE.feedbacks.length === 0) {
      alert('\uD53C\uB4DC\uBC31\uC774 \uC5C6\uC2B5\uB2C8\uB2E4. \uC694\uC18C\uB97C \uC120\uD0DD\uD558\uACE0 \uD53C\uB4DC\uBC31\uC744 \uC785\uB825\uD574\uC8FC\uC138\uC694.');
      return;
    }

    const overlay = ce('div', 'qa-feedback-output-overlay');
    const md = generateMarkdown(STATE.detailLevel);

    let currentOutputTab = 'markdown';

    overlay.innerHTML = `
      <div class="qa-feedback-output-modal">
        <div class="qa-feedback-output-modal-header">
          <h3>\uCD9C\uB825 (${STATE.feedbacks.length}\uAC74)</h3>
          <button onclick="this.closest('.qa-feedback-output-overlay').remove()" style="background:none;border:none;font-size:18px;cursor:pointer;color:#94a3b8;">\u2715</button>
        </div>
        <div class="qa-feedback-output-tabs" id="qaOutputTabs" style="display:flex;gap:0;margin:0 16px;border-bottom:2px solid #e2e8f0;">
          <button data-tab="markdown" style="flex:1;padding:8px 0;font-size:13px;font-weight:600;border:none;background:none;cursor:pointer;border-bottom:2px solid #1e293b;margin-bottom:-2px;color:#1e293b;">\uB9C8\uD06C\uB2E4\uC6B4</button>
          <button data-tab="devrequest" style="flex:1;padding:8px 0;font-size:13px;font-weight:500;border:none;background:none;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-2px;color:#94a3b8;">DEV-REQUEST</button>
        </div>
        <div class="qa-feedback-output-levels" id="qaOutputLevels">
          <button data-level="compact">Compact</button>
          <button data-level="standard">Standard</button>
          <button data-level="detailed">Detailed</button>
          <button data-level="forensic">Forensic</button>
        </div>
        <div class="qa-feedback-output-pre">
          <pre id="qaOutputPre"></pre>
        </div>
        <div class="qa-feedback-output-actions">
          <button style="background:#f1f5f9;color:#475569;" onclick="this.closest('.qa-feedback-output-overlay').remove()">\uB2EB\uAE30</button>
          <button style="background:#1e293b;color:#fff;" id="qaCopyBtn">\uD074\uB9BD\uBCF4\uB4DC \uBCF5\uC0AC</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const pre = qs('#qaOutputPre', overlay);
    const levelsContainer = qs('#qaOutputLevels', overlay);
    pre.textContent = md;

    function updateOutputContent() {
      if (currentOutputTab === 'markdown') {
        pre.textContent = generateMarkdown(STATE.detailLevel);
      } else {
        pre.textContent = generateDevRequest();
      }
    }

    function updateTabStyles() {
      qs('#qaOutputTabs', overlay).querySelectorAll('button').forEach(btn => {
        const isActive = btn.dataset.tab === currentOutputTab;
        btn.style.borderBottomColor = isActive ? '#1e293b' : 'transparent';
        btn.style.color = isActive ? '#1e293b' : '#94a3b8';
        btn.style.fontWeight = isActive ? '600' : '500';
      });
      levelsContainer.style.display = currentOutputTab === 'markdown' ? '' : 'none';
    }

    // 탭 전환
    qs('#qaOutputTabs', overlay).querySelectorAll('button').forEach(btn => {
      btn.onclick = () => {
        currentOutputTab = btn.dataset.tab;
        updateTabStyles();
        updateOutputContent();
      };
    });

    // 상세도 레벨 (마크다운 탭에서만)
    levelsContainer.querySelectorAll('button').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.level === STATE.detailLevel);
      btn.onclick = () => {
        STATE.detailLevel = btn.dataset.level;
        levelsContainer.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
        updateOutputContent();
      };
    });

    qs('#qaCopyBtn', overlay).onclick = () => {
      const text = pre.textContent;
      navigator.clipboard.writeText(text).then(() => {
        qs('#qaCopyBtn', overlay).textContent = '\uBCF5\uC0AC \uC644\uB8CC!';
        setTimeout(() => { qs('#qaCopyBtn', overlay).textContent = '\uD074\uB9BD\uBCF4\uB4DC \uBCF5\uC0AC'; }, 1500);
      });
    };

    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  }

  /* ===== Reset ===== */
  async function resetAll() {
    if (!confirm('\uBAA8\uB4E0 \uD53C\uB4DC\uBC31\uC744 \uCD08\uAE30\uD654\uD558\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?')) return;
    STATE.feedbacks = [];
    STATE.nextId = 1;
    await chrome.storage.local.remove(STORAGE_KEY);
    document.querySelectorAll('.qa-feedback-selected-overlay, .qa-feedback-number-badge, .qa-feedback-area-select').forEach(e => {
      if (e !== areaBox) e.remove();
    });
    if (currentPopup) { currentPopup.remove(); currentPopup = null; }
    document.querySelectorAll('.qa-feedback-output-overlay').forEach(e => e.remove());
    hoverOverlay.style.display = 'none';
    updateCount();
  }

  /* ===== Session Manager ===== */
  async function saveSession() {
    if (STATE.feedbacks.length === 0) {
      alert('\uC800\uC7A5\uD560 \uD53C\uB4DC\uBC31\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.');
      return;
    }
    showSessionNamePopup();
  }

  function showSessionNamePopup() {
    const overlay = ce('div', 'qa-settings-overlay');
    const pageName = location.pathname.split('/').pop() || 'index.html';
    const today = new Date().toISOString().slice(0, 10);
    const defaultName = pageName + ' \u2014 ' + today;

    overlay.innerHTML = `
      <div class="qa-settings-modal" style="width:340px;">
        <div class="qa-settings-modal-header">
          <h3>\uD83D\uDCBE \uC138\uC158 \uC800\uC7A5</h3>
        </div>
        <div class="qa-settings-modal-body">
          <div style="margin-bottom:12px;font-size:13px;color:#94a3b8;">\uD53C\uB4DC\uBC31 ${STATE.feedbacks.length}\uAC74\uC744 \uC138\uC158\uC73C\uB85C \uC800\uC7A5\uD569\uB2C8\uB2E4.</div>
          <input type="text" id="qaSessionNameInput" value="${defaultName}" style="width:100%;padding:10px;border:1px solid #475569;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:13px;outline:none;" />
        </div>
        <div class="qa-settings-modal-footer">
          <button class="qa-settings-btn-close" id="qaSessionNameCancel">\uCDE8\uC18C</button>
          <button class="qa-settings-btn-save" id="qaSessionNameSave">\uC800\uC7A5</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const input = qs('#qaSessionNameInput', overlay);
    input.focus();
    input.select();

    qs('#qaSessionNameCancel', overlay).onclick = () => overlay.remove();
    qs('#qaSessionNameSave', overlay).onclick = async () => {
      const name = input.value.trim() || defaultName;
      const data = await getSessionsData();
      const feedbacksCopy = STATE.feedbacks.map(fb => ({ ...fb, el: null }));
      data.sessions.push({
        id: 'session-' + Date.now(),
        name: name,
        page: location.pathname,
        url: location.href,
        createdAt: new Date().toISOString(),
        status: 'open',
        feedbacks: feedbacksCopy,
        nextId: STATE.nextId
      });
      await saveSessionsData(data);
      overlay.remove();
      showToast('\uC138\uC158\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4.');
    };

    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') qs('#qaSessionNameSave', overlay).click();
      if (e.key === 'Escape') overlay.remove();
    });

    setTimeout(() => {
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    }, 100);
  }

  function showToast(msg) {
    const toast = ce('div', 'qa-feedback-toast', msg);
    document.body.appendChild(toast);
    setTimeout(() => { toast.style.opacity = '0'; toast.style.transition = 'opacity 0.3s'; }, 1500);
    setTimeout(() => toast.remove(), 1800);
  }

  async function loadSessionList() {
    const data = await getSessionsData();
    const removed = await cleanOldSessions(data);
    if (removed.length > 0) {
      showToast(removed.length + '\uAC1C\uC758 \uC624\uB798\uB41C \uC138\uC158(30\uC77C+)\uC774 \uC790\uB3D9 \uC0AD\uC81C\uB418\uC5C8\uC2B5\uB2C8\uB2E4.');
    }

    if (data.sessions.length === 0) {
      alert('\uC800\uC7A5\uB41C \uC138\uC158\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.');
      return;
    }
    showSessionListPopup(data);
  }

  function showSessionListPopup(data) {
    const overlay = ce('div', 'qa-settings-overlay');
    overlay.innerHTML = `
      <div class="qa-settings-modal" style="width:400px;max-height:80vh;display:flex;flex-direction:column;">
        <div class="qa-settings-modal-header">
          <h3>\uD83D\uDCC2 \uC800\uC7A5\uB41C \uC138\uC158</h3>
        </div>
        <div class="qa-settings-modal-body" id="qaSessionListBody" style="overflow-y:auto;flex:1;"></div>
        <div class="qa-settings-modal-footer">
          <button class="qa-settings-btn-close" id="qaSessionListClose">\uB2EB\uAE30</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    async function renderList() {
      const freshData = await getSessionsData();
      const body = qs('#qaSessionListBody', overlay);
      if (freshData.sessions.length === 0) {
        body.innerHTML = '<div style="text-align:center;color:#64748b;padding:20px;">\uC800\uC7A5\uB41C \uC138\uC158\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.</div>';
        return;
      }
      body.innerHTML = freshData.sessions.map((s, i) => {
        const date = s.createdAt ? s.createdAt.slice(0, 10) : '';
        const count = s.feedbacks ? s.feedbacks.length : 0;
        const statusColors = { open: '#22c55e', reviewing: '#f59e0b', closed: '#64748b' };
        const statusColor = statusColors[s.status] || '#64748b';
        return `
          <div style="padding:12px 0;border-bottom:1px solid #334155;">
            <div style="font-size:14px;font-weight:600;color:#e2e8f0;margin-bottom:4px;">\u25B8 ${s.name}</div>
            <div style="font-size:12px;color:#64748b;margin-bottom:8px;">
              ${count}\uAC74 \u00B7 ${date} \u00B7 <span style="color:${statusColor}">${s.status}</span>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="qa-settings-change qa-session-load" data-idx="${i}" style="border-color:#3b82f6;color:#3b82f6;">\uBD88\uB7EC\uC624\uAE30</button>
              <button class="qa-settings-change qa-session-review" data-idx="${i}" style="border-color:#f59e0b;color:#f59e0b;">\uC7AC\uAC80\uC218</button>
              <button class="qa-settings-change qa-session-delete" data-idx="${i}" style="border-color:#ef4444;color:#ef4444;">\uC0AD\uC81C</button>
            </div>
          </div>
        `;
      }).join('');

      body.querySelectorAll('.qa-session-load').forEach(btn => {
        btn.onclick = async () => {
          const idx = parseInt(btn.dataset.idx);
          const d = await getSessionsData();
          const session = d.sessions[idx];
          if (!session) return;
          restoreSessionFeedbacks(session);
          overlay.remove();
          showToast('\uC138\uC158 "\u200B' + session.name + '"\uC744 \uBD88\uB7EC\uC654\uC2B5\uB2C8\uB2E4.');
        };
      });

      body.querySelectorAll('.qa-session-review').forEach(btn => {
        btn.onclick = () => {
          const idx = parseInt(btn.dataset.idx);
          enterReviewMode(idx);
          overlay.remove();
        };
      });

      body.querySelectorAll('.qa-session-delete').forEach(btn => {
        btn.onclick = async () => {
          const idx = parseInt(btn.dataset.idx);
          const d = await getSessionsData();
          const session = d.sessions[idx];
          if (!session) return;
          if (!confirm('"' + session.name + '" \uC138\uC158\uC744 \uC0AD\uC81C\uD558\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?')) return;
          d.sessions.splice(idx, 1);
          await saveSessionsData(d);
          renderList();
        };
      });
    }

    renderList();

    qs('#qaSessionListClose', overlay).onclick = () => overlay.remove();
    setTimeout(() => {
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    }, 100);
  }

  /* ===== Review Mode ===== */
  async function enterReviewMode(sessionIdx) {
    const data = await getSessionsData();
    const session = data.sessions[sessionIdx];
    if (!session) return;

    if (STATE.feedbacks.length > 0) {
      STATE.savedFeedbacksBeforeReview = {
        feedbacks: STATE.feedbacks.map(fb => ({ ...fb, el: null })),
        nextId: STATE.nextId
      };
    }

    document.querySelectorAll('.qa-feedback-selected-overlay, .qa-feedback-review-overlay').forEach(e => e.remove());
    if (currentPopup) { currentPopup.remove(); currentPopup = null; }

    session.status = 'reviewing';
    if (!session.reviewCount) session.reviewCount = 0;
    session.reviewCount++;
    data.sessions[sessionIdx] = session;
    await saveSessionsData(data);

    STATE.reviewMode = true;
    STATE.reviewSessionId = session.id;
    STATE.feedbacks = session.feedbacks || [];
    STATE.nextId = session.nextId || STATE.feedbacks.length + 1;

    STATE.feedbacks.forEach(fb => {
      if (!fb.reviewStatus) fb.reviewStatus = null;
      if (!fb.reviewNote) fb.reviewNote = '';
    });

    STATE.feedbacks.forEach((fb, i) => {
      if (fb.selector) {
        const el = document.querySelector(fb.selector);
        if (el) {
          fb.el = el;
          addReviewOverlay(el, fb, i);
        } else {
          addReviewOverlayNotFound(fb, i);
        }
      } else if (fb.areaBox) {
        addReviewAreaOverlay(fb, i);
      }
    });

    updateCount();
    updateReviewPanel();
  }

  function addReviewOverlay(el, fb, idx) {
    const rect = el.getBoundingClientRect();
    const ov = ce('div', 'qa-feedback-review-overlay');
    ov.style.left = (rect.left + window.scrollX) + 'px';
    ov.style.top = (rect.top + window.scrollY) + 'px';
    ov.style.width = rect.width + 'px';
    ov.style.height = rect.height + 'px';
    ov.dataset.qaReviewIdx = idx;

    const badge = ce('div', 'qa-feedback-review-badge', (idx + 1));
    updateBadgeStatus(badge, fb.reviewStatus);
    badge.onclick = (e) => { e.stopPropagation(); e.preventDefault(); showReviewPopup(fb, idx, ov); };
    ov.appendChild(badge);
    document.body.appendChild(ov);
  }

  function addReviewOverlayNotFound(fb, idx) {
    const bbox = fb.bbox || { x: 100, y: 100 + idx * 40, w: 100, h: 30 };
    const ov = ce('div', 'qa-feedback-review-overlay not-found');
    ov.style.left = (bbox.x + window.scrollX) + 'px';
    ov.style.top = (bbox.y + window.scrollY) + 'px';
    ov.style.width = bbox.w + 'px';
    ov.style.height = bbox.h + 'px';
    ov.dataset.qaReviewIdx = idx;

    const badge = ce('div', 'qa-feedback-review-badge not-found', (idx + 1));
    badge.onclick = (e) => { e.stopPropagation(); e.preventDefault(); showReviewPopup(fb, idx, ov); };
    ov.appendChild(badge);
    document.body.appendChild(ov);
  }

  function addReviewAreaOverlay(fb, idx) {
    const rect = fb.areaBox;
    const ov = ce('div', 'qa-feedback-review-overlay');
    ov.style.left = rect.x + 'px';
    ov.style.top = rect.y + 'px';
    ov.style.width = rect.w + 'px';
    ov.style.height = rect.h + 'px';
    ov.dataset.qaReviewIdx = idx;

    const badge = ce('div', 'qa-feedback-review-badge', (idx + 1));
    updateBadgeStatus(badge, fb.reviewStatus);
    badge.onclick = (e) => { e.stopPropagation(); e.preventDefault(); showReviewPopup(fb, idx, ov); };
    ov.appendChild(badge);
    document.body.appendChild(ov);
  }

  function updateBadgeStatus(badge, status) {
    badge.classList.remove('fixed', 'not-fixed', 'not-found');
    if (status === 'fixed') badge.classList.add('fixed');
    else if (status === 'not-fixed') badge.classList.add('not-fixed');
  }

  function showReviewPopup(fb, idx, overlayEl) {
    if (currentPopup) currentPopup.remove();

    const rect = overlayEl.getBoundingClientRect();
    const popup = ce('div', 'qa-feedback-review-popup');
    const posY = Math.min(rect.bottom + 10, window.innerHeight - 320);
    const posX = Math.min(rect.left, window.innerWidth - 340);
    popup.style.top = Math.max(10, posY) + 'px';
    popup.style.left = Math.max(10, posX) + 'px';

    const typeTag = fb.fbType ? `[${fb.fbType}] ` : '';
    const tag = fb.tagName || '\uC601\uC5ED';
    const sectionLabel = fb.section ? ' \u2014 ' + fb.section : '';
    const notFoundMsg = (!fb.selector || document.querySelector(fb.selector)) ? '' : '<div style="color:#f59e0b;font-size:11px;margin-top:4px;">\u26A0\uFE0F \uC694\uC18C\uB97C \uCC3E\uC744 \uC218 \uC5C6\uC74C</div>';

    const curStatus = fb.reviewStatus || '';
    popup.innerHTML = `
      <div class="qa-feedback-review-popup-header">
        <div style="font-size:14px;font-weight:600;">${circled(idx + 1)} ${typeTag}${tag}${sectionLabel}</div>
        <div style="font-size:12px;color:#64748b;margin-top:4px;">\uC6D0\uBCF8 \uD53C\uB4DC\uBC31: "${truncate(fb.feedback, 60)}"</div>
        ${notFoundMsg}
      </div>
      <div class="qa-feedback-review-popup-body">
        <div class="qa-review-radio-group">
          <label class="qa-review-radio${curStatus === 'fixed' ? ' selected' : ''}">
            <input type="radio" name="qaReviewStatus" value="fixed" ${curStatus === 'fixed' ? 'checked' : ''} />
            \u2705 \uC218\uC815\uB428
          </label>
          <label class="qa-review-radio${curStatus === 'not-fixed' ? ' selected' : ''}">
            <input type="radio" name="qaReviewStatus" value="not-fixed" ${curStatus === 'not-fixed' ? 'checked' : ''} />
            \u274C \uBBF8\uC218\uC815
          </label>
        </div>
        <div style="margin-top:10px;">
          <div style="font-size:12px;color:#64748b;margin-bottom:4px;">\uBA54\uBAA8:</div>
          <textarea id="qaReviewNote" style="width:100%;min-height:50px;border:1px solid #e2e8f0;border-radius:8px;padding:8px;font-size:13px;font-family:inherit;resize:vertical;outline:none;">${fb.reviewNote || ''}</textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:10px;">
          <button id="qaReviewConfirm" style="padding:7px 16px;border-radius:8px;font-size:13px;font-weight:500;cursor:pointer;border:none;background:#2563eb;color:#fff;">\uD655\uC778</button>
        </div>
      </div>
    `;

    document.body.appendChild(popup);
    currentPopup = popup;
    makePopupDraggable(popup);

    popup.querySelectorAll('.qa-review-radio').forEach(label => {
      label.onclick = () => {
        popup.querySelectorAll('.qa-review-radio').forEach(l => l.classList.remove('selected'));
        label.classList.add('selected');
        label.querySelector('input').checked = true;
      };
    });

    qs('#qaReviewConfirm', popup).onclick = () => {
      const checked = popup.querySelector('input[name="qaReviewStatus"]:checked');
      fb.reviewStatus = checked ? checked.value : null;
      fb.reviewNote = qs('#qaReviewNote', popup).value.trim();

      const badge = overlayEl.querySelector('.qa-feedback-review-badge');
      if (badge) updateBadgeStatus(badge, fb.reviewStatus);

      saveReviewState();

      popup.remove();
      currentPopup = null;
    };
  }

  async function saveReviewState() {
    if (!STATE.reviewSessionId) return;
    const data = await getSessionsData();
    const session = data.sessions.find(s => s.id === STATE.reviewSessionId);
    if (!session) return;
    session.feedbacks = STATE.feedbacks.map(fb => ({ ...fb, el: null }));
    session.nextId = STATE.nextId;
    await saveSessionsData(data);
  }

  function updateReviewPanel() {
    ['#qaReviewCancel', '#qaReviewComplete', '#qaReviewSep'].forEach(id => {
      const el = qs(id);
      if (el) el.remove();
    });

    if (STATE.reviewMode) {
      const body = qs('#qaPanelBody');
      const settingsBtn = qs('#qaSettingsToggle');
      const sep = ce('div', 'qa-feedback-sep');
      sep.id = 'qaReviewSep';

      const cancelBtn = ce('button', 'qa-feedback-btn');
      cancelBtn.id = 'qaReviewCancel';
      cancelBtn.style.color = '#94a3b8';
      cancelBtn.innerHTML = '<span class="qa-fb-icon">\u274C</span> \uC7AC\uAC80\uC218 \uCDE8\uC18C';
      cancelBtn.onclick = cancelReview;

      const completeBtn = ce('button', 'qa-feedback-btn review-complete');
      completeBtn.id = 'qaReviewComplete';
      completeBtn.innerHTML = '<span class="qa-fb-icon">\uD83D\uDCCB</span> \uC7AC\uAC80\uC218 \uC644\uB8CC';
      completeBtn.onclick = completeReview;

      body.insertBefore(sep, settingsBtn.previousElementSibling);
      body.insertBefore(cancelBtn, sep.nextSibling);
      body.insertBefore(completeBtn, cancelBtn.nextSibling);
    }
  }

  async function completeReview() {
    const md = await generateReviewMarkdown();
    const devReq = generateNotFixedDevRequest();
    let currentReviewTab = 'report';

    const overlay = ce('div', 'qa-feedback-output-overlay');
    overlay.innerHTML = `
      <div class="qa-feedback-output-modal">
        <div class="qa-feedback-output-modal-header">
          <h3>\uC7AC\uAC80\uC218 \uB9AC\uD3EC\uD2B8</h3>
          <button onclick="this.closest('.qa-feedback-output-overlay').remove()" style="background:none;border:none;font-size:18px;cursor:pointer;color:#94a3b8;">\u2715</button>
        </div>
        <div class="qa-feedback-review-tabs" id="qaReviewTabs" style="display:flex;gap:0;margin:0 16px;border-bottom:2px solid #e2e8f0;">
          <button data-tab="report" style="flex:1;padding:8px 0;font-size:13px;font-weight:600;border:none;background:none;cursor:pointer;border-bottom:2px solid #1e293b;margin-bottom:-2px;color:#1e293b;">\uB9AC\uD3EC\uD2B8</button>
          <button data-tab="devrequest" style="flex:1;padding:8px 0;font-size:13px;font-weight:500;border:none;background:none;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-2px;color:#94a3b8;">\uBBF8\uC218\uC815 DEV-REQUEST</button>
        </div>
        <div class="qa-feedback-output-pre">
          <pre id="qaReviewOutputPre"></pre>
        </div>
        <div class="qa-feedback-output-actions">
          <button style="background:#f1f5f9;color:#475569;" onclick="this.closest('.qa-feedback-output-overlay').remove()">\uB2EB\uAE30</button>
          <button style="background:#1e293b;color:#fff;" id="qaReviewCopyBtn">\uD074\uB9BD\uBCF4\uB4DC \uBCF5\uC0AC</button>
          <button style="background:#f59e0b;color:#fff;" id="qaReviewFinishBtn">\uC7AC\uAC80\uC218 \uC885\uB8CC</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const pre = qs('#qaReviewOutputPre', overlay);
    pre.textContent = md;

    // 탭 전환
    qs('#qaReviewTabs', overlay).querySelectorAll('button').forEach(btn => {
      btn.onclick = () => {
        currentReviewTab = btn.dataset.tab;
        pre.textContent = currentReviewTab === 'report' ? md : devReq;
        qs('#qaReviewTabs', overlay).querySelectorAll('button').forEach(b => {
          const isActive = b.dataset.tab === currentReviewTab;
          b.style.borderBottomColor = isActive ? '#1e293b' : 'transparent';
          b.style.color = isActive ? '#1e293b' : '#94a3b8';
          b.style.fontWeight = isActive ? '600' : '500';
        });
      };
    });

    qs('#qaReviewCopyBtn', overlay).onclick = () => {
      const text = pre.textContent;
      navigator.clipboard.writeText(text).then(() => {
        qs('#qaReviewCopyBtn', overlay).textContent = '\uBCF5\uC0AC \uC644\uB8CC!';
        setTimeout(() => { qs('#qaReviewCopyBtn', overlay).textContent = '\uD074\uB9BD\uBCF4\uB4DC \uBCF5\uC0AC'; }, 1500);
      });
    };

    qs('#qaReviewFinishBtn', overlay).onclick = async () => {
      const text = pre.textContent;
      await navigator.clipboard.writeText(text);
      showToast('\uB9AC\uD3EC\uD2B8\uAC00 \uD074\uB9BD\uBCF4\uB4DC\uC5D0 \uBCF5\uC0AC\uB418\uC5C8\uC2B5\uB2C8\uB2E4.');
      overlay.remove();

      const data = await getSessionsData();
      const sessionIdx = data.sessions.findIndex(s => s.id === STATE.reviewSessionId);
      if (sessionIdx !== -1) {
        if (confirm('\uC138\uC158\uC744 \uC0AD\uC81C\uD558\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?')) {
          data.sessions.splice(sessionIdx, 1);
        } else {
          data.sessions[sessionIdx].status = 'closed';
          data.sessions[sessionIdx].feedbacks = STATE.feedbacks.map(fb => ({ ...fb, el: null }));
        }
        await saveSessionsData(data);
      }
      exitReviewMode();
    };

    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  }

  async function generateReviewMarkdown() {
    const now = new Date();
    const dateStr = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0') + ' ' + String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    const page = location.pathname.split('/').pop() || 'index.html';

    const data = await getSessionsData();
    const session = data.sessions.find(s => s.id === STATE.reviewSessionId);
    const createdAt = session ? session.createdAt.replace('T', ' ').slice(0, 16) : '';
    const reviewCount = session ? (session.reviewCount || 1) : 1;

    const total = STATE.feedbacks.length;
    const fixedCount = STATE.feedbacks.filter(fb => fb.reviewStatus === 'fixed').length;
    const notFixedCount = STATE.feedbacks.filter(fb => fb.reviewStatus === 'not-fixed').length;
    const notFoundCount = STATE.feedbacks.filter(fb => !fb.reviewStatus && !fb.el && fb.selector).length;
    const pct = (n) => total > 0 ? Math.round(n / total * 100) : 0;

    let md = `# QA \uC7AC\uAC80\uC218 \uB9AC\uD3EC\uD2B8 \u2014 ${page}\n`;
    md += `> \uAC80\uC218 \uCC28\uC218: ${reviewCount}\uCC28 \uC7AC\uAC80\uC218\n`;
    md += `> \uC6D0\uBCF8 \uAC80\uC218\uC77C: ${createdAt}\n`;
    md += `> \uC7AC\uAC80\uC218\uC77C: ${dateStr}\n`;
    md += `> \uACB0\uACFC \uC694\uC57D: \u2705 ${fixedCount}\uAC74 \uC218\uC815\uB428 (${pct(fixedCount)}%) / \u274C ${notFixedCount}\uAC74 \uBBF8\uC218\uC815 (${pct(notFixedCount)}%)`;
    if (notFoundCount > 0) md += ` / \u26A0\uFE0F ${notFoundCount}\uAC74 \uC694\uC18C \uBBBB \uCC3E\uC74C (${pct(notFoundCount)}%)`;
    md += `\n\n---\n\n`;

    // 통계 테이블
    md += `## \uD83D\uDCCA \uD1B5\uACC4\n\n`;
    md += `| \uC0C1\uD0DC | \uAC74\uC218 | \uBE44\uC728 |\n`;
    md += `|------|------|------|\n`;
    md += `| \u2705 \uC218\uC815\uB428 | ${fixedCount} | ${pct(fixedCount)}% |\n`;
    md += `| \u274C \uBBF8\uC218\uC815 | ${notFixedCount} | ${pct(notFixedCount)}% |\n`;
    if (notFoundCount > 0) md += `| \u26A0\uFE0F \uC694\uC18C \uBBBB \uCC3E\uC74C | ${notFoundCount} | ${pct(notFoundCount)}% |\n`;
    md += `\n---\n\n`;

    // 항목별 상세
    STATE.feedbacks.forEach((fb, i) => {
      const num = i + 1;
      const typeTag = fb.fbType ? `[${fb.fbType}] ` : '';
      const tag = fb.tagName || '\uC601\uC5ED';
      const sectionLabel = fb.section ? ' \u2014 ' + fb.section : '';
      md += `## ${circled(num)} ${typeTag}${tag}${sectionLabel}\n`;
      if (fb.selector) md += `- **\uC694\uC18C**: \`${fb.selector}\`\n`;
      if (fb.areaBox) md += `- **\uC601\uC5ED**: x:${fb.areaBox.x} y:${fb.areaBox.y} ${fb.areaBox.w}x${fb.areaBox.h}\n`;
      md += `- **\uC6D0\uBCF8 \uD53C\uB4DC\uBC31**: ${fb.feedback}\n`;

      if (fb.reviewStatus === 'fixed') {
        md += `- **\uC7AC\uAC80\uC218 \uACB0\uACFC**: \u2705 \uC218\uC815\uB428\n`;
      } else if (fb.reviewStatus === 'not-fixed') {
        md += `- **\uC7AC\uAC80\uC218 \uACB0\uACFC**: \u274C \uBBF8\uC218\uC815\n`;
      } else {
        md += `- **\uC7AC\uAC80\uC218 \uACB0\uACFC**: \u2753 \uBBF8\uD655\uC778\n`;
      }

      if (fb.reviewNote) md += `- **\uC7AC\uAC80\uC218 \uBA54\uBAA8**: ${fb.reviewNote}\n`;
      md += '\n';
    });

    // 캡처된 알림 (F-4 연동)
    if (capturedAlerts.length > 0) {
      md += `---\n\n## \uD83D\uDD14 \uCEA1\uCC98\uB41C \uC54C\uB9BC (${capturedAlerts.length}\uAC74)\n\n`;
      capturedAlerts.forEach((a) => {
        const time = new Date(a.timestamp);
        const timeStr = String(time.getHours()).padStart(2,'0') + ':' + String(time.getMinutes()).padStart(2,'0');
        const resultStr = a.type === 'confirm' ? ' \u2192 ' + (a.result ? '\uD655\uC778' : '\uCDE8\uC18C') : '';
        md += `- [${a.type}] "${a.message}"${resultStr} \u2014 ${timeStr}\n`;
      });
      md += '\n';
    }

    md += `---\n> \uC774 \uB9AC\uD3EC\uD2B8\uB97C \uD074\uB85C\uB4DC \uCF54\uB4DC\uC5D0 \uBD99\uC5EC\uB123\uC5B4 \uBBF8\uC218\uC815 \uD56D\uBAA9\uC758 \uC218\uC815\uC744 \uC694\uCCAD\uD558\uC138\uC694.\n`;
    return md;
  }

  function generateNotFixedDevRequest() {
    const notFixed = STATE.feedbacks.filter(fb => fb.reviewStatus === 'not-fixed');
    if (notFixed.length === 0) return '(\uBBF8\uC218\uC815 \uD56D\uBAA9\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.)';

    const now = new Date();
    const dateStr = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0');
    const page = location.pathname.split('/').pop() || 'index.html';

    let md = `# DEV-REQUEST (\uBBF8\uC218\uC815 \uD56D\uBAA9) \u2014 ${page}\n> \uC694\uCCAD\uC77C: ${dateStr}\n> \uBBF8\uC218\uC815: ${notFixed.length}\uAC74\n\n---\n\n`;

    notFixed.forEach((fb, i) => {
      const num = i + 1;
      const typeTag = fb.fbType || 'UI';
      const summary = fb.feedback.length > 30 ? fb.feedback.substring(0, 30) + '...' : fb.feedback;
      const categoryMap = { 'UI': '\uC2A4\uD0C0\uC77C/\uB808\uC774\uC544\uC6C3', '\uAE30\uB2A5': '\uB3D9\uC791/\uB85C\uC9C1', '\uD14D\uC2A4\uD2B8': '\uBB38\uAD6C' };
      const category = categoryMap[typeTag] || typeTag;

      md += `### BUG-${String(num).padStart(3,'0')}: [${typeTag}] ${summary}\n`;
      md += `- **\uC0C1\uD0DC**: \uD83D\uDCCB \uC694\uCCAD\n`;
      md += `- **\uC694\uCCAD\uC77C**: ${dateStr}\n`;
      md += `- **\uCE74\uD14C\uACE0\uB9AC**: ${category}\n`;
      md += `- **\uC11C\uBE44\uC2A4 \uBCF8\uC9C8 \uC5F0\uACB0**: (\uC218\uB3D9 \uC785\uB825)\n`;

      if (fb.selector) {
        md += `- **\uC218\uC815 \uC704\uCE58**: \`${fb.selector}\`\n`;
      } else if (fb.areaBox) {
        md += `- **\uC218\uC815 \uC704\uCE58**: \uC601\uC5ED x:${fb.areaBox.x} y:${fb.areaBox.y} ${fb.areaBox.w}x${fb.areaBox.h}\n`;
      }

      if (fb.textContent) {
        md += `- **\uD604\uC7AC \uC0C1\uD0DC**: "${fb.textContent.length > 60 ? fb.textContent.substring(0, 60) + '...' : fb.textContent}"\n`;
      }

      md += `- **\uC218\uC815 \uB0B4\uC6A9**: ${fb.feedback}\n`;
      if (fb.reviewNote) md += `- **\uC7AC\uAC80\uC218 \uBA54\uBAA8**: ${fb.reviewNote}\n`;
      md += `- **\uD14C\uC2A4\uD2B8 \uBC29\uBC95**: \uD574\uB2F9 \uC694\uC18C \uD655\uC778\n`;
      md += '\n---\n\n';
    });

    return md;
  }

  async function cancelReview() {
    const data = await getSessionsData();
    const session = data.sessions.find(s => s.id === STATE.reviewSessionId);
    if (session) {
      session.status = 'open';
      await saveSessionsData(data);
    }
    exitReviewMode();
    showToast('\uC7AC\uAC80\uC218\uAC00 \uCDE8\uC18C\uB418\uC5C8\uC2B5\uB2C8\uB2E4.');
  }

  function exitReviewMode() {
    STATE.reviewMode = false;
    STATE.reviewSessionId = null;

    document.querySelectorAll('.qa-feedback-review-overlay').forEach(e => e.remove());

    ['#qaReviewCancel', '#qaReviewComplete', '#qaReviewSep'].forEach(id => {
      const el = qs(id);
      if (el) el.remove();
    });

    if (STATE.savedFeedbacksBeforeReview) {
      STATE.feedbacks = STATE.savedFeedbacksBeforeReview.feedbacks;
      STATE.nextId = STATE.savedFeedbacksBeforeReview.nextId;
      STATE.savedFeedbacksBeforeReview = null;
      STATE.feedbacks.forEach(fb => {
        if (fb.selector) {
          const el = document.querySelector(fb.selector);
          if (el) { fb.el = el; addOverlay(el, fb.id); }
        } else if (fb.areaBox) {
          addAreaOverlay(fb.areaBox, fb.id);
        }
      });
    } else {
      STATE.feedbacks = [];
      STATE.nextId = 1;
    }

    updateCount();
    saveFeedbacks();
  }

  function restoreSessionFeedbacks(session) {
    document.querySelectorAll('.qa-feedback-selected-overlay').forEach(e => {
      if (e !== areaBox) e.remove();
    });
    if (currentPopup) { currentPopup.remove(); currentPopup = null; }

    STATE.feedbacks = session.feedbacks || [];
    STATE.nextId = session.nextId || STATE.feedbacks.length + 1;

    STATE.feedbacks.forEach(fb => {
      if (fb.selector) {
        const el = document.querySelector(fb.selector);
        if (el) {
          fb.el = el;
          addOverlay(el, fb.id);
        }
      } else if (fb.areaBox) {
        addAreaOverlay(fb.areaBox, fb.id);
      }
    });

    updateCount();
    saveFeedbacks();
  }

  /* ===== Markdown Import ===== */
  function parseMarkdown(md) {
    const feedbacks = [];
    const sections = md.split(/^## /m).slice(1);

    sections.forEach(section => {
      const lines = section.split('\n');
      const headerLine = lines[0] || '';

      const headerMatch = headerLine.match(/^[\u2460\u2461\u2462\u2463\u2464\u2465\u2466\u2467\u2468\u2469\u246A\u246B\u246C\u246D\u246E\u246F\u2470\u2471\u2472\u2473\(\d+\)]+\s*(?:\[([^\]]*)\]\s*)?(\S+)?(?:\s*\u2014\s*(.+))?/);
      const fbType = headerMatch ? (headerMatch[1] || 'UI') : 'UI';
      const tagName = headerMatch ? (headerMatch[2] || null) : null;
      const sectionName = headerMatch ? (headerMatch[3] || '').trim() || null : null;

      let selector = null;
      let feedback = null;
      let areaBox = null;
      let textContent = null;

      lines.forEach(line => {
        const selectorMatch = line.match(/^\- \*\*\uC694\uC18C\*\*:\s*`([^`]+)`/);
        if (selectorMatch) selector = selectorMatch[1];

        const feedbackMatch = line.match(/^\- \*\*\uD53C\uB4DC\uBC31\*\*:\s*(.+)/);
        if (feedbackMatch) feedback = feedbackMatch[1].trim();

        const areaMatch = line.match(/^\- \*\*\uC601\uC5ED\*\*:\s*x:(\d+)\s*y:(\d+)\s*(\d+)x(\d+)/);
        if (areaMatch) areaBox = { x: +areaMatch[1], y: +areaMatch[2], w: +areaMatch[3], h: +areaMatch[4] };

        const textMatch = line.match(/^\- \*\*\uD604\uC7AC \uD14D\uC2A4\uD2B8\*\*:\s*"([^"]*)"/);
        if (textMatch) textContent = textMatch[1];
      });

      if (feedback && (selector || areaBox)) {
        feedbacks.push({ selector, feedback, fbType, tagName, section: sectionName, areaBox, textContent });
      }
    });

    return feedbacks;
  }

  function showMarkdownImport() {
    const overlay = ce('div', 'qa-settings-overlay');
    overlay.innerHTML = `
      <div class="qa-settings-modal" style="width:480px;max-height:80vh;display:flex;flex-direction:column;">
        <div class="qa-settings-modal-header">
          <h3>\uD83D\uDCCB \uB9C8\uD06C\uB2E4\uC6B4 \uAC00\uC838\uC624\uAE30</h3>
        </div>
        <div class="qa-settings-modal-body" style="flex:1;">
          <div style="font-size:12px;color:#94a3b8;margin-bottom:8px;">QA \uD53C\uB4DC\uBC31 \uB9C8\uD06C\uB2E4\uC6B4\uC744 \uBD99\uC5EC\uB123\uC73C\uC138\uC694.</div>
          <textarea id="qaImportTextarea" style="width:100%;min-height:200px;padding:10px;border:1px solid #475569;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:12px;font-family:'SF Mono',Menlo,monospace;outline:none;resize:vertical;" placeholder="# QA \uD53C\uB4DC\uBC31 \u2014 demo.html\n...\n\n\uC5EC\uAE30\uC5D0 \uBD99\uC5EC\uB123\uAE30"></textarea>
          <label style="display:flex;align-items:center;gap:6px;margin-top:10px;font-size:12px;color:#94a3b8;cursor:pointer;">
            <input type="checkbox" id="qaImportReviewMode" style="accent-color:#f59e0b;" />
            \uAC00\uC838\uC628 \uD6C4 \uC7AC\uAC80\uC218 \uBAA8\uB4DC\uB85C \uC9C4\uC785
          </label>
        </div>
        <div class="qa-settings-modal-footer">
          <button class="qa-settings-btn-close" id="qaImportCancel">\uCDE8\uC18C</button>
          <button class="qa-settings-btn-save" id="qaImportConfirm">\uAC00\uC838\uC624\uAE30</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const textarea = qs('#qaImportTextarea', overlay);
    textarea.focus();

    qs('#qaImportCancel', overlay).onclick = () => overlay.remove();
    qs('#qaImportConfirm', overlay).onclick = async () => {
      const md = textarea.value.trim();
      if (!md) { textarea.style.borderColor = '#ef4444'; return; }

      const parsed = parseMarkdown(md);
      if (parsed.length === 0) {
        alert('\uD53C\uB4DC\uBC31\uC744 \uD30C\uC2F1\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4. \uB9C8\uD06C\uB2E4\uC6B4 \uD615\uC2DD\uC744 \uD655\uC778\uD574\uC8FC\uC138\uC694.');
        return;
      }

      const enterReview = qs('#qaImportReviewMode', overlay).checked;
      overlay.remove();

      document.querySelectorAll('.qa-feedback-selected-overlay').forEach(e => {
        if (e !== areaBox) e.remove();
      });
      if (currentPopup) { currentPopup.remove(); currentPopup = null; }

      STATE.feedbacks = [];
      STATE.nextId = 1;
      let restored = 0;

      parsed.forEach(p => {
        const id = STATE.nextId++;
        const fb = {
          id: id,
          el: null,
          selector: p.selector,
          section: p.section,
          tagName: p.tagName,
          classes: [],
          textContent: p.textContent || null,
          bbox: null,
          styles: null,
          feedback: p.feedback,
          selectedText: null,
          areaBox: p.areaBox || null,
          fbType: p.fbType,
        };

        if (p.selector) {
          const el = document.querySelector(p.selector);
          if (el) {
            fb.el = el;
            fb.bbox = { x: Math.round(el.getBoundingClientRect().x), y: Math.round(el.getBoundingClientRect().y), w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) };
            addOverlay(el, id);
            restored++;
          }
        } else if (p.areaBox) {
          addAreaOverlay(p.areaBox, id);
          restored++;
        }

        STATE.feedbacks.push(fb);
      });

      updateCount();
      await saveFeedbacks();
      showToast(parsed.length + '\uAC74\uC758 \uD53C\uB4DC\uBC31\uC744 \uAC00\uC838\uC654\uC2B5\uB2C8\uB2E4. (' + restored + '\uAC74 \uBCF5\uC6D0 \uC131\uACF5)');

      if (enterReview) {
        const data = await getSessionsData();
        const pageName = location.pathname.split('/').pop() || 'index.html';
        const sessionObj = {
          id: 'session-' + Date.now(),
          name: pageName + ' \u2014 \uAC00\uC838\uC624\uAE30',
          page: location.pathname,
          url: location.href,
          createdAt: new Date().toISOString(),
          status: 'open',
          feedbacks: STATE.feedbacks.map(fb => ({ ...fb, el: null })),
          nextId: STATE.nextId
        };
        data.sessions.push(sessionObj);
        await saveSessionsData(data);
        const idx = data.sessions.length - 1;

        document.querySelectorAll('.qa-feedback-selected-overlay').forEach(e => {
          if (e !== areaBox) e.remove();
        });

        enterReviewMode(idx);
      }
    };

    setTimeout(() => {
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    }, 100);
  }

  /* ===== Shortcut Config ===== */
  const DEFAULT_KEYS = {
    toggle: { alt: true, key: 'q' },
    element: { key: '1' },
    text: { key: '2' },
    area: { key: '3' },
    export: { key: 'e' },
    reset: { key: 'r' },
  };
  let shortcutKeys = JSON.parse(JSON.stringify(DEFAULT_KEYS));

  function normalizeKeyConfig(v) {
    if (typeof v === 'string') return { key: v };
    return v;
  }

  async function loadShortcuts() {
    try {
      const result = await chrome.storage.local.get('qa-shortcuts');
      const saved = result['qa-shortcuts'];
      if (saved) {
        Object.keys(saved).forEach(k => {
          shortcutKeys[k] = normalizeKeyConfig(saved[k]);
        });
      }
    } catch(e) { console.warn('[QA Feedback] loadShortcuts 실패:', e); }
  }

  async function saveShortcuts() {
    await chrome.storage.local.set({ 'qa-shortcuts': shortcutKeys });
  }

  function keyLabel(config) {
    config = normalizeKeyConfig(config);
    let label = '';
    if (config.ctrl) label += '\u2303';
    if (config.alt) label += '\u2325';
    if (config.shift) label += '\u21E7';
    if (config.meta) label += '\u2318';
    label += config.key.length === 1 ? config.key.toUpperCase() : config.key;
    return label;
  }

  function matchShortcut(e, config) {
    config = normalizeKeyConfig(config);
    if (e.key.toLowerCase() !== config.key.toLowerCase()) return false;
    if (!!config.alt !== e.altKey) return false;
    if (!!config.ctrl !== e.ctrlKey) return false;
    if (!!config.shift !== e.shiftKey) return false;
    if (!!config.meta !== e.metaKey) return false;
    return true;
  }

  function updateHints() {
    const toggleHint = panel.querySelector('.qa-shortcut-hint:not([data-action])');
    if (toggleHint) toggleHint.textContent = keyLabel(shortcutKeys.toggle);
    panel.querySelectorAll('.qa-shortcut-hint[data-action]').forEach(el => {
      if (shortcutKeys[el.dataset.action]) el.textContent = keyLabel(shortcutKeys[el.dataset.action]);
    });
  }

  /* ===== Settings Popup ===== */
  function buildSettings() {
    const actions = [
      { key:'toggle', label:'\uAC80\uC218 ON/OFF' },
      { key:'element', label:'\uC694\uC18C \uC120\uD0DD' },
      { key:'text', label:'\uD14D\uC2A4\uD2B8 \uC120\uD0DD' },
      { key:'area', label:'\uC601\uC5ED \uC120\uD0DD' },
      { key:'export', label:'\uB9C8\uD06C\uB2E4\uC6B4 \uCD9C\uB825' },
      { key:'reset', label:'\uCD08\uAE30\uD654' },
    ];

    qs('#qaSettingsToggle').onclick = () => {
      const draft = JSON.parse(JSON.stringify(shortcutKeys));

      const overlay = ce('div', 'qa-settings-overlay');
      overlay.innerHTML = `
        <div class="qa-settings-modal">
          <div class="qa-settings-modal-header">
            <h3>\u2699\uFE0F \uB2E8\uCD95\uD0A4 \uC124\uC815</h3>
          </div>
          <div class="qa-settings-modal-body" id="qaSettingsBody"></div>
          <div class="qa-settings-modal-footer">
            <button class="qa-settings-btn-restore" id="qaSettingsRestore">\uAE30\uBCF8\uAC12 \uBCF5\uC6D0</button>
            <button class="qa-settings-btn-close" id="qaSettingsClose">\uB2EB\uAE30</button>
            <button class="qa-settings-btn-save" id="qaSettingsSave">\uC800\uC7A5</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      ['mousedown','mouseup','mousemove'].forEach(evt => {
        overlay.addEventListener(evt, (ev) => {
          if (ev.target === overlay) ev.stopPropagation();
        }, true);
      });

      setTimeout(() => {
        overlay.addEventListener('click', (ev) => {
          if (ev.target === overlay) { ev.stopPropagation(); overlay.remove(); }
        });
      }, 100);

      function renderRows() {
        const body = qs('#qaSettingsBody', overlay);
        body.innerHTML = actions.map(a =>
          `<div class="qa-settings-row">
            <span>${a.label}</span>
            <span class="qa-settings-key">${keyLabel(draft[a.key])}</span>
            <button class="qa-settings-change" data-action="${a.key}">\uBCC0\uACBD</button>
          </div>`
        ).join('');

        body.querySelectorAll('.qa-settings-change').forEach(btn => {
          btn.onclick = () => {
            btn.textContent = '\uD0A4 \uC785\uB825...';
            btn.classList.add('listening');
            const handler = (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              if (['Alt','Control','Shift','Meta'].includes(ev.key)) return;
              if (ev.key === 'Escape') { btn.textContent = '\uBCC0\uACBD'; btn.classList.remove('listening'); document.removeEventListener('keydown', handler, true); return; }
              const keyConfig = { key: ev.key.length === 1 ? ev.key.toLowerCase() : ev.key };
              if (ev.altKey) keyConfig.alt = true;
              if (ev.ctrlKey) keyConfig.ctrl = true;
              if (ev.shiftKey) keyConfig.shift = true;
              if (ev.metaKey) keyConfig.meta = true;
              draft[btn.dataset.action] = keyConfig;
              renderRows();
              document.removeEventListener('keydown', handler, true);
            };
            document.addEventListener('keydown', handler, true);
          };
        });
      }
      renderRows();

      qs('#qaSettingsRestore', overlay).onclick = () => {
        Object.assign(draft, JSON.parse(JSON.stringify(DEFAULT_KEYS)));
        renderRows();
      };
      qs('#qaSettingsClose', overlay).onclick = () => overlay.remove();
      qs('#qaSettingsSave', overlay).onclick = () => {
        Object.keys(draft).forEach(k => shortcutKeys[k] = draft[k]);
        saveShortcuts();
        updateHints();
        overlay.remove();
      };
    };
  }

  /* ===== Keyboard Shortcuts ===== */
  document.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (document.querySelector('.qa-settings-overlay')) return;

    if (matchShortcut(e, shortcutKeys.toggle)) {
      e.preventDefault();
      toggleActive();
      return;
    }

    if (e.key === 'Escape') {
      if (currentPopup) { currentPopup.remove(); currentPopup = null; return; }
      document.querySelectorAll('.qa-feedback-output-overlay').forEach(el => el.remove());
      if (STATE.reviewMode) { cancelReview(); return; }
      return;
    }

    if (matchShortcut(e, shortcutKeys.export)) { showOutput(); return; }

    if (!STATE.active) return;

    if (matchShortcut(e, shortcutKeys.element)) { setMode('element'); return; }
    if (matchShortcut(e, shortcutKeys.text)) { setMode('text'); return; }
    if (matchShortcut(e, shortcutKeys.area)) { setMode('area'); return; }
    if (matchShortcut(e, shortcutKeys.reset)) { resetAll(); return; }
  });

  /* ===== Chrome Extension Message Handler ===== */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'toggle-qa') {
      // popup에서 state를 보내면 해당 상태로 동기화, 아니면 토글
      if (typeof msg.state === 'boolean' && msg.state !== STATE.active) {
        toggleActive();
      } else if (typeof msg.state !== 'boolean') {
        toggleActive();
      }
    }
    if (msg.action === 'get-status') {
      sendResponse({ active: STATE.active, feedbackCount: STATE.feedbacks.length });
    }
    if (msg.action === 'open-session-list') {
      loadSessionList();
    }
  });

  /* ===== Alert Capture ===== */
  let capturedAlerts = [];

  async function loadCapturedAlerts() {
    try {
      const result = await chrome.storage.local.get(ALERTS_KEY);
      capturedAlerts = (result[ALERTS_KEY] && result[ALERTS_KEY].alerts) || [];
    } catch(e) { console.warn('[QA Feedback] loadCapturedAlerts 실패:', e); capturedAlerts = []; }
    updateAlertCount();
  }

  async function saveCapturedAlerts() {
    await chrome.storage.local.set({ [ALERTS_KEY]: { alerts: capturedAlerts } });
    updateAlertCount();
  }

  function updateAlertCount() {
    const btn = qs('#qaAlertList');
    if (btn) {
      const count = capturedAlerts.length;
      btn.innerHTML = `<span class="qa-fb-icon">\uD83D\uDD14</span> \uCEA1\uCC98\uB41C \uC54C\uB9BC (${count})`;
    }
  }

  // CustomEvent로 MAIN world의 alert-capture.js에서 전달받음
  window.addEventListener('qa-alert-captured', async (e) => {
    capturedAlerts.push(e.detail);
    await saveCapturedAlerts();
  });

  function showAlertListPopup() {
    if (capturedAlerts.length === 0) {
      alert('\uCEA1\uCC98\uB41C \uC54C\uB9BC\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.');
      return;
    }

    const overlay = ce('div', 'qa-settings-overlay');
    const popup = ce('div', 'qa-settings-popup');
    popup.style.maxHeight = '500px';
    popup.style.overflowY = 'auto';

    let html = '<h3 style="margin:0 0 12px 0;font-size:15px;">\uD83D\uDD14 \uCEA1\uCC98\uB41C \uC54C\uB9BC (' + capturedAlerts.length + ')</h3>';

    capturedAlerts.forEach((a, i) => {
      const icon = a.type === 'alert' ? '\u26A0\uFE0F' : '\u2753';
      const time = new Date(a.timestamp);
      const timeStr = String(time.getHours()).padStart(2,'0') + ':' + String(time.getMinutes()).padStart(2,'0') + ':' + String(time.getSeconds()).padStart(2,'0');
      const resultStr = a.type === 'confirm' ? ' \u2192 ' + (a.result ? '\u2705 \uD655\uC778' : '\u274C \uCDE8\uC18C') : '';
      html += `
        <div style="border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;margin-bottom:8px;font-size:13px;">
          <div style="display:flex;align-items:center;gap:6px;">
            <span>${icon}</span>
            <span style="font-weight:600;">${a.type}</span>
            <span style="color:#94a3b8;margin-left:auto;font-size:11px;">${timeStr}</span>
          </div>
          <div style="margin-top:4px;color:#334155;">"${a.message}"${resultStr}</div>
          <button class="qa-alert-add-fb" data-idx="${i}" style="margin-top:6px;font-size:11px;padding:2px 8px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:4px;cursor:pointer;">\uD53C\uB4DC\uBC31 \uB0A8\uAE30\uAE30</button>
        </div>`;
    });

    html += '<div style="display:flex;gap:8px;margin-top:12px;">';
    html += '<button id="qaAlertClearAll" style="flex:1;padding:6px;font-size:12px;background:#fee2e2;color:#dc2626;border:1px solid #fca5a5;border-radius:6px;cursor:pointer;">\uC804\uCCB4 \uC0AD\uC81C</button>';
    html += '<button id="qaAlertClose" style="flex:1;padding:6px;font-size:12px;background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;">\uB2EB\uAE30</button>';
    html += '</div>';

    popup.innerHTML = html;
    overlay.appendChild(popup);
    document.body.appendChild(overlay);

    // 피드백 남기기 버튼
    popup.querySelectorAll('.qa-alert-add-fb').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.idx);
        const a = capturedAlerts[idx];
        if (!a) return;
        const id = STATE.nextId++;
        const fb = {
          id, selector: null, el: null, section: 'alert',
          tagName: a.type.toUpperCase(), textContent: a.message,
          feedback: '[' + a.type + '] ' + a.message, fbType: '\uAE30\uB2A5',
          selectedText: null, areaBox: null, bbox: null,
          multiEls: [], styles: null,
          reviewStatus: null, reviewNote: ''
        };
        STATE.feedbacks.push(fb);
        saveFeedbacks();
        updateCount();
        overlay.remove();
        showToast('\uC54C\uB9BC\uC774 \uD53C\uB4DC\uBC31\uC73C\uB85C \uCD94\uAC00\uB418\uC5C8\uC2B5\uB2C8\uB2E4.');
      };
    });

    qs('#qaAlertClearAll', overlay).onclick = async () => {
      if (!confirm('\uCEA1\uCC98\uB41C \uC54C\uB9BC\uC744 \uBAA8\uB450 \uC0AD\uC81C\uD558\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?')) return;
      capturedAlerts = [];
      await saveCapturedAlerts();
      overlay.remove();
      showToast('\uCEA1\uCC98\uB41C \uC54C\uB9BC\uC774 \uC0AD\uC81C\uB418\uC5C8\uC2B5\uB2C8\uB2E4.');
    };

    qs('#qaAlertClose', overlay).onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  }

  /* ===== Init ===== */
  async function init() {
    console.log('[QA Feedback] Init called');
    // Extension 리로드 시 이전 content script의 패널이 남아있으면 제거
    const existing = document.querySelector('.qa-feedback-panel');
    if (existing) existing.remove();

    // document.body가 준비될 때까지 대기
    if (!document.body) {
      await new Promise(resolve => {
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', resolve, { once: true });
        } else {
          resolve();
        }
      });
    }

    try {
      await loadShortcuts();
    } catch(e) {
      console.warn('[QA Feedback] loadShortcuts 실패:', e);
    }

    try {
      buildPanel();
    } catch(e) {
      console.error('[QA Feedback] buildPanel 실패:', e);
      return; // 패널 없으면 나머지 무의미
    }

    try {
      buildSettings();
    } catch(e) {
      console.warn('[QA Feedback] buildSettings 실패:', e);
    }

    try {
      updateHints();
    } catch(e) {
      console.warn('[QA Feedback] updateHints 실패:', e);
    }

    try {
      await restoreFeedbacks();
    } catch(e) {
      console.warn('[QA Feedback] restoreFeedbacks 실패:', e);
    }

    try {
      await loadCapturedAlerts();
    } catch(e) {
      console.warn('[QA Feedback] loadCapturedAlerts 실패:', e);
    }

    console.log('[QA Feedback] Content script loaded — 패널 버튼:', panel ? panel.querySelectorAll('.qa-feedback-btn').length : 0);
  }

  init();
})();
