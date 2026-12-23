/**
 * SignBridge — Local Rule-Based Speech-to-Gloss Engine (gloss-engine.js)
 *
 * Plain-English overview:
 * This file runs completely offline inside Chrome (zero API cost, < 5ms latency).
 * It takes a plain English sentence and turns it into uppercase sign-language
 * gloss tokens plus non-manual grammar hints (like eyebrow raises or head shakes).
 *
 * WHY RULE-BASED GLOSSING FALLS SHORT (and why we benchmark it against Gemini):
 * 1. Idioms & phrasing: "kick off the server" or "break down the bug" are literal
 *    word-by-word drops here, whereas an LLM understands the intended meaning
 *    ("START SERVER", "EXPLAIN BUG").
 * 2. Ambiguous words: "run a script" vs. "run outside" vs. "run out of time"
 *    use completely different signs, which a simple dictionary cannot tell apart.
 * 3. True topic-comment & spatial grammar: Sign languages establish a topic,
 *    place concepts in 3D signing space, and use classifiers. Simple time-first
 *    and WH-last rules only approximate the surface word order.
 * 4. Nuanced facial grammar: Rhetorical questions, conditionals, and emphasis
 *    depend on sentence context, not just punctuation marks.
 *
 * Compatibility note:
 * Written as a classic IIFE attaching to `globalThis.SignBridgeGlossEngine`
 * with NO ES `import`/`export` statements so it works cleanly in MV3 service
 * workers (`importScripts`), extension popups (`<script>`), and classic scripts.
 */

(function initSignBridgeGlossEngine(root) {
  'use strict';

  // Common English filler / function words typically omitted in sign gloss.
  const STOP_WORDS = new Set([
    'a', 'an', 'the',
    'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being',
    'do', 'does', 'did',
    'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'into', 'onto',
    'that', 'this', 'these', 'those', 'it', 'its', 'there',
    'just', 'really', 'very', 'so', 'well', 'um', 'uh', 'like', 'actually',
    'basically', 'simply', 'please', 'okay', 'ok'
  ]);

  // Contractions expanded before tokenization so negation ("n't") is never lost.
  const CONTRACTIONS = [
    [/\bcan't\b/gi, 'cannot'],
    [/\bwon't\b/gi, 'will not'],
    [/\bdon't\b/gi, 'do not'],
    [/\bdoesn't\b/gi, 'does not'],
    [/\bdidn't\b/gi, 'did not'],
    [/\bisn't\b/gi, 'is not'],
    [/\baren't\b/gi, 'are not'],
    [/\bwasn't\b/gi, 'was not'],
    [/\bweren't\b/gi, 'were not'],
    [/\bhaven't\b/gi, 'have not'],
    [/\bhasn't\b/gi, 'has not'],
    [/\bhadn't\b/gi, 'had not'],
    [/\bcouldn't\b/gi, 'could not'],
    [/\bshouldn't\b/gi, 'should not'],
    [/\bwouldn't\b/gi, 'would not'],
    [/\bi'm\b/gi, 'i am'],
    [/\byou're\b/gi, 'you are'],
    [/\bwe're\b/gi, 'we are'],
    [/\bthey're\b/gi, 'they are'],
    [/\bhe's\b/gi, 'he is'],
    [/\bshe's\b/gi, 'she is'],
    [/\bit's\b/gi, 'it is'],
    [/\blet's\b/gi, 'let us'],
    [/\bi'll\b/gi, 'i will'],
    [/\byou'll\b/gi, 'you will'],
    [/\bwe'll\b/gi, 'we will'],
    [/\bi've\b/gi, 'i have'],
    [/\byou've\b/gi, 'you have'],
    [/\bwe've\b/gi, 'we have']
  ];

  // Lightweight lemmatization table for common tutorial & conversational words.
  const LEMMA_MAP = {
    going: 'go', went: 'go', gone: 'go', goes: 'go',
    running: 'run', ran: 'run', runs: 'run',
    making: 'make', made: 'make', makes: 'make',
    taking: 'take', took: 'take', taken: 'take', takes: 'take',
    building: 'build', built: 'build', builds: 'build',
    writing: 'write', wrote: 'write', written: 'write', writes: 'write',
    using: 'use', used: 'use', uses: 'use',
    creating: 'create', created: 'create', creates: 'create',
    calling: 'call', called: 'call', calls: 'call',
    storing: 'store', stored: 'store', stores: 'store',
    sending: 'send', sent: 'send', sends: 'send',
    getting: 'get', got: 'get', gotten: 'get', gets: 'get',
    having: 'have', had: 'have', has: 'have',
    seeing: 'see', saw: 'see', seen: 'see', sees: 'see',
    saying: 'say', said: 'say', says: 'say',
    coming: 'come', came: 'come', comes: 'come',
    giving: 'give', gave: 'give', given: 'give', gives: 'give',
    knowing: 'know', knew: 'know', known: 'know', knows: 'know',
    thinking: 'think', thought: 'think', thinks: 'think',
    finding: 'find', found: 'find', finds: 'find',
    telling: 'tell', told: 'tell', tells: 'tell',
    working: 'work', worked: 'work', works: 'work',
    learning: 'learn', learned: 'learn', learns: 'learn',
    watching: 'watch', watched: 'watch', watches: 'watch',
    clicking: 'click', clicked: 'click', clicks: 'click',
    testing: 'test', tested: 'test', tests: 'test',
    passing: 'pass', passed: 'pass', passes: 'pass',
    returning: 'return', returned: 'return', returns: 'return',
    saving: 'save', saved: 'save', saves: 'save',
    loading: 'load', loaded: 'load', loads: 'load',
    failing: 'fail', failed: 'fail', fails: 'fail',
    adding: 'add', added: 'add', adds: 'add',
    removing: 'remove', removed: 'remove', removes: 'remove',
    updating: 'update', updated: 'update', updates: 'update',
    opening: 'open', opened: 'open', opens: 'open',
    closing: 'close', closed: 'close', closes: 'close',
    starting: 'start', started: 'start', starts: 'start',
    stopping: 'stop', stopped: 'stop', stops: 'stop',
    checking: 'check', checked: 'check', checks: 'check',
    fetching: 'fetch', fetched: 'fetch', fetches: 'fetch',
    parsing: 'parse', parsed: 'parse', parses: 'parse',
    cannot: 'not',
    children: 'child',
    people: 'person',
    files: 'file',
    functions: 'function',
    variables: 'variable',
    errors: 'error',
    keys: 'key',
    tokens: 'token',
    buttons: 'button',
    videos: 'video',
    captions: 'caption',
    lines: 'line',
    arrays: 'array',
    objects: 'object',
    components: 'component',
    requests: 'request',
    responses: 'response',
    queries: 'query',
    promises: 'promise',
    events: 'event',
    scripts: 'script',
    models: 'model',
    prompts: 'prompt'
  };

  // Words that should never have a trailing "s" stripped by the fallback suffix rule.
  const KEEP_TRAILING_S = new Set([
    'yes', 'this', 'thus', 'plus', 'css', 'js', 'ts', 'os', 'as', 'us', 'is',
    'class', 'pass', 'gloss', 'focus', 'status', 'always', 'sometimes',
    'process', 'access', 'address', 'canvas', 'async', 'props', 'devtools'
  ]);

  // Time markers moved to the front (Time-Topic-Comment ordering).
  const TIME_WORDS = new Set([
    'YESTERDAY', 'TODAY', 'TOMORROW', 'NOW', 'LATER', 'BEFORE', 'AFTER',
    'FIRST', 'NEXT', 'THEN', 'FINALLY', 'ALWAYS', 'SOMETIMES', 'SOON',
    'TONIGHT', 'MORNING', 'NIGHT', 'RECENTLY', 'LATER', 'WEEK', 'MONTH', 'YEAR'
  ]);

  // WH-question markers moved to the end (common sign-language WH-final syntax).
  const WH_WORDS = new Set([
    'WHO', 'WHAT', 'WHERE', 'WHEN', 'WHY', 'HOW', 'WHICH'
  ]);

  // Negation markers detected for HEAD-SHAKE non-manual cues.
  const NEGATION_WORDS = new Set([
    'NOT', 'NEVER', 'NO', 'NONE', 'NOTHING', 'CANNOT', 'WITHOUT'
  ]);

  // Leading auxiliaries that signal a yes/no question even if punctuation is missing.
  const YES_NO_STARTERS = new Set([
    'are', 'is', 'am', 'do', 'does', 'did', 'can', 'could',
    'will', 'would', 'should', 'have', 'has', 'had'
  ]);

  function expandContractions(text) {
    let out = text;
    for (const [pattern, replacement] of CONTRACTIONS) {
      out = out.replace(pattern, replacement);
    }
    return out;
  }

  function lemmatizeWord(word) {
    if (LEMMA_MAP[word]) return LEMMA_MAP[word];

    // Gentle suffix stripping with length guards to avoid mangling short words.
    if (word.length > 5 && word.endsWith('ing')) {
      const stem = word.slice(0, -3);
      // Handle doubled final consonant (e.g., "stopping" -> "stop").
      if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
        return stem.slice(0, -1);
      }
      return stem;
    }
    if (word.length > 4 && word.endsWith('ies')) {
      return word.slice(0, -3) + 'y';
    }
    if (word.length > 4 && word.endsWith('ed')) {
      const stem = word.slice(0, -2);
      if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
        return stem.slice(0, -1);
      }
      return stem;
    }
    if (
      word.length > 3 &&
      word.endsWith('s') &&
      !word.endsWith('ss') &&
      !KEEP_TRAILING_S.has(word)
    ) {
      return word.slice(0, -1);
    }
    return word;
  }

  function detectNonManualHints(originalText, expandedLowerWords, upperTokens) {
    const hints = [];
    const trimmed = originalText.trim();
    const hasQuestionMark = trimmed.endsWith('?');
    const firstWord = expandedLowerWords[0] || '';
    const hasWhWord = upperTokens.some((t) => WH_WORDS.has(t));
    const hasNegation =
      upperTokens.some((t) => NEGATION_WORDS.has(t)) ||
      expandedLowerWords.some((w) => w === 'not' || w === 'never' || w === 'no' || w === 'cannot');

    if (hasWhWord && (hasQuestionMark || WH_WORDS.has(firstWord.toUpperCase()))) {
      hints.push('BROW-DOWN (wh-question)');
    } else if (hasQuestionMark || YES_NO_STARTERS.has(firstWord)) {
      hints.push('BROW-UP (yes/no question)');
    }

    if (hasNegation) {
      hints.push('HEAD-SHAKE (negation)');
    }

    if (firstWord === 'if' && !hasQuestionMark) {
      hints.push('BROW-UP (conditional/topic)');
    }

    return hints;
  }

  /**
   * Translates an English string into the shared SignBridge JSON packet.
   * Exact Phase 1 / Phase 2 contract:
   * {
   *   sourceText: string,
   *   glossTokens: string[],
   *   glossString: string,
   *   nonManualHints: string[],
   *   modeUsed: "rule-based",
   *   latencyMs: number
   * }
   */
  function translateRuleBased(rawText) {
    const start = performance.now();
    const sourceText = String(rawText || '').replace(/\s+/g, ' ').trim();

    if (!sourceText) {
      return {
        sourceText: '',
        glossTokens: [],
        glossString: '',
        nonManualHints: [],
        modeUsed: 'rule-based',
        latencyMs: 0
      };
    }

    const expanded = expandContractions(sourceText);
    const rawWords = expanded
      .toLowerCase()
      .replace(/[^a-z0-9\s'-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

    const timeTokens = [];
    const whTokens = [];
    const negTokens = [];
    const coreTokens = [];

    for (let i = 0; i < rawWords.length; i++) {
      const w = rawWords[i].replace(/^'+|'+$/g, '');
      if (!w) continue;

      // Preserve negation words even if adjacent to auxiliaries.
      if (w === 'not' || w === 'never' || w === 'no' || w === 'none' || w === 'nothing' || w === 'cannot') {
        const negToken = w === 'cannot' ? 'NOT' : w.toUpperCase();
        negTokens.push(negToken);
        continue;
      }

      if (STOP_WORDS.has(w)) continue;

      // Collapse "will" into FUTURE time marker.
      if (w === 'will') {
        timeTokens.push('FUTURE');
        continue;
      }

      const lemma = lemmatizeWord(w);
      const upper = lemma.toUpperCase();
      if (!upper) continue;

      if (TIME_WORDS.has(upper)) {
        timeTokens.push(upper);
      } else if (WH_WORDS.has(upper)) {
        whTokens.push(upper);
      } else {
        coreTokens.push(upper);
      }
    }

    // Time-first, core topic/comment in the middle, negation & WH-word at the end.
    const glossTokens = [...timeTokens, ...coreTokens, ...negTokens, ...whTokens];
    const nonManualHints = detectNonManualHints(sourceText, rawWords, glossTokens);
    const latencyMs = Math.max(1, Math.round(performance.now() - start));

    return {
      sourceText,
      glossTokens,
      glossString: glossTokens.join(' '),
      nonManualHints,
      modeUsed: 'rule-based',
      latencyMs
    };
  }

  root.SignBridgeGlossEngine = {
    translateRuleBased
  };
})(globalThis);
