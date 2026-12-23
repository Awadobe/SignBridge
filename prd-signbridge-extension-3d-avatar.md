# Product Requirements Document (PRD): SignBridge Extension & 3D Avatar

## 1. Agent Instructions (For Antigravity / Codex)

* **Separate Workspace:** Build inside its own folder/repo (`signbridge-extension/`). Do NOT modify `Sign-to-Text Lab`.
* **Auto-Logging Rule:** After completing each phase, append a concise entry to `PROGRESS_LOG.md` documenting files changed, bugs fixed, and AI concepts demonstrated.
* **GitHub Safety:** Never hardcode API keys. Exclude `.env`, `.env.local`, `node_modules/`, and `dist/` in `.gitignore`. For local testing inside the extension, store user-entered keys only in `chrome.storage.local`.

---

## 2. Shared Data Contract (Connecting Gloss Engine → 3D Avatar)

Every translation engine (Rule-Based, Gemini API, or Fine-Tuned Vertex AI) MUST output the same JSON structure so the UI and 3D Avatar never care which model generated it:

```json
{
  "sourceText": "Are you going to the shop tomorrow?",
  "glossTokens": ["TOMORROW", "SHOP", "YOU", "GO"],
  "glossString": "TOMORROW SHOP YOU-GO?",
  "nonManualHints": ["eyebrows_up (yes/no question)"],
  "unknownTokens": [],
  "engineUsed": "gemini-3.5-flash-lite",
  "latencyMs": 148
}
```

---

## 3. Tech Stack

* **Extension Shell:** Chrome Extension (**Manifest V3**), HTML, CSS (dark glassmorphic UI), Vanilla JavaScript / Vite.
* **Audio & Caption Capture:**
  * *Baseline:* HTML5 `<track>` cues / visible DOM captions (e.g., YouTube caption container).
  * *Live Audio:* `chrome.tabCapture.getMediaStreamId()` + Offscreen Document (`AudioContext` pass-through so the tab never mutes).
* **Speech-to-Text (ASR):** `gemini-transcribe-live-1` / `gemini-transcribe-1` (cloud) or local Whisper via Transformers.js (WebGPU/WASM).
* **Text-to-Gloss NLP:** Rule-Based JS Baseline vs. `gemini-3.5-flash-lite` (no deprecated `temperature`/`top_p`/`top_k` params; use system instructions + `thinking_level: "minimal"`). Optional Phase 2: Vertex AI supervised fine-tuning on English→Gloss JSONL.
* **3D Avatar Output (Phase 2):** **Three.js** rendering a lightweight rigged upper-body/hand avatar (or 3D hand skeleton) driven by recorded MediaPipe 3D pose keyframes + smooth interpolation + fingerspelling fallback.

---

## 4. Phased Functional Requirements

### Phase 1: Extension Shell & Speech-to-Gloss Engine (MVP)

* **Popup Controls:**
  * Mode toggle: `Off` | `English` | `Gloss` | `Dual (English + Gloss)`.
  * Engine selector: `Rule-Based (Local)` vs. `Gemini 3.5 Flash-Lite`.
  * Input source: `Type / Mic Test` (works immediately) + `Video Captions`.
  * Local API key field saved only in `chrome.storage.local`.
* **Floating Video Overlay:**
  * Draggable dark glassmorphic bar (`rgba(11,15,23,0.88)`, cyan `#22D3EE` gloss token pills, monospace latency badge).
  * Shows non-manual cue badges (e.g., `Q: Eyebrows Up`).
  * Quick **Compare Engines** panel to run one sentence through Rule-Based and Gemini side-by-side.

### Phase 2: Live Tab Audio Capture (Works on Any Video)

* Use `chrome.tabCapture.getMediaStreamId()` triggered by user click, passed to an offscreen document.
* Route captured audio back to speakers via `AudioContext` so video sound continues playing.
* Chunk audio into short windows (3–5s) and send to ASR (`gemini-transcribe-1` or local Whisper WebGPU), piping transcribed text into the Phase 1 gloss engine.

### Phase 3: 3D Sign Avatar Overlay (Three.js)

* Add a floating, resizable **Avatar Window** toggle in the corner of the video player.
* Render a lightweight **Three.js** 3D hand/upper-body skeleton or rigged avatar.
* Build a JSON pose dictionary for 15–20 core tutorial/conversational signs (recorded cleanly via MediaPipe landmarks—no motion-capture gloves needed).
* **Sequencer:** Play `glossTokens` one after another with smooth pose-to-pose interpolation, playback speed control (`0.5x`, `0.75x`, `1x` for learners), and automatic **fingerspelling fallback** for any token not yet in the dictionary.

---

## 5. Non-Functional Requirements

* **Low Latency:** Rule-based gloss `< 10ms`; Gemini Flash-Lite gloss `< 600ms`; 3D avatar playback at 30+ FPS.
* **Learner-Friendly Controls:** Pause, replay last phrase, and adjust avatar signing speed without leaving the video.