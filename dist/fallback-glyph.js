// Model-free glyph extraction. Layout only asks for cheap metrics; actual
// centreline work is deferred to a worker or short, cooperative idle slices.
import {
  GLYPH_SIZE, GLYPH_FONT, GLYPH_ORIGIN_X, GLYPH_BASELINE, GLYPH_FONT_SIZE,
  glyphAdvance, extractGlyphSteps, emptyGlyph,
} from './glyph-kernel.js';

const CACHE_LIMIT = 256;
const cache = new Map();
const metricCache = new Map();
const pending = new Map();
const queue = [];
let canvas, context, worker = null, workerState = 'unknown';
let active = null, nextId = 0, workerTimer = 0;

function keep(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value);
  return value;
}

function readCache(map, key) {
  const value = map.get(key);
  if (value) {
    map.delete(key);
    map.set(key, value);
  }
  return value;
}

function getContext() {
  if (context) return context;
  canvas = typeof document !== 'undefined'
    ? document.createElement('canvas')
    : new OffscreenCanvas(GLYPH_SIZE, GLYPH_SIZE);
  canvas.width = canvas.height = GLYPH_SIZE;
  context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas 2D is unavailable');
  context.font = GLYPH_FONT;
  context.textBaseline = 'alphabetic';
  return context;
}

/** Layout metrics only: no draw, pixel readback, thinning, or graph traversal. */
export function fallbackGlyphMetrics(char) {
  const known = readCache(cache, char) || readCache(metricCache, char);
  if (known) return known;
  let width;
  // The CJK advance is fixed, so ordinary Chinese paste does not even create a
  // canvas. Other symbols only need inexpensive native font measurement.
  if (!/[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f]/u.test(char)) {
    try { width = getContext().measureText(char).width; } catch { width = GLYPH_FONT_SIZE; }
  }
  return keep(metricCache, char, {
    advance: glyphAdvance(char, width), strokes: [], pending: true,
  });
}

export function peekFallbackGlyph(char) {
  return readCache(cache, char) || null;
}

function raster(char) {
  const ctx = getContext();
  ctx.clearRect(0, 0, GLYPH_SIZE, GLYPH_SIZE);
  ctx.fillText(char, GLYPH_ORIGIN_X, GLYPH_BASELINE);
  return ctx.getImageData(0, 0, GLYPH_SIZE, GLYPH_SIZE).data;
}

/** Compatibility path; interactive callers should use requestFallbackGlyph. */
export function fallbackGlyph(char) {
  const known = readCache(cache, char);
  if (known) return known;
  const advance = fallbackGlyphMetrics(char).advance;
  try {
    const steps = extractGlyphSteps(raster(char), advance);
    let result;
    do { result = steps.next(); } while (!result.done);
    return keep(cache, char, result.value);
  } catch {
    return keep(cache, char, emptyGlyph(advance));
  }
}

/** Deduplicated async request. Higher priorities run before speculative work. */
export function requestFallbackGlyph(char, { priority = 0 } = {}) {
  const known = readCache(cache, char);
  if (known) return Promise.resolve(known);
  const existing = pending.get(char);
  if (existing) {
    existing.priority = Math.max(existing.priority, priority);
    return existing.promise;
  }
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  const request = { id: ++nextId, char, priority, promise, resolve };
  pending.set(char, request);
  queue.push(request);
  pump();
  return promise;
}

/** Queue at most `limit` new characters; returns the number newly scheduled. */
export function prefetchFallbackGlyphs(chars, { limit = 24 } = {}) {
  let count = 0;
  const seen = new Set();
  for (const char of chars) {
    if (seen.size >= limit || queue.length >= 48) break;
    if (seen.has(char) || /\s/u.test(char)) continue;
    seen.add(char);
    if (cache.has(char) || pending.has(char)) continue;
    requestFallbackGlyph(char, { priority: -1 });
    count++;
  }
  return count;
}

function startWorker() {
  if (workerState !== 'unknown') return;
  if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') {
    workerState = 'disabled';
    return;
  }
  try {
    workerState = 'starting';
    worker = new Worker(new URL('./glyph-worker.js', import.meta.url), {
      type: 'module', name: 'penna-glyphs',
    });
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        clearTimeout(workerTimer);
        if (!data.supported) { failWorker(); return; }
        workerState = 'ready';
        pump();
      } else if (data.type === 'glyph' && active?.id === data.id) {
        clearTimeout(workerTimer);
        finish(active, data.glyph);
      } else if (data.type === 'error') {
        failWorker();
      }
    };
    worker.onerror = event => {
      event.preventDefault();
      failWorker();
    };
    worker.onmessageerror = () => failWorker();
    workerTimer = setTimeout(failWorker, 1800);
  } catch {
    workerState = 'disabled';
    worker?.terminate();
    worker = null;
  }
}

function failWorker() {
  clearTimeout(workerTimer);
  worker?.terminate();
  worker = null;
  workerState = 'disabled';
  if (active) runOnMain(active);
  else pump();
}

function pump() {
  if (active || !queue.length) return;
  startWorker();
  if (workerState === 'starting') return;
  let best = 0;
  for (let i = 1; i < queue.length; i++) {
    if (queue[i].priority > queue[best].priority) best = i;
  }
  active = queue.splice(best, 1)[0];
  const known = readCache(cache, active.char);
  if (known) { finish(active, known); return; }
  if (workerState === 'ready') {
    try {
      worker.postMessage({ id: active.id, char: active.char });
      workerTimer = setTimeout(failWorker, 2400);
    } catch { failWorker(); }
  } else {
    runOnMain(active);
  }
}

function finish(request, result) {
  keep(cache, request.char, result);
  pending.delete(request.char);
  if (active === request) active = null;
  request.resolve(result);
  pump();
}

function scheduleSlice(callback) {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(callback, { timeout: 80 });
  } else {
    setTimeout(() => callback(null), 0);
  }
}

function runOnMain(request) {
  if (request.mainStarted) return;
  request.mainStarted = true;
  let steps;
  const advance = fallbackGlyphMetrics(request.char).advance;
  const slice = deadline => {
    try {
      const started = performance.now();
      if (!steps) steps = extractGlyphSteps(raster(request.char), advance);
      let result;
      // The kernel yields during scans and path tracing, not only between
      // characters. Even an elaborate single glyph cooperates with animation.
      do {
        result = steps.next();
        if (result.done) { finish(request, result.value); return; }
      } while (performance.now() - started < 2 &&
        (!deadline || deadline.didTimeout || deadline.timeRemaining() > 0.5));
      scheduleSlice(slice);
    } catch {
      finish(request, emptyGlyph(advance));
    }
  };
  scheduleSlice(slice);
}
