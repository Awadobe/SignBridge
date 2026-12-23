# Concept Note: SignBridge Extension (Speech-to-Gloss + 3D Sign Avatar)

## 1. The Big Vision

**SignBridge** is a lightweight, toggleable browser extension designed to make **any online video tutorial accessible** to deaf, hard-of-hearing, and mute learners. When someone watches a coding tutorial, lecture, or how-to video on YouTube or the web, standard captions often use fast, dense English prose. SignBridge translates spoken video audio into **structured sign-language gloss** and drives a **real-time 3D sign avatar** floating cleanly in the corner of the screen—turning passive video watching into an interactive learning experience.

## 2. Why Build This Separately from Sign-to-Text Lab?

* **Different Direction:** `Sign-to-Text Lab` handles **Signer → Hearing** (camera input + MediaPipe + TensorFlow.js classifier). `SignBridge` handles **Hearing/Video → Signer** (audio/caption input + Speech-to-Gloss NLP + Three.js 3D Avatar).
* **Zero UI Clutter:** Keeping them as separate repositories/folders prevents overloading `Sign-to-Text Lab` with unrelated Chrome Extension tabs.
* **Modular Bridge:** Both projects share a single clean JSON contract (`glossTokens`, `glossString`, `nonManualHints`), so they can eventually connect into a two-way communication suite.

## 3. End-to-End Video Learning Flow

1. **Watch:** Learner opens any video tutorial (e.g., YouTube, Coursera, Vimeo).
2. **Toggle On:** Learner clicks the SignBridge extension icon and picks a display mode (`Off` | `English` | `Gloss` | `Dual` | `Avatar + Gloss`).
3. **Capture Speech:** Extension reads existing video captions (fast baseline) or captures live tab audio via Chrome's `tabCapture` + offscreen document.
4. **Translate to Gloss:** Text is converted into sign-language grammar (topic-comment order, dropped filler words, non-manual cues like eyebrow raises for questions) using either a local rule-based engine, **Gemini 3.5 Flash-Lite**, or (Phase 2) a **Vertex AI fine-tuned model**.
5. **Visual Sign Output:** A compact, draggable **3D Sign Avatar** (Three.js) performs the gloss sequence with smooth pose transitions and a fingerspelling fallback for unfamiliar technical terms.

## 4. Accessibility Note (Important for Reviews)

Written sign-language **gloss** (e.g., `TOMORROW STORE IX-1 GO`) is a linguistic notation and learner bridge—not a full replacement for standard captions on its own, because plain text lacks facial grammar and spatial pointing. Pairing **Dual Mode (English + Gloss)** with **non-manual hints** and a **3D Sign Avatar** addresses this gap directly.

## 5. Why This Goes Beyond a Base Model

* **Structured Sign Grammar:** Base LLMs frequently return literal capitalized English instead of authentic sign-language syntax. Benchmarking a local rule-based glosser vs. prompted `gemini-3.5-flash-lite` vs. a fine-tuned Vertex AI model measures real translation quality and latency.
* **Deterministic Real-Time Animation:** Generating raw AI video on the fly is too slow and distorts finger shapes. Mapping structured gloss tokens to 3D pose keyframes in **Three.js** gives fast, anatomically repeatable signing right in the browser.