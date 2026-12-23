# SignBridge Extension — Progress Log

## Phase 1 — SignBridge Extension MVP (Dec 23, 2026)

### 1. Files Created
- `.gitignore` — Excludes `.env`, `.env.local`, `.env.*.local`, `node_modules/`, `dist/`, and `.DS_Store` from Git commits.
- `.env.example` — Documents the production backend-proxy security rule vs. local-sprint `chrome.storage.local` key storage.
- `manifest.json` — Zero-build Manifest V3 extension configuration (`storage` permission, `https://generativelanguage.googleapis.com/*` host permission, popup action, service worker, content script, and PNG icons).
- `icons/icon-16.png`, `icons/icon-48.png`, `icons/icon-128.png` — Dark-mode AI Studio extension icons at exact pixel dimensions.
- `gloss-engine.js` — Offline local Rule-Based Speech-to-Gloss engine (`< 5 ms`) with contraction expansion, filler stripping, simple lemmatization, time-first / WH-last ordering, and basic non-manual hint detection.
- `background.js` — MV3 service worker handling `TRANSLATE_TEXT`, `COMPARE_ENGINES`, `SAVE_STUDY_LINE`, and `GET_LATEST_PACKET`, calling `gemini-3.5-flash-lite` via REST with clean fallback to Rule-Based, and publishing each packet to `chrome.storage.session`.
- `popup.html`, `popup.css`, `popup.js` — 360px Dark-Mode AI Studio popup with Display Mode toggle (`Off | English | Gloss | Dual`), Engine selector, collapsible local-only API Key Settings, Input Source selector (`Video Captions`, `Sandbox / Mic`, and disabled `Tab Audio — Phase 1B`), side-by-side **Compare Engines**, Phase 2 JSON contract preview, and **Tutorial Study Log** with `Copy Notes`.
- `content.js` — Classic MV3 injected script (zero ES `import` statements) with YouTube caption `MutationObserver` + HTML5 `<video>` `<track>` cue fallback, Shadow DOM glassmorphic overlay, pointer-capture dragging via grip handle, compact top micro-bar, `?` accessibility tooltip, and `signbridge:gloss-packet` Phase 2 handoff event.

### 2. GitHub & Security Safety Checks
- Created `.gitignore` first so `.env` / `.env.local` / `.env.*.local` are never staged.
- Zero hardcoded API keys anywhere in source files.
- Gemini API key is stored **only** in `chrome.storage.local` via the popup and passed in the `x-goog-api-key` header (not in URL query strings).
- No inline scripts or inline event handlers in `popup.html` (strict MV3 CSP compliance).

### 3. End-to-End Pipeline Flow
1. **Capture:** `content.js` reads YouTube `.ytp-caption-segment` updates (coalesced & deduplicated) or HTML5 `<track>` `cuechange` events—or `popup.js` accepts typed / Web Speech API dictated text in `Sandbox / Mic` mode.
2. **Translate:** `background.js` routes the sentence to either `gloss-engine.js` (`Rule-Based`) or the `gemini-3.5-flash-lite` REST endpoint (omitting deprecated `temperature`, `top_p`, and `top_k`; using `system_instruction`, `responseMimeType: "application/json"`, and `thinkingConfig.thinkingLevel: "minimal"` with automatic retry if unsupported).
3. **Shared JSON Contract:** Both engines return the exact 6-field packet: `{ sourceText, glossTokens, glossString, nonManualHints, modeUsed, latencyMs }`.
4. **Render & Handoff:** `content.js` renders the Shadow DOM overlay above video controls, saves `signbridgeLatestGlossPacket` in `chrome.storage.session` (via `background.js`), and dispatches `window.dispatchEvent(new CustomEvent('signbridge:gloss-packet', { detail: packet }))` for the Phase 2 3D avatar.

### 4. Quirks & Design Notes
- **Why Rule-Based falls short:** Literal filler-word stripping and suffix rules miss idioms, ambiguous tutorial verbs (e.g., "run a script" vs. "run outside"), and true spatial/topic-comment restructuring. Benchmarking against `gemini-3.5-flash-lite` in **Compare Engines** makes this gap concrete.
- **MV3 Service Worker lifetime:** Service workers terminate when idle, so no state is stored in global variables; all preferences, API keys, and study notes live in `chrome.storage.local` and the latest packet lives in `chrome.storage.session`.
- **Classic Content Script:** `content.js` uses a self-contained IIFE without ES module imports so Chrome loads it directly unpacked with zero build step.
- **Accessibility transparency:** Written gloss is a learner bridge, not a standalone caption replacement—explicitly communicated via the overlay's `?` tooltip and Dual Mode default.

### 5. Next Steps
- **Phase 1B (Live Tab Audio):** Implement `chrome.tabCapture.getMediaStreamId()` triggered by user click, open a `chrome.offscreen` document with `AudioContext` pass-through so the tab remains unmuted, and stream short audio chunks to ASR.
- **Phase 2 (3D Sign Avatar & Fine-Tuning):** Subscribe to `signbridge:gloss-packet` / `chrome.storage.session` in a Three.js 3D avatar overlay with MediaPipe-recorded pose keyframes, learner playback speed (`0.5x` / `0.75x` / `1x`), fingerspelling fallback, and optional Vertex AI fine-tuning on English→Gloss JSONL.
