// Fast drop-in for makefun-diff 1.0.0: run(input) returns exactly makefun-diff's own
// patch of { old, new }, as one string. Written from the rule in the house baseline's
// index.js header (common prefix, then common suffix, then Myers's greedy search with
// the deletion-wins tie-break, no edge pruning, snakes followed to the end), not from
// its code: the search below keeps the same furthest-x per diagonal, but as plain
// integers in one flat trace instead of a linked list of path objects, and rebuilds
// the script by walking that trace back. The patch writer follows the same rule
// (context 3, hunks merged at most 6 kept lines apart, "%" after a line with no
// trailing newline). Dependency-free, Node standard library only.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(`${parts[i]}\n`);
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/**
 * The runs of the edit script of a into b, [{ kind, count }] in order, by the
 * header's rule. a and b are Int32Array views of interned line ids, so equality is
 * one integer compare. The search stores, for every depth d, the furthest x on
 * each diagonal k in one flat Int32Array (row d starts at d*d, diagonal k at
 * d*d + k + d; -2 means the diagonal holds no path), then walks it back.
 *
 * The trace is one module-level scratch buffer, reused across calls and grown
 * only when a search needs a deeper one: it holds no answers and nothing from
 * one case is read by the next, since every slot a search reads is one it wrote
 * (each row's diagonals are all written in their depth's pass, and the reads are
 * range-guarded to those rows), so the buffer is never filled or cleared.
 */
let trace = new Int32Array((8192 + 1) * (8192 + 1));
let traceCapD = 8192;

function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];

  // Grow the scratch buffer when a search needs a deeper trace; the copy keeps
  // every stored value in place, since row offsets depend only on d.
  const ensure = (d) => {
    if (d <= traceCapD) return;
    let next = traceCapD;
    while (next < d) next *= 2;
    const grown = new Int32Array((next + 1) * (next + 1));
    grown.set(trace);
    trace = grown;
    traceCapD = next;
  };

  // Depth 0: the snake from (-1, -1).
  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) { x++; y++; }
  trace[0] = x;
  if (x + 1 >= n && y + 1 >= m) return [];

  let D = -1;
  let K = 0;
  const maxEdit = n + m;
  outer: for (let d = 1; d <= maxEdit; d++) {
    ensure(d);
    const T = trace;
    const prev = (d - 1) * (d - 1);
    const base = d * d;
    let rmIdx = prev - 2;
    let adIdx = prev;
    let idx = base;
    for (let k = -d; k <= d; k += 2, rmIdx += 2, adIdx += 2, idx += 2) {
      // The (d-1)-paths: the deletion's from diagonal k-1 (read only when k > -d),
      // the insertion's from diagonal k+1 (read only when k < d).
      const rm = k > -d ? T[rmIdx] : -2;
      const ad = k < d ? T[adIdx] : -2;
      // A move past the end of either text is no candidate.
      const canRm = rm !== -2 && rm + 1 < n;
      const canAd = ad !== -2 && ad - k < m;
      if (!canRm && !canAd) { T[idx] = -2; continue; }
      // The candidate further into the old text, the deletion when both reach one point.
      const byDel = canRm ? rm + 1 : -2;
      const byIns = canAd ? ad : -2;
      let xx = byDel >= byIns ? byDel : byIns;
      let yy = xx - k;
      // Follow every run of lines equal in both as far as it goes.
      while (xx + 1 < n && yy + 1 < m && a[xx + 1] === b[yy + 1]) { xx++; yy++; }
      T[idx] = xx;
      if (xx + 1 >= n && yy + 1 >= m) { D = d; K = k; x = xx; break outer; }
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the trace back: at each depth the same choice the forward search made,
  // recomputed from the stored furthest points, gives the script's last edit and
  // the snake before it.
  const rev = [];
  let k = K;
  for (let d = D; d >= 1; d--) {
    const prev = (d - 1) * (d - 1);
    const rm = k > -d ? trace[prev + k + d - 2] : -2;
    const ad = k < d ? trace[prev + k + d] : -2;
    const canRm = rm !== -2 && rm + 1 < n;
    const canAd = ad !== -2 && ad - k < m;
    const byDel = canRm ? rm + 1 : -2;
    const byIns = canAd ? ad : -2;
    let ex;
    let isDel;
    if (byDel >= byIns) { ex = rm + 1; isDel = true; } else { ex = ad; isDel = false; }
    const snake = x - ex;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    x = isDel ? rm : ad;
    k = isDel ? k - 1 : k + 1;
  }
  // Depth 0's snake, from (-1, -1) to the stored point.
  if (x + 1 > 0) rev.push({ kind: KEEP, count: x + 1 });

  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // Intern the lines once, so every equality test in the search is one integer
  // compare; the map keys are the lines themselves, so equality is exact.
  const ids = new Map();
  const A = new Int32Array(n);
  const B = new Int32Array(m);
  for (let i = 0; i < n; i++) {
    let id = ids.get(a[i]);
    if (id === undefined) { id = ids.size; ids.set(a[i], id); }
    A[i] = id;
  }
  for (let i = 0; i < m; i++) {
    let id = ids.get(b[i]);
    if (id === undefined) { id = ids.size; ids.set(b[i], id); }
    B[i] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(A.subarray(prefix, n - suffix), B.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}
