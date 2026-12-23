/**
 * SignBridge — Floating Video Overlay & Caption Observer (content.js)
 *
 * Plain-English overview:
 * This is a classic Manifest V3 content script (NO bare ES `import` statements)
 * injected into web pages. It does three things:
 * 1. Captures live captions from YouTube (via a MutationObserver on YouTube's
 *    caption container) or from any generic HTML5 <video> element's <track>
 *    TextTrack cues, deduplicating repeated updates.
 * 2. Sends each new caption line to background.js to translate into the shared
 *    SignBridge JSON packet (Local Rule-Based or Gemini 3.5 Flash-Lite).
 * 3. Renders a draggable, dark glassmorphic overlay inside a Shadow DOM so the
 *    host website's CSS can never break our typography, colors, or layout.
 *
 * Phase 2 3D Avatar Handoff:
 * Whenever a new gloss packet arrives, this script dispatches a custom event
 * named `signbridge:gloss-packet` on `window` (in addition to background.js
 * saving it to `chrome.storage.session`). The Phase 2 Three.js 3D Avatar will
 * listen to this event and animate `detail.glossTokens` + `detail.nonManualHints`.
 */

(function initSignBridgeContentScript() {
  'use strict';

  // Prevent double initialization if injected more than once.
  if (window.__signbridgeContentInitialized) return;
  window.__signbridgeContentInitialized = true;

  const STATE = {
    displayMode: 'dual',       // 'off' | 'english' | 'gloss' | 'dual'
    engine: 'rule-based',      // 'rule-based' | 'gemini'
    inputSource: 'captions',   // 'captions' | 'sandbox'
    latestPacket: null,
    fallbackNotice: null,
    hasSandboxPacket: false,
    lastCaptionSent: '',
    lastCaptionTime: 0,
    captionTimer: null,
    requestSeq: 0,
    renderScheduled: false,
    tooltipOpen: false,
    hasDragged: false
  };

  let hostEl = null;
  let shadowRoot = null;
  let els = null;

  const observedVideos = new WeakSet();
  const observedTracks = new WeakSet();
  let ytCaptionObserver = null;
  let ytTargetNode = null;

  const OVERLAY_CSS = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      pointer-events: none;
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }

    * {
      box-sizing: border-box;
    }

    .sb-panel {
      pointer-events: auto;
      position: fixed;
      bottom: 84px;
      left: 50%;
      transform: translateX(-50%);
      width: min(680px, calc(100vw - 32px));
      background: rgba(11, 15, 23, 0.88);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 13px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
      color: #F1F5F9;
      padding: 8px 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      user-select: none;
    }

    .sb-panel.hidden {
      display: none !important;
    }

    /* Compact Top Micro-Bar */
    .sb-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      padding-bottom: 6px;
    }

    .sb-left,
    .sb-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .sb-grip {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 6px;
      color: #94A3B8;
      cursor: grab;
      touch-action: none;
      font-size: 13px;
      letter-spacing: -1px;
    }

    .sb-grip:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #F1F5F9;
    }

    .sb-grip:active {
      cursor: grabbing;
    }

    .sb-engine-badge {
      font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.05em;
      padding: 2px 6px;
      border-radius: 5px;
      color: #22D3EE;
      background: rgba(34, 211, 238, 0.14);
      border: 1px solid rgba(34, 211, 238, 0.34);
    }

    .sb-latency {
      font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 10.5px;
      color: #94A3B8;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.08);
      padding: 1px 6px;
      border-radius: 999px;
    }

    .sb-modes {
      display: inline-flex;
      gap: 2px;
      background: rgba(17, 24, 39, 0.9);
      padding: 2px;
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.08);
    }

    .sb-mode-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: #94A3B8;
      font-family: inherit;
      font-size: 10px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 5px;
      cursor: pointer;
    }

    .sb-mode-btn:hover {
      color: #F1F5F9;
    }

    .sb-mode-btn.active {
      color: #22D3EE;
      background: rgba(34, 211, 238, 0.16);
      border-color: rgba(34, 211, 238, 0.36);
    }

    .sb-icon-btn {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.05);
      color: #CBD5E1;
      font-family: inherit;
      font-size: 10.5px;
      font-weight: 600;
      padding: 3px 7px;
      border-radius: 6px;
      cursor: pointer;
      line-height: 1.2;
    }

    .sb-icon-btn:hover {
      background: rgba(255, 255, 255, 0.12);
      color: #FFFFFF;
    }

    .sb-icon-btn.saved {
      color: #34D399;
      border-color: rgba(52, 211, 153, 0.38);
      background: rgba(52, 211, 153, 0.14);
    }

    .sb-help-wrap {
      position: relative;
      display: inline-flex;
    }

    .sb-tooltip {
      position: absolute;
      bottom: calc(100% + 8px);
      right: 0;
      width: 270px;
      background: #111827;
      color: #E2E8F0;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 10px;
      padding: 8px 10px;
      font-size: 11px;
      line-height: 1.45;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
      z-index: 10;
    }

    .sb-tooltip.hidden {
      display: none;
    }

    /* Body Content */
    .sb-body {
      display: flex;
      flex-direction: column;
      gap: 6px;
      user-select: text;
    }

    .sb-english {
      font-size: 14px;
      line-height: 1.4;
      color: #F8FAFC;
      font-weight: 500;
    }

    .sb-placeholder {
      font-size: 12.5px;
      color: #94A3B8;
    }

    .sb-gloss-row {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      align-items: center;
    }

    .sb-token {
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.04em;
      color: #22D3EE;
      background: rgba(34, 211, 238, 0.14);
      border: 1px solid rgba(34, 211, 238, 0.34);
      border-radius: 7px;
      padding: 2px 8px;
    }

    .sb-hints-row {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      align-items: center;
    }

    .sb-hint {
      font-size: 10.5px;
      font-weight: 600;
      color: #F59E0B;
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.36);
      border-radius: 999px;
      padding: 1px 8px;
    }

    .sb-notice {
      font-size: 10.5px;
      color: #F59E0B;
      opacity: 0.92;
    }

    .hidden {
      display: none !important;
    }
  `;

  /**
   * Builds the Shadow DOM host once and wires up drag + micro-bar controls.
   */
  function ensureOverlayMounted() {
    if (hostEl && document.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = 'signbridge-overlay-host';
    shadowRoot = hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = OVERLAY_CSS;

    const panel = document.createElement('section');
    panel.className = 'sb-panel hidden';
    panel.setAttribute('aria-label', 'SignBridge Speech-to-Gloss Overlay');

    panel.innerHTML = `
      <div class="sb-topbar">
        <div class="sb-left">
          <span class="sb-grip" title="Drag overlay" aria-label="Drag overlay">⋮⋮</span>
          <span class="sb-engine-badge" data-el="engineBadge">LOCAL</span>
          <span class="sb-latency" data-el="latencyBadge">-- ms</span>
          <div class="sb-modes" role="group" aria-label="Quick display mode">
            <button type="button" class="sb-mode-btn" data-quick-mode="english">EN</button>
            <button type="button" class="sb-mode-btn" data-quick-mode="gloss">GLOSS</button>
            <button type="button" class="sb-mode-btn" data-quick-mode="dual">DUAL</button>
          </div>
        </div>
        <div class="sb-right">
          <div class="sb-help-wrap">
            <button type="button" class="sb-icon-btn" data-el="helpBtn" aria-label="About written gloss">?</button>
            <div class="sb-tooltip hidden" data-el="helpTooltip" role="tooltip">
              Written sign-language <strong>gloss</strong> is a grammatical notation and learner bridge—not a standalone replacement for full captions or a signed avatar. Use <strong>Dual</strong> mode alongside non-manual cues (and our Phase 2 3D avatar) for full accessibility.
            </div>
          </div>
          <button type="button" class="sb-icon-btn" data-el="saveBtn">Save Line</button>
          <button type="button" class="sb-icon-btn" data-el="closeBtn" aria-label="Hide overlay">✕</button>
        </div>
      </div>
      <div class="sb-body">
        <div class="sb-english" data-el="englishRow"></div>
        <div class="sb-gloss-row" data-el="glossRow"></div>
        <div class="sb-hints-row" data-el="hintsRow"></div>
        <div class="sb-notice hidden" data-el="noticeRow"></div>
      </div>
    `;

    shadowRoot.appendChild(styleEl);
    shadowRoot.appendChild(panel);
    (document.documentElement || document.body).appendChild(hostEl);

    els = {
      panel,
      grip: panel.querySelector('.sb-grip'),
      engineBadge: panel.querySelector('[data-el="engineBadge"]'),
      latencyBadge: panel.querySelector('[data-el="latencyBadge"]'),
      modeButtons: Array.from(panel.querySelectorAll('[data-quick-mode]')),
      helpBtn: panel.querySelector('[data-el="helpBtn"]'),
      helpTooltip: panel.querySelector('[data-el="helpTooltip"]'),
      saveBtn: panel.querySelector('[data-el="saveBtn"]'),
      closeBtn: panel.querySelector('[data-el="closeBtn"]'),
      englishRow: panel.querySelector('[data-el="englishRow"]'),
      glossRow: panel.querySelector('[data-el="glossRow"]'),
      hintsRow: panel.querySelector('[data-el="hintsRow"]'),
      noticeRow: panel.querySelector('[data-el="noticeRow"]')
    };

    wireOverlayEvents();
  }

  function wireOverlayEvents() {
    // Quick mode pills
    for (const btn of els.modeButtons) {
      btn.addEventListener('click', async () => {
        const nextMode = btn.dataset.quickMode;
        STATE.displayMode = nextMode;
        scheduleRender();
        try {
          await chrome.storage.local.set({ displayMode: nextMode });
        } catch {
          // Ignore if extension context was reloaded.
        }
      });
    }

    // "?" accessibility tooltip toggle
    els.helpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      STATE.tooltipOpen = !STATE.tooltipOpen;
      els.helpTooltip.classList.toggle('hidden', !STATE.tooltipOpen);
    });

    // Save Line button -> Tutorial Study Log
    els.saveBtn.addEventListener('click', async () => {
      if (!STATE.latestPacket) return;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'SAVE_STUDY_LINE',
          packet: STATE.latestPacket
        });
        if (res?.ok) {
          els.saveBtn.textContent = res.duplicate ? 'Saved' : 'Saved ✓';
          els.saveBtn.classList.add('saved');
          setTimeout(() => {
            if (!els) return;
            els.saveBtn.textContent = 'Save Line';
            els.saveBtn.classList.remove('saved');
          }, 1500);
        }
      } catch {
        // Ignore if extension context invalidated.
      }
    });

    // X hide button -> sets displayMode = 'off'
    els.closeBtn.addEventListener('click', async () => {
      STATE.displayMode = 'off';
      scheduleRender();
      try {
        await chrome.storage.local.set({ displayMode: 'off' });
      } catch {
        // Ignore.
      }
    });

    // Pointer-capture drag via grip handle (clamped inside viewport)
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    els.grip.addEventListener('pointerdown', (e) => {
      dragging = true;
      els.grip.setPointerCapture(e.pointerId);

      const rect = els.panel.getBoundingClientRect();
      if (!STATE.hasDragged) {
        STATE.hasDragged = true;
        els.panel.style.left = `${rect.left}px`;
        els.panel.style.top = `${rect.top}px`;
        els.panel.style.bottom = 'auto';
        els.panel.style.transform = 'none';
      }

      startX = e.clientX;
      startY = e.clientY;
      originLeft = rect.left;
      originTop = rect.top;
    });

    els.grip.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const rect = els.panel.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);

      const nextLeft = Math.min(maxLeft, Math.max(8, originLeft + dx));
      const nextTop = Math.min(maxTop, Math.max(8, originTop + dy));
      els.panel.style.left = `${nextLeft}px`;
      els.panel.style.top = `${nextTop}px`;
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try {
        els.grip.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore.
      }
    };
    els.grip.addEventListener('pointerup', endDrag);
    els.grip.addEventListener('pointercancel', endDrag);
  }

  function pageHasVideo() {
    return Boolean(document.querySelector('video'));
  }

  function scheduleRender() {
    if (STATE.renderScheduled) return;
    STATE.renderScheduled = true;
    requestAnimationFrame(() => {
      STATE.renderScheduled = false;
      renderOverlay();
    });
  }

  function renderOverlay() {
    const shouldShow =
      STATE.displayMode !== 'off' &&
      (Boolean(STATE.latestPacket) || STATE.hasSandboxPacket || pageHasVideo());

    if (!shouldShow) {
      if (els?.panel) els.panel.classList.add('hidden');
      return;
    }

    ensureOverlayMounted();
    els.panel.classList.remove('hidden');

    // Sync active quick-mode pills
    for (const btn of els.modeButtons) {
      btn.classList.toggle('active', btn.dataset.quickMode === STATE.displayMode);
    }

    const packet = STATE.latestPacket;
    const activeEngine = packet?.modeUsed || STATE.engine;
    els.engineBadge.textContent = activeEngine === 'gemini' ? 'GEMINI' : 'LOCAL';
    els.latencyBadge.textContent = packet ? `${packet.latencyMs} ms` : '-- ms';
    els.saveBtn.disabled = !packet;

    if (!packet) {
      els.englishRow.className = 'sb-placeholder';
      els.englishRow.textContent =
        'SignBridge ready — turn on video captions (CC) or use Sandbox / Mic in the popup.';
      els.englishRow.classList.remove('hidden');
      els.glossRow.classList.add('hidden');
      els.hintsRow.classList.add('hidden');
      els.noticeRow.classList.add('hidden');
      return;
    }

    // English row (shown in 'english' and 'dual')
    const showEnglish = STATE.displayMode === 'english' || STATE.displayMode === 'dual';
    els.englishRow.className = 'sb-english';
    els.englishRow.textContent = packet.sourceText;
    els.englishRow.classList.toggle('hidden', !showEnglish);

    // Gloss pills + non-manual hints (shown in 'gloss' and 'dual')
    const showGloss = STATE.displayMode === 'gloss' || STATE.displayMode === 'dual';
    els.glossRow.textContent = '';
    els.hintsRow.textContent = '';

    if (showGloss) {
      const tokens = Array.isArray(packet.glossTokens) ? packet.glossTokens : [];
      for (const token of tokens) {
        const pill = document.createElement('span');
        pill.className = 'sb-token';
        pill.textContent = token;
        els.glossRow.appendChild(pill);
      }
      els.glossRow.classList.toggle('hidden', tokens.length === 0);

      const hints = Array.isArray(packet.nonManualHints) ? packet.nonManualHints : [];
      for (const hint of hints) {
        const tag = document.createElement('span');
        tag.className = 'sb-hint';
        tag.textContent = hint;
        els.hintsRow.appendChild(tag);
      }
      els.hintsRow.classList.toggle('hidden', hints.length === 0);
    } else {
      els.glossRow.classList.add('hidden');
      els.hintsRow.classList.add('hidden');
    }

    // Fallback notice (if Gemini fell back to Rule-Based)
    if (STATE.fallbackNotice) {
      els.noticeRow.textContent = STATE.fallbackNotice;
      els.noticeRow.classList.remove('hidden');
    } else {
      els.noticeRow.textContent = '';
      els.noticeRow.classList.add('hidden');
    }
  }

  /**
   * Applies a newly received Gloss Packet to the overlay AND fires the
   * Phase 2 3D Avatar handoff event.
   */
  function applyGlossPacket(packet, fallbackNotice = null) {
    if (!packet || !packet.sourceText) return;
    STATE.latestPacket = packet;
    STATE.fallbackNotice = fallbackNotice;
    scheduleRender();

    // =========================================================================
    // PHASE 2 HANDOFF POINT — 3D Sign Avatar (Three.js)
    // Broadcasts the exact shared JSON contract on `window` so any Phase 2
    // Three.js avatar module can subscribe via:
    //   window.addEventListener('signbridge:gloss-packet', (event) => {
    //     const { glossTokens, nonManualHints } = event.detail;
    //     avatarSequencer.enqueue(glossTokens, nonManualHints);
    //   });
    // =========================================================================
    window.dispatchEvent(
      new CustomEvent('signbridge:gloss-packet', {
        detail: packet
      })
    );
  }

  /**
   * Deduplicates caption text and asks background.js to translate it.
   */
  function handleIncomingCaption(rawText) {
    if (STATE.displayMode === 'off') return;
    if (STATE.inputSource !== 'captions') return;

    const clean = String(rawText || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!clean) return;

    // Deduplicate identical consecutive captions within 4 seconds.
    const now = Date.now();
    if (clean === STATE.lastCaptionSent && now - STATE.lastCaptionTime < 4000) {
      return;
    }

    // Coalesce rapid YouTube word-by-word caption updates before translating.
    if (STATE.captionTimer) clearTimeout(STATE.captionTimer);
    STATE.captionTimer = setTimeout(async () => {
      STATE.lastCaptionSent = clean;
      STATE.lastCaptionTime = Date.now();
      const mySeq = ++STATE.requestSeq;

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'TRANSLATE_TEXT',
          text: clean,
          engine: STATE.engine
        });
        // Drop stale out-of-order responses if a newer caption already finished.
        if (mySeq !== STATE.requestSeq) return;
        if (res?.ok && res.packet) {
          applyGlossPacket(res.packet, res.fallbackNotice || null);
        }
      } catch {
        // Extension context may be invalidated during dev reloads.
      }
    }, 180);
  }

  /**
   * 1) YouTube Caption MutationObserver
   * Watches YouTube's live caption container (.ytp-caption-window-container)
   * and extracts clean text from .ytp-caption-segment spans.
   */
  function readYouTubeCaptionText(container) {
    if (!container) return '';
    const segments = container.querySelectorAll('.ytp-caption-segment');
    if (segments.length === 0) return '';
    return Array.from(segments)
      .map((s) => s.textContent || '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function attachYouTubeObserver() {
    const container = document.querySelector('.ytp-caption-window-container');
    if (!container || container === ytTargetNode) return;

    if (ytCaptionObserver) ytCaptionObserver.disconnect();
    ytTargetNode = container;

    ytCaptionObserver = new MutationObserver(() => {
      const text = readYouTubeCaptionText(container);
      if (text) handleIncomingCaption(text);
    });

    ytCaptionObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  /**
   * 2) Generic HTML5 <video> <track> Cue Fallback
   * Works on Coursera, Vimeo, Khan Academy, MDN, or any standard HTML5 video
   * exposing VTT/subtitle cues via video.textTracks.
   */
  function bindTextTrack(track) {
    if (!track || observedTracks.has(track)) return;
    observedTracks.add(track);

    track.addEventListener('cuechange', () => {
      const cues = track.activeCues;
      if (!cues || cues.length === 0) return;
      const text = Array.from(cues)
        .map((c) => c.text || '')
        .join(' ')
        .trim();
      if (text) handleIncomingCaption(text);
    });
  }

  function scanHtml5Videos() {
    const videos = document.querySelectorAll('video');
    for (const video of videos) {
      if (observedVideos.has(video)) continue;
      observedVideos.add(video);

      const tracks = video.textTracks;
      if (tracks) {
        for (let i = 0; i < tracks.length; i++) {
          bindTextTrack(tracks[i]);
        }
        tracks.addEventListener('addtrack', (e) => {
          if (e?.track) bindTextTrack(e.track);
        });
      }
    }
    if (videos.length > 0 && STATE.displayMode !== 'off') {
      scheduleRender();
    }
  }

  /**
   * Lightweight page watcher so SPA navigations (like YouTube video switches)
   * automatically re-attach caption observers without heavy polling.
   */
  let scanPending = false;
  function scheduleDomScan() {
    if (scanPending) return;
    scanPending = true;
    requestAnimationFrame(() => {
      scanPending = false;
      attachYouTubeObserver();
      scanHtml5Videos();
    });
  }

  const rootObserver = new MutationObserver(scheduleDomScan);

  /**
   * Listen for direct messages from popup.js (e.g. Sandbox / Mic or Compare push).
   */
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'RENDER_GLOSS_PACKET' && message.packet) {
      STATE.hasSandboxPacket = true;
      if (STATE.displayMode === 'off') {
        STATE.displayMode = 'dual';
      }
      applyGlossPacket(message.packet, message.fallbackNotice || null);
      sendResponse({ ok: true });
    }
  });

  /**
   * React live whenever settings change in popup.js or another tab.
   */
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes.displayMode) {
      STATE.displayMode = changes.displayMode.newValue || 'dual';
    }
    if (changes.engine) {
      STATE.engine = changes.engine.newValue || 'rule-based';
    }
    if (changes.inputSource) {
      STATE.inputSource = changes.inputSource.newValue || 'captions';
    }
    scheduleRender();
  });

  /**
   * Boot sequence: hydrate settings, attach observers, and render if a video exists.
   */
  async function boot() {
    try {
      const stored = await chrome.storage.local.get([
        'displayMode',
        'engine',
        'inputSource'
      ]);
      STATE.displayMode = stored.displayMode || 'dual';
      STATE.engine = stored.engine || 'rule-based';
      STATE.inputSource = stored.inputSource || 'captions';
    } catch {
      // Use defaults if storage read fails.
    }

    scheduleDomScan();
    if (document.body) {
      rootObserver.observe(document.body, { childList: true, subtree: true });
    }
    scheduleRender();
  }

  boot();
})();
