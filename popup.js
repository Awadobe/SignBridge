/**
 * SignBridge — Extension Popup Controller (popup.js)
 *
 * Plain-English overview:
 * Manages the 360px control panel:
 * - Persists Display Mode (Off | English | Gloss | Dual), Engine (Rule-Based |
 *   Gemini 3.5 Flash-Lite), Input Source (Video Captions | Sandbox/Mic), and
 *   the local-only Gemini API key in chrome.storage.local.
 * - Sends sentences to background.js for translation or side-by-side comparison,
 *   then forwards the resulting JSON packet to the active tab's content.js overlay.
 * - Supports Web Speech API dictation in Sandbox/Mic mode.
 * - Displays and copies the Tutorial Study Log.
 */

'use strict';

const DEFAULT_SAMPLE_SENTENCE = 'Are you going to the shop tomorrow?';

let currentPacket = null;
let recognition = null;
let isListening = false;

// DOM references
const headerStatusBadge = document.getElementById('headerStatusBadge');
const latencyPill = document.getElementById('latencyPill');
const fallbackBanner = document.getElementById('fallbackBanner');

const modeButtons = Array.from(document.querySelectorAll('[data-mode]'));
const engineButtons = Array.from(document.querySelectorAll('[data-engine]'));
const sourceButtons = Array.from(document.querySelectorAll('[data-source]'));

const keyStatusBadge = document.getElementById('keyStatusBadge');
const apiKeyInput = document.getElementById('apiKeyInput');
const toggleKeyVisBtn = document.getElementById('toggleKeyVisBtn');
const saveKeyBtn = document.getElementById('saveKeyBtn');
const clearKeyBtn = document.getElementById('clearKeyBtn');
const keyFeedback = document.getElementById('keyFeedback');

const captionsPanel = document.getElementById('captionsPanel');
const sandboxPanel = document.getElementById('sandboxPanel');
const sandboxInput = document.getElementById('sandboxInput');
const micBtn = document.getElementById('micBtn');
const translateBtn = document.getElementById('translateBtn');
const saveCurrentBtn = document.getElementById('saveCurrentBtn');
const micStatus = document.getElementById('micStatus');

const livePreview = document.getElementById('livePreview');
const previewModeBadge = document.getElementById('previewModeBadge');
const previewSource = document.getElementById('previewSource');
const previewTokens = document.getElementById('previewTokens');
const previewHints = document.getElementById('previewHints');

const compareBtn = document.getElementById('compareBtn');
const compareGrid = document.getElementById('compareGrid');
const cmpRuleLatency = document.getElementById('cmpRuleLatency');
const cmpRuleGloss = document.getElementById('cmpRuleGloss');
const cmpRuleHints = document.getElementById('cmpRuleHints');
const cmpGeminiLatency = document.getElementById('cmpGeminiLatency');
const cmpGeminiGloss = document.getElementById('cmpGeminiGloss');
const cmpGeminiHints = document.getElementById('cmpGeminiHints');
const cmpGeminiNote = document.getElementById('cmpGeminiNote');
const jsonPreview = document.getElementById('jsonPreview');

const logCount = document.getElementById('logCount');
const copyNotesBtn = document.getElementById('copyNotesBtn');
const clearLogBtn = document.getElementById('clearLogBtn');
const studyLogList = document.getElementById('studyLogList');

/**
 * Utility: flash a short feedback message without blocking UI.
 */
function flashText(el, text, ms = 2200) {
  el.textContent = text;
  if (ms > 0) {
    setTimeout(() => {
      if (el.textContent === text) el.textContent = '';
    }, ms);
  }
}

function showFallbackNotice(message) {
  if (!message) {
    fallbackBanner.classList.add('hidden');
    fallbackBanner.textContent = '';
    return;
  }
  fallbackBanner.textContent = message;
  fallbackBanner.classList.remove('hidden');
}

function updateModeUI(mode) {
  for (const btn of modeButtons) {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  headerStatusBadge.textContent = mode.toUpperCase();
  headerStatusBadge.classList.toggle('status-active', mode !== 'off');
  headerStatusBadge.classList.toggle('status-off', mode === 'off');
}

function updateEngineUI(engine) {
  for (const btn of engineButtons) {
    const active = btn.dataset.engine === engine;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
}

function updateSourceUI(source) {
  for (const btn of sourceButtons) {
    const active = btn.dataset.source === source;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  captionsPanel.classList.toggle('hidden', source !== 'captions');
  sandboxPanel.classList.toggle('hidden', source !== 'sandbox');
}

function updateKeyStatusUI(hasKey) {
  if (hasKey) {
    keyStatusBadge.textContent = 'Saved locally';
    keyStatusBadge.className = 'status-pill status-active';
  } else {
    keyStatusBadge.textContent = 'Not set';
    keyStatusBadge.className = 'status-pill status-warn';
  }
}

function renderHintPills(container, hints) {
  container.textContent = '';
  if (!Array.isArray(hints) || hints.length === 0) return;
  for (const hint of hints) {
    const span = document.createElement('span');
    span.className = 'hint-pill';
    span.textContent = hint;
    container.appendChild(span);
  }
}

function renderLivePacket(packet) {
  if (!packet || !packet.sourceText) return;
  currentPacket = packet;

  latencyPill.textContent = `${packet.latencyMs} ms`;
  previewModeBadge.textContent = packet.modeUsed === 'gemini' ? 'GEMINI' : 'LOCAL';
  previewSource.textContent = packet.sourceText;

  previewTokens.textContent = '';
  for (const token of packet.glossTokens || []) {
    const pill = document.createElement('span');
    pill.className = 'gloss-pill';
    pill.textContent = token;
    previewTokens.appendChild(pill);
  }

  renderHintPills(previewHints, packet.nonManualHints);
  livePreview.classList.remove('hidden');
  jsonPreview.textContent = JSON.stringify(packet, null, 2);
}

function renderStudyLog(studyLog) {
  const list = Array.isArray(studyLog) ? studyLog : [];
  logCount.textContent = `(${list.length})`;
  studyLogList.textContent = '';

  if (list.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'study-empty';
    empty.textContent = 'Saved English + Gloss lines appear here.';
    studyLogList.appendChild(empty);
    return;
  }

  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'study-item';

    const en = document.createElement('div');
    en.className = 'study-en';
    en.textContent = item.sourceText;

    const gloss = document.createElement('div');
    gloss.className = 'study-gloss';
    gloss.textContent = item.glossString || '(empty gloss)';

    li.appendChild(en);
    li.appendChild(gloss);

    if (Array.isArray(item.nonManualHints) && item.nonManualHints.length > 0) {
      const hints = document.createElement('div');
      hints.className = 'study-hints';
      hints.textContent = item.nonManualHints.join(' · ');
      li.appendChild(hints);
    }

    studyLogList.appendChild(li);
  }
}

/**
 * Best-effort push to the active tab's content.js overlay (ignores chrome:// pages).
 */
async function notifyActiveTab(message) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      await chrome.tabs.sendMessage(tab.id, message);
    }
  } catch {
    // Active tab may be a chrome:// or Web Store page where content scripts don't run.
  }
}

async function runSandboxTranslation(text) {
  const clean = String(text || '').trim();
  if (!clean) {
    flashText(micStatus, 'Type or dictate a sentence first.');
    return;
  }

  translateBtn.disabled = true;
  translateBtn.textContent = 'Translating...';
  showFallbackNotice(null);

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'TRANSLATE_TEXT',
      text: clean
    });
    if (!res?.ok) {
      showFallbackNotice(res?.error || 'Translation failed.');
      return;
    }

    renderLivePacket(res.packet);
    if (res.fallbackNotice) {
      showFallbackNotice(res.fallbackNotice);
    }

    // Push immediately to the active tab overlay so Sandbox tests show on-screen too.
    await notifyActiveTab({
      type: 'RENDER_GLOSS_PACKET',
      packet: res.packet,
      fallbackNotice: res.fallbackNotice || null
    });
  } catch (err) {
    showFallbackNotice(err.message || 'Could not reach background worker.');
  } finally {
    translateBtn.disabled = false;
    translateBtn.textContent = 'Translate';
  }
}

async function runCompareEngines() {
  const sentence =
    sandboxInput.value.trim() ||
    currentPacket?.sourceText ||
    DEFAULT_SAMPLE_SENTENCE;

  if (!sandboxInput.value.trim()) {
    sandboxInput.value = sentence;
  }

  compareBtn.disabled = true;
  compareBtn.textContent = 'Comparing...';
  showFallbackNotice(null);

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'COMPARE_ENGINES',
      text: sentence
    });

    if (!res?.ok) {
      showFallbackNotice(res?.error || 'Comparison failed.');
      return;
    }

    const { ruleBased, gemini, geminiFallbackNotice } = res;

    cmpRuleLatency.textContent = `${ruleBased.latencyMs} ms`;
    cmpRuleGloss.textContent = ruleBased.glossString || '(empty)';
    renderHintPills(cmpRuleHints, ruleBased.nonManualHints);

    cmpGeminiLatency.textContent = `${gemini.latencyMs} ms`;
    cmpGeminiGloss.textContent = gemini.glossString || '(empty)';
    renderHintPills(cmpGeminiHints, gemini.nonManualHints);

    if (geminiFallbackNotice) {
      cmpGeminiNote.textContent = geminiFallbackNotice;
      cmpGeminiNote.classList.remove('hidden');
    } else {
      cmpGeminiNote.textContent = '';
      cmpGeminiNote.classList.add('hidden');
    }

    compareGrid.classList.remove('hidden');
    renderLivePacket(geminiFallbackNotice ? ruleBased : gemini);

    await notifyActiveTab({
      type: 'RENDER_GLOSS_PACKET',
      packet: geminiFallbackNotice ? ruleBased : gemini,
      fallbackNotice: geminiFallbackNotice || null
    });
  } catch (err) {
    showFallbackNotice(err.message || 'Comparison error.');
  } finally {
    compareBtn.disabled = false;
    compareBtn.textContent = 'Compare Both';
  }
}

/**
 * Web Speech API dictation for quick local Sandbox testing.
 */
function toggleMicDictation() {
  const SpeechRecognitionCtor =
    window.SpeechRecognition || window.webkitSpeechRecognition;

  if (!SpeechRecognitionCtor) {
    flashText(micStatus, 'Web Speech API not supported here.', 3500);
    return;
  }

  if (isListening && recognition) {
    recognition.stop();
    return;
  }

  recognition = new SpeechRecognitionCtor();
  recognition.lang = 'en-US';
  recognition.interimResults = true;
  recognition.continuous = false;

  recognition.onstart = () => {
    isListening = true;
    micBtn.classList.add('btn-recording');
    micBtn.textContent = 'Stop';
    micStatus.textContent = 'Listening...';
  };

  recognition.onresult = (event) => {
    let transcript = '';
    for (let i = 0; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
    }
    sandboxInput.value = transcript.trim();
  };

  recognition.onerror = (event) => {
    flashText(micStatus, `Mic error: ${event.error}`, 3000);
  };

  recognition.onend = async () => {
    isListening = false;
    micBtn.classList.remove('btn-recording');
    micBtn.textContent = 'Mic';
    if (sandboxInput.value.trim()) {
      micStatus.textContent = '';
      await runSandboxTranslation(sandboxInput.value);
    } else {
      flashText(micStatus, 'No speech detected.', 2000);
    }
  };

  try {
    recognition.start();
  } catch (err) {
    flashText(micStatus, err.message || 'Could not start mic.', 3000);
  }
}

/**
 * Hydrate popup state from chrome.storage.local + latest session packet.
 */
async function initPopup() {
  const stored = await chrome.storage.local.get([
    'displayMode',
    'engine',
    'inputSource',
    'geminiApiKey',
    'studyLog'
  ]);

  const displayMode = stored.displayMode || 'dual';
  const engine = stored.engine || 'rule-based';
  const inputSource = stored.inputSource || 'captions';
  const hasKey = Boolean(stored.geminiApiKey && stored.geminiApiKey.trim());

  updateModeUI(displayMode);
  updateEngineUI(engine);
  updateSourceUI(inputSource);
  updateKeyStatusUI(hasKey);
  if (hasKey) {
    apiKeyInput.value = stored.geminiApiKey;
  }
  renderStudyLog(stored.studyLog || []);

  // Load latest Phase 2 gloss packet from chrome.storage.session if present.
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_LATEST_PACKET' });
    if (res?.ok && res.packet) {
      renderLivePacket(res.packet);
    }
  } catch {
    // Ignore if session storage has no packet yet.
  }
}

// Event Listeners
for (const btn of modeButtons) {
  btn.addEventListener('click', async () => {
    const displayMode = btn.dataset.mode;
    updateModeUI(displayMode);
    await chrome.storage.local.set({ displayMode });
  });
}

for (const btn of engineButtons) {
  btn.addEventListener('click', async () => {
    const engine = btn.dataset.engine;
    updateEngineUI(engine);
    showFallbackNotice(null);
    await chrome.storage.local.set({ engine });
  });
}

for (const btn of sourceButtons) {
  btn.addEventListener('click', async () => {
    const inputSource = btn.dataset.source;
    updateSourceUI(inputSource);
    await chrome.storage.local.set({ inputSource });
  });
}

toggleKeyVisBtn.addEventListener('click', () => {
  const isPassword = apiKeyInput.type === 'password';
  apiKeyInput.type = isPassword ? 'text' : 'password';
  toggleKeyVisBtn.textContent = isPassword ? 'Hide' : 'Show';
  toggleKeyVisBtn.setAttribute('aria-label', isPassword ? 'Hide API key' : 'Show API key');
});

saveKeyBtn.addEventListener('click', async () => {
  const key = apiKeyInput.value.trim();
  if (!key) {
    flashText(keyFeedback, 'Paste a key first.');
    return;
  }
  await chrome.storage.local.set({ geminiApiKey: key });
  updateKeyStatusUI(true);
  showFallbackNotice(null);
  flashText(keyFeedback, 'Saved locally');
});

clearKeyBtn.addEventListener('click', async () => {
  apiKeyInput.value = '';
  await chrome.storage.local.remove('geminiApiKey');
  updateKeyStatusUI(false);
  flashText(keyFeedback, 'Cleared');
});

translateBtn.addEventListener('click', async () => {
  await runSandboxTranslation(sandboxInput.value);
});

sandboxInput.addEventListener('keydown', async (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    await runSandboxTranslation(sandboxInput.value);
  }
});

micBtn.addEventListener('click', toggleMicDictation);

saveCurrentBtn.addEventListener('click', async () => {
  if (!currentPacket) {
    flashText(micStatus, 'Translate a sentence first.');
    return;
  }
  const res = await chrome.runtime.sendMessage({
    type: 'SAVE_STUDY_LINE',
    packet: currentPacket
  });
  if (res?.ok) {
    renderStudyLog(res.studyLog);
    flashText(micStatus, res.duplicate ? 'Already saved' : 'Saved to log');
  }
});

compareBtn.addEventListener('click', runCompareEngines);

copyNotesBtn.addEventListener('click', async () => {
  const { studyLog = [] } = await chrome.storage.local.get('studyLog');
  if (studyLog.length === 0) {
    copyNotesBtn.textContent = 'Empty';
    setTimeout(() => { copyNotesBtn.textContent = 'Copy Notes'; }, 1200);
    return;
  }

  const lines = studyLog.map((item, idx) => {
    const hints = item.nonManualHints?.length
      ? `\n   Hints: ${item.nonManualHints.join(', ')}`
      : '';
    return `${idx + 1}. EN: ${item.sourceText}\n   GLOSS: ${item.glossString}${hints}`;
  });
  const text = `# SignBridge Tutorial Study Notes\n\n${lines.join('\n\n')}\n`;

  try {
    await navigator.clipboard.writeText(text);
    copyNotesBtn.textContent = 'Copied!';
    setTimeout(() => { copyNotesBtn.textContent = 'Copy Notes'; }, 1500);
  } catch {
    copyNotesBtn.textContent = 'Copy failed';
    setTimeout(() => { copyNotesBtn.textContent = 'Copy Notes'; }, 1500);
  }
});

clearLogBtn.addEventListener('click', async () => {
  await chrome.storage.local.set({ studyLog: [] });
  renderStudyLog([]);
});

// Keep Study Log & Display Mode synced if the user clicks Save Line or X inside the video overlay.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.studyLog) {
    renderStudyLog(changes.studyLog.newValue || []);
  }
  if (changes.displayMode) {
    updateModeUI(changes.displayMode.newValue || 'dual');
  }
  if (changes.engine) {
    updateEngineUI(changes.engine.newValue || 'rule-based');
  }
});

initPopup();
