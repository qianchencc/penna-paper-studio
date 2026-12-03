// Shared geometry kernel for worker and cooperative main-thread execution.
// Pixel scale, thinning rules, path ordering and smoothing match the original
// fallback glyphs; the yield points only change when the work is performed.
export const GLYPH_SIZE = 76;
export const GLYPH_FONT_SIZE = 56;
export const GLYPH_ORIGIN_X = 7;
export const GLYPH_BASELINE = 59;
export const GLYPH_FONT = '56px "Kaiti SC","STKaiti","KaiTi","Noto Serif CJK SC",serif';
const neighbours = [[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]];

export function glyphAdvance(char, measuredWidth = GLYPH_FONT_SIZE) {
  return /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f]/u.test(char)
    ? 1.12 : Math.max(.36, measuredWidth / GLYPH_FONT_SIZE + .12);
}

export function emptyGlyph(advance = 1.12) {
  return { advance, strokes: [[
    {x:.1,y:-.65},{x:.7,y:-.65},{x:.7,y:0},{x:.1,y:0},{x:.1,y:-.65},
  ]] };
}

export function* extractGlyphSteps(rgba, advance) {
  const n = GLYPH_SIZE, area = n * n;
  const bits = new Uint8Array(area), remove = new Int32Array(area);
  for (let i = 0; i < area; i++) bits[i] = rgba[i * 4 + 3] > 72 ? 1 : 0;
  yield;

  for (let pass = 0; pass < 40; pass++) {
    let changes = 0;
    for (let step = 0; step < 2; step++) {
      let countToRemove = 0;
      for (let y = 1; y < n - 1; y++) {
        for (let x = 1; x < n - 1; x++) {
          const i = y * n + x;
          if (!bits[i]) continue;
          const p0=bits[i-n],p1=bits[i-n+1],p2=bits[i+1],p3=bits[i+n+1];
          const p4=bits[i+n],p5=bits[i+n-1],p6=bits[i-1],p7=bits[i-n-1];
          const count = p0+p1+p2+p3+p4+p5+p6+p7;
          if (count < 2 || count > 6) continue;
          const transitions = (!p0&&p1)+(!p1&&p2)+(!p2&&p3)+(!p3&&p4)+
            (!p4&&p5)+(!p5&&p6)+(!p6&&p7)+(!p7&&p0);
          if (transitions !== 1) continue;
          if (step === 0 ? (p0*p2*p4 || p2*p4*p6) : (p0*p2*p6 || p0*p4*p6)) continue;
          remove[countToRemove++] = i;
        }
        if ((y & 7) === 0) yield;
      }
      for (let j = 0; j < countToRemove; j++) bits[remove[j]] = 0;
      changes += countToRemove;
      yield;
    }
    if (!changes) break;
  }

  const graph = new Map();
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      if (!bits[i]) continue;
      const near = [];
      for (const [dx, dy] of neighbours) {
        const j = (y + dy) * n + x + dx;
        if (!bits[j]) continue;
        if (dx && dy && (bits[y*n+x+dx] || bits[(y+dy)*n+x])) continue;
        near.push(j);
      }
      graph.set(i, near);
    }
    if ((y & 7) === 0) yield;
  }

  const used = new Set(), paths = [];
  const key = (a,b) => a < b ? a * area + b : b * area + a;
  const starts = [...graph.keys()].sort((a,b) =>
    (graph.get(a).length===2) - (graph.get(b).length===2) || a-b);
  let traced = 0;
  for (const start of starts) {
    for (const next of graph.get(start)) {
      if (used.has(key(start,next))) continue;
      const p = [start];
      let prev = start, cur = next;
      used.add(key(prev,cur));
      while (true) {
        p.push(cur);
        const opts = graph.get(cur).filter(v => !used.has(key(cur,v)));
        if (!opts.length) break;
        const dx=cur%n-prev%n,dy=Math.floor(cur/n)-Math.floor(prev/n);
        let chosen = opts[0], best = -Infinity;
        for (const candidate of opts) {
          const qx=candidate%n-cur%n,qy=Math.floor(candidate/n)-Math.floor(cur/n);
          const score=(qx*dx+qy*dy)/Math.hypot(qx,qy);
          if (score > best) { best=score;chosen=candidate; }
        }
        prev=cur;cur=chosen;
        used.add(key(prev,cur));
        if ((++traced & 63) === 0) yield;
        if (p.length > 600) break;
      }
      if (p.length >= 3) paths.push(p.map(i => ({
        x:(i%n-GLYPH_ORIGIN_X)/GLYPH_FONT_SIZE,
        y:(Math.floor(i/n)-GLYPH_BASELINE)/GLYPH_FONT_SIZE,
      })));
    }
    if ((++traced & 63) === 0) yield;
  }
  if (!paths.length) paths.push(...emptyGlyph(advance).strokes);

  for (const path of paths) {
    for (let k = 0; k < 2; k++) {
      const copy = path.map(p => ({...p}));
      for (let i = 1; i < path.length - 1; i++) {
        path[i].x=(copy[i-1].x+2*copy[i].x+copy[i+1].x)/4;
        path[i].y=(copy[i-1].y+2*copy[i].y+copy[i+1].y)/4;
        if ((i & 127) === 0) yield;
      }
    }
    yield;
  }
  const minY = new Map(paths.map(p => [p, p.reduce((v,q) => Math.min(v,q.y), Infinity)]));
  paths.sort((a,b) => minY.get(a)-minY.get(b) || a[0].x-b[0].x);
  return { advance, strokes: paths };
}
