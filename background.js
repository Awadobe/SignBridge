/**
 * SignBridge — Manifest V3 Background Service Worker (background.js)
 *
 * Plain-English overview of how this extension's files fit together:
 * - manifest.json: Declares MV3 permissions ("storage"), the popup UI, this
 *   service worker, the Gemini host permission, and content.js injection.
 * - gloss-engine.js: Offline rule-based English -> Sign Gloss baseline (<5ms).
 * - background.js (this file): Ephemeral MV3 service worker that coordinates
 *   translations (Local Rule-Based or Gemini 3.5 Flash-Lite), saves the study
 *   log, and publishes each gloss packet to chrome.storage.session for Phase 2.
 * - popup.html / popup.js / popup.css: The 360px control panel where the user
 *   picks Display Mode, Engine, Input Source, API Key, Compare Engines, and
 *   Tutorial Study Log.
 * - content.js: Classic injected script that observes YouTube & HTML5 video
 *   captions and renders the draggable Shadow DOM overlay above video controls.
 *
 * MV3 Service Worker Rule:
 * Service workers sleep after ~30s of inactivity, so we NEVER keep persistent
 * state in global JS variables. All settings, API keys, and study notes live in
 * chrome.storage.local, and the latest Phase 2 gloss packet lives in
 * chrome.storage.session.
 */

/* global importScripts, SignBridgeGlossEngine */
importScripts('gloss-engine.js');

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const DEFAULT_SETTINGS = {
  displayMode: 'dual',        // 'off' | 'english' | 'gloss' | 'dual'
  engine: 'rule-based',       // 'rule-based' | 'gemini'
  inputSource: 'captions'     // 'captions' | 'sandbox'
};

// Strict system instruction enforcing the shared Phase 1 / Phase 2 JSON contract.
const GEMINI_SYSTEM_INSTRUCTION = [
  'You are SignBridge, a specialist English-to-Sign-Language Gloss translator for deaf and hard-of-hearing learners watching online video tutorials.',
  'Convert the input English sentence into authentic sign-language gloss (Time-Topic-Comment order, concise uppercase gloss tokens, dropped English filler words like a/an/the/is/are/do, lemmatized verbs, and WH-words at the end of WH-questions).',
  'Identify relevant non-manual grammar hints such as "BROW-UP (yes/no question)", "BROW-DOWN (wh-question)", "HEAD-SHAKE (negation)", "BROW-UP (topic/conditional)", or "HEAD-NOD (affirmation)".',
  'Return ONLY a single valid JSON object with this EXACT shape and no markdown fences or extra commentary:',
  '{',
  '  "sourceText": "<original English sentence>",',
  '  "glossTokens": ["TOKEN1", "TOKEN2"],',
  '  "glossString": "TOKEN1 TOKEN2",',
  '  "nonManualHints": ["BROW-UP (yes/no question)"]',
  '}',
  'Rules:',
  '- glossTokens MUST be an array of uppercase strings (e.g., ["TOMORROW", "SHOP", "YOU", "GO"]).',
  '- glossString MUST be glossTokens joined by single spaces.',
  '- nonManualHints MUST be an array of short strings (empty array [] if none apply).'
].join('\n');

/**
 * Initialize default settings on first install without overwriting existing user data.
 */
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const existing = await chrome.storage.local.get([
      'displayMode',
      'engine',
      'inputSource',
      'studyLog'
    ]);
    const patch = {};
    if (!existing.displayMode) patch.displayMode = DEFAULT_SETTINGS.displayMode;
    if (!existing.engine) patch.engine = DEFAULT_SETTINGS.engine;
    if (!existing.inputSource) patch.inputSource = DEFAULT_SETTINGS.inputSource;
    if (!Array.isArray(existing.studyLog)) patch.studyLog = [];
    if (Object.keys(patch).length > 0) {
      await chrome.storage.local.set(patch);
    }
  } catch (err) {
    console.error('[SignBridge] onInstalled init error:', err);
  }
});

/**
 * PHASE 2 HANDOFF POINT (3D Sign Avatar):
 * Every translated gloss packet (whether Rule-Based or Gemini) is published to
 * `chrome.storage.session` under `signbridgeLatestGlossPacket`.
 *
 * In Phase 2, the Three.js 3D Sign Avatar panel/overlay can subscribe to
 * `chrome.storage.onChanged` (areaName === "session") OR listen for the
 * `signbridge:gloss-packet` CustomEvent dispatched in content.js, and feed
 * `packet.glossTokens` + `packet.nonManualHints` straight into its pose sequencer.
 */
async function publishPhase2HandoffPacket(packet) {
  try {
    if (chrome.storage?.session) {
      await chrome.storage.session.set({
        signbridgeLatestGlossPacket: packet
      });
    }
  } catch (err) {
    console.warn('[SignBridge] Failed to persist session handoff packet:', err);
  }
}

/**
 * Normalizes any model output into the exact 6-field SignBridge JSON contract.
 */
function normalizeGlossPacket(rawObj, sourceText, modeUsed, latencyMs) {
  let tokens = [];
  if (Array.isArray(rawObj?.glossTokens)) {
    tokens = rawObj.glossTokens
      .map((t) => String(t || '').trim().toUpperCase())
      .filter(Boolean);
  } else if (typeof rawObj?.glossString === 'string') {
    tokens = rawObj.glossString
      .trim()
      .split(/\s+/)
      .map((t) => t.toUpperCase())
      .filter(Boolean);
  }

  const glossString =
    typeof rawObj?.glossString === 'string' && rawObj.glossString.trim()
      ? rawObj.glossString.trim().toUpperCase()
      : tokens.join(' ');

  if (tokens.length === 0 && glossString) {
    tokens = glossString.split(/\s+/).filter(Boolean);
  }

  const nonManualHints = Array.isArray(rawObj?.nonManualHints)
    ? rawObj.nonManualHints.map((h) => String(h || '').trim()).filter(Boolean)
    : [];

  return {
    sourceText,
    glossTokens: tokens,
    glossString,
    nonManualHints,
    modeUsed,
    latencyMs: Math.max(1, Math.round(latencyMs))
  };
}

/**
 * Extracts a JSON object from Gemini text output (strips accidental ```json fences).
 */
function parseGeminiJson(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Calls the Gemini 3.5 Flash-Lite REST endpoint with strict JSON output.
 *
 * WHY `temperature`, `top_p`, and `top_k` ARE OMITTED:
 * On Gemini 3.5 Flash-Lite, legacy sampling knobs (`temperature`, `top_p`, `top_k`)
 * are deprecated / discouraged because the model manages decoding internally
 * alongside its reasoning budget. Instead, we guide structure with a strict
 * `system_instruction`, `responseMimeType: "application/json"`, and
 * `thinkingConfig: { thinkingLevel: "minimal" }` to keep latency low for
 * real-time video captions.
 */
async function callGeminiFlashLite(sourceText, apiKey) {
  const start = performance.now();

  const buildPayload = (includeThinkingConfig) => {
    const generationConfig = {
      responseMimeType: 'application/json'
    };
    if (includeThinkingConfig) {
      generationConfig.thinkingConfig = {
        thinkingLevel: 'minimal'
      };
    }

    return {
      system_instruction: {
        parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }]
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: sourceText }]
        }
      ],
      generationConfig
    };
  };

  const sendRequest = async (includeThinkingConfig) => {
    return fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Pass key via header instead of URL query string to reduce leak surface.
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(buildPayload(includeThinkingConfig))
    });
  };

  let response = await sendRequest(true);

  // If the endpoint rejects `thinkingConfig` on a given API version, retry cleanly without it.
  if (response.status === 400) {
    const errText = await response.text();
    if (/thinking/i.test(errText)) {
      response = await sendRequest(false);
    } else {
      throw new Error(`Gemini HTTP 400: ${errText.slice(0, 180)}`);
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Gemini HTTP ${response.status}: ${errText.slice(0, 180) || response.statusText}`);
  }

  const data = await response.json();
  const candidateText = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || '')
    .join('')
    .trim();

  if (!candidateText) {
    throw new Error('Gemini returned an empty response.');
  }

  const parsed = parseGeminiJson(candidateText);
  const latencyMs = performance.now() - start;
  return normalizeGlossPacket(parsed, sourceText, 'gemini', latencyMs);
}

/**
 * Translates text using the selected engine, falling back cleanly to Rule-Based
 * if Gemini is requested without a local API key or if the API call fails.
 */
async function handleTranslate(rawText, requestedEngine) {
  const sourceText = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!sourceText) {
    return {
      ok: true,
      packet: SignBridgeGlossEngine.translateRuleBased(''),
      fallbackNotice: null
    };
  }

  const stored = await chrome.storage.local.get(['engine', 'geminiApiKey']);
  const engine = requestedEngine || stored.engine || 'rule-based';

  if (engine !== 'gemini') {
    const packet = SignBridgeGlossEngine.translateRuleBased(sourceText);
    await publishPhase2HandoffPacket(packet);
    return { ok: true, packet, fallbackNotice: null };
  }

  const apiKey = (stored.geminiApiKey || '').trim();
  if (!apiKey) {
    const packet = SignBridgeGlossEngine.translateRuleBased(sourceText);
    await publishPhase2HandoffPacket(packet);
    return {
      ok: true,
      packet,
      fallbackNotice: 'No Gemini API key saved locally — fell back to Rule-Based.'
    };
  }

  try {
    const packet = await callGeminiFlashLite(sourceText, apiKey);
    await publishPhase2HandoffPacket(packet);
    return { ok: true, packet, fallbackNotice: null };
  } catch (err) {
    console.warn('[SignBridge] Gemini error, falling back to Rule-Based:', err);
    const packet = SignBridgeGlossEngine.translateRuleBased(sourceText);
    await publishPhase2HandoffPacket(packet);
    return {
      ok: true,
      packet,
      fallbackNotice: `Gemini unavailable (${err.message}) — fell back to Rule-Based.`
    };
  }
}

/**
 * Runs BOTH Rule-Based and Gemini 3.5 Flash-Lite side-by-side for comparison.
 */
async function handleCompareEngines(rawText) {
  const sourceText = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!sourceText) {
    return { ok: false, error: 'Enter or capture a sentence first.' };
  }

  const ruleBasedPacket = SignBridgeGlossEngine.translateRuleBased(sourceText);
  const geminiResult = await handleTranslate(sourceText, 'gemini');

  return {
    ok: true,
    ruleBased: ruleBasedPacket,
    gemini: geminiResult.packet,
    geminiFallbackNotice: geminiResult.fallbackNotice
  };
}

/**
 * Appends a saved English + Gloss line to the Tutorial Study Log in chrome.storage.local.
 */
async function handleSaveStudyLine(packet) {
  if (!packet || !packet.sourceText) {
    return { ok: false, error: 'Nothing to save yet.' };
  }

  const { studyLog = [] } = await chrome.storage.local.get('studyLog');
  const latest = studyLog[0];
  if (latest && latest.sourceText === packet.sourceText && latest.glossString === packet.glossString) {
    return { ok: true, studyLog, duplicate: true };
  }

  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceText: packet.sourceText,
    glossString: packet.glossString || '',
    nonManualHints: Array.isArray(packet.nonManualHints) ? packet.nonManualHints : [],
    modeUsed: packet.modeUsed || 'rule-based',
    savedAt: new Date().toISOString()
  };

  const updated = [entry, ...studyLog].slice(0, 100);
  await chrome.storage.local.set({ studyLog: updated });
  return { ok: true, studyLog: updated, duplicate: false };
}

/**
 * Central MV3 message router (uses async IIFE + `return true` to keep channel open).
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'TRANSLATE_TEXT': {
          const result = await handleTranslate(message.text, message.engine);
          sendResponse(result);
          break;
        }
        case 'COMPARE_ENGINES': {
          const result = await handleCompareEngines(message.text);
          sendResponse(result);
          break;
        }
        case 'SAVE_STUDY_LINE': {
          const result = await handleSaveStudyLine(message.packet);
          sendResponse(result);
          break;
        }
        case 'GET_LATEST_PACKET': {
          const data = chrome.storage?.session
            ? await chrome.storage.session.get('signbridgeLatestGlossPacket')
            : {};
          sendResponse({ ok: true, packet: data.signbridgeLatestGlossPacket || null });
          break;
        }
        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message?.type}` });
      }
    } catch (err) {
      console.error('[SignBridge] Message handler error:', err);
      sendResponse({ ok: false, error: err.message || 'Unexpected error' });
    }
  })();

  return true; // Required in MV3 for asynchronous sendResponse calls.
});
