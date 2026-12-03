# Penna · 纸间

A browser-local writing study, built for Sites. Open `dist/index.html` through a static web server. The deployment has no package install or build step and no external runtime requests.

## Experience

The complete viewport is textured, ruled paper. An initial handwritten line introduces an automatic demonstration. Type anywhere on the paper to start a fresh composition; Enter advances the line, Backspace edits, and Ctrl/Cmd-Z restores recent text. A collapsed panel contains four ink colours, writing speed, ink concentration, lift height, optional synthesized paper audio, clear (with undo), and fullscreen. Settings alone are persisted locally; written text is not sent to any server.

## Rendering

- `glyphs.js`: original centreline Bézier alphabet, resampled for incremental handwriting. ASCII, punctuation and accented Latin; no handwriting model or font downloads.
- `fallback-glyph.js`, `glyph-worker.js`, `glyph-kernel.js`: local canvas rasterization and Zhang–Suen centreline extraction for other scripts. A lazy Worker handles geometry, with cooperative idle slices when Worker/OffscreenCanvas is unavailable. Cheap layout metrics appear immediately, same-character work is deduplicated, and LRU caches are bounded to 256 glyphs. Chinese depends on local Kai/serif fonts. This recreates a visible stroke effect; it does not assert linguistically correct stroke order or calligraphic style for arbitrary CJK.
- `pen.js`: original WebGL hexagonal fineliner mesh, physically coherent lighting, geometric ivory seams, metal needle, printed barrel label, projected soft shadow and height-dependent focus. A bounded, pixel-aligned canvas follows the pen instead of allocating a fullscreen WebGL drawing buffer. Geometry is packed into a static VBO; identical rails share a draw, quad buffers are reused, and unchanged poses reuse the focus target. Canvas fallback if WebGL is unavailable.
- `app.js`, `ink-renderer.js`: progressive pressure ribbons, light capillary feathering, crossing deposits and deterministic fibre breaks. Immutable completed geometry is cached; a spatial index finds crossing deposits once. Dry ink and paper rules move as padded cached textures during camera motion. Only changed ghost and wet-ink regions repaint. Ghost mono typography is distinct from the final cursive. A shared tip coordinate and lift value tie ink, contact, sound, pen orientation, shadow and focus together.
- `ink-audio.js`: quiet Web Audio noise synthesis; unlocked only after a user gesture.
- `assets/`: original procedural paper microrelief and fibres, encoded locally as WebP.

Canvas resolution follows device pixel ratio (up to 3). Once the pen, camera and wet ink settle, the JavaScript animation loop sleeps completely; user input, glyph readiness, options, size and visibility changes wake it. The caret uses CSS opacity, and hidden tabs cancel animation callbacks. Reduced motion uses a stable pen and delayed text appearance. Mesh detail, all nine focus samples, ink materials and texture resolution are retained.

## Reference study

The supplied `penna-demo.mp4` was decoded in full: 526 variable-rate frames, 23.137 s, 1224 × 700; no audio track. All frames were reviewed in sequential contact sheets. Important observations were retained as principles rather than pixel matching: warm white fine-fibre paper, quiet blue rules and red margin, saffron hexagonal pen, height-linked shadow softness and focus, mono ghost text followed by compact handwriting, and lift arcs at word/line changes. The original multi-second waits were reduced for responsiveness. Sound is new synthesis rather than recovered reference audio.

## Validation

All ES modules pass `node --check`. Deterministic regression checks cover demo timing, typing, multiline paste and scrolling, deletion, undo, IME, async glyph completion and stale results, resize, and idle/hidden scheduling. In the same simulated 60 Hz event loop, settled idle over 10 seconds changed from 600 callbacks / 1,200 canvas clears / 200 pen renders to zero of each. This is work-count evidence, not a real-browser FPS or energy benchmark.

Ink verification compares 1,692 complete stroke paints and 5,922 reveal samples with the original implementation; materials, fibre positions and crossing deposits match, with a maximum complete-path coordinate difference below 0.0000001 CSS px. Pen verification covers 432 pose/DPR/scale combinations and all 3,654 original mesh vertices. Glyph-kernel verification compares 48 synthetic rasters and 9,051 path points with the original algorithm.

At a 1440 × 900 CSS viewport and DPR 2, the pen's visible RGBA8 surface is bounded to 1152 × 768 pixels over the standard writing pose range, versus the original 2880 × 1800. This saves about 83% of that one surface; it deliberately excludes browser multisampling, compositor overhead, and the remaining canvases.

Managed local preview was unavailable because the preview relay was absent. The published Site requires owner sign-in; automated sign-in was not authorized, so no real-browser FPS or post-optimization visual measurement is claimed.
