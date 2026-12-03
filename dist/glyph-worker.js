import {
  GLYPH_SIZE, GLYPH_FONT, GLYPH_ORIGIN_X, GLYPH_BASELINE,
  glyphAdvance, extractGlyphSteps,
} from './glyph-kernel.js';

let canvas, ctx;
try {
  canvas = new OffscreenCanvas(GLYPH_SIZE, GLYPH_SIZE);
  ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Offscreen 2D is unavailable');
  ctx.font = GLYPH_FONT;
  ctx.textBaseline = 'alphabetic';
  self.postMessage({ type: 'ready', supported: true });
} catch {
  self.postMessage({ type: 'ready', supported: false });
}

self.onmessage = ({ data }) => {
  if (!ctx) return;
  const { id, char } = data;
  try {
    ctx.clearRect(0, 0, GLYPH_SIZE, GLYPH_SIZE);
    ctx.fillText(char, GLYPH_ORIGIN_X, GLYPH_BASELINE);
    const rgba = ctx.getImageData(0, 0, GLYPH_SIZE, GLYPH_SIZE).data;
    const advance = glyphAdvance(char, ctx.measureText(char).width);
    const steps = extractGlyphSteps(rgba, advance);
    let result;
    do { result = steps.next(); } while (!result.done);
    self.postMessage({ type: 'glyph', id, glyph: result.value });
  } catch {
    self.postMessage({ type: 'error', id });
  }
};
