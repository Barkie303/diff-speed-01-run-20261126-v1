// A fast line diff whose patch is byte-identical to makefun-diff 1.0.0's.
//
// The reference spends its time building a linked list of path objects, one
// per diagonal per edit depth. This module runs the same greedy Myers search
// the reference's header states (common prefix, then common suffix, then the
// greedy search with the deletion tie-break, following every run of equal
// lines), but keeps the search's furthest point per diagonal in flat
// Int32Arrays — one per depth, kept for the walk back — and compares lines by
// integer ids interned once per distinct line text, so the hot loops touch
// numbers, not strings. The patch writer follows the same hunk rule (3 kept
// lines of context, runs at most 6 kept lines apart share a hunk).

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Distinct line texts, in first-seen order, shared by every case of a run. */
const lineIds = new Map();
let nextId = 0;

/**
 * A text's lines, each with its "\n" (the last one without, when the text
 * does not end in one). The empty text has no lines; "\n" has one, an empty
 * line. Appended to `out`, which is returned.
 */
function splitLines(text, out) {
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) out.push(text.slice(start));
      return out;
    }
    out.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
}

/** The id of a line text, interned once; equal lines share one id. */
function idOf(line) {
  let id = lineIds.get(line);
  if (id === undefined) {
    id = nextId++;
    lineIds.set(line, id);
  }
  return id;
}

/**
 * The furthest old-line count each diagonal reaches, per edit depth: the
 * greedy search's V arrays, kept whole for the walk back. `trace[d]` covers
 * diagonals -d..d, so diagonal k sits at index k + d. A value of -1 means
 * that diagonal holds no path at that depth. Returns the depth D at which
 * the search first reaches both ends, and that depth's diagonal. The first
 * path to reach both ends is the script, so the search stops the moment it
 * finds one and never looks at a deeper depth.
 *
 * A, B are the interned middle slices (old lines a0..a0+N, new lines
 * b0..b0+M); the search never moves past either slice's end, and on a tie
 * between a deletion and an insertion reaching the same point it takes the
 * deletion.
 */
function search(A, a0, N, B, b0, M) {
  const trace = [];
  let v = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < N && y < M && A[a0 + x] === B[b0 + y]) {
    x++;
    y++;
  }
  v[0] = x;
  trace.push(v);
  if (x === N && y === M) return { depth: 0, diagonal: 0, trace };
  for (let d = 1; d <= N + M; d++) {
    const prev = trace[d - 1];
    const cur = new Int32Array(2 * d + 1);
    const pd = d - 1;
    // Diagonal k = -d: only an insertion from the previous depth's first
    // diagonal can reach it, so it needs no bounds check on the other side.
    let a = prev[0];
    if (a >= 0 && a + d <= M) {
      let nx = a;
      let ny = nx + d;
      while (nx < N && ny < M && A[a0 + nx] === B[b0 + ny]) {
        nx++;
        ny++;
      }
      cur[0] = nx;
      if (nx === N && ny === M) {
        trace.push(cur);
        return { depth: d, diagonal: -d, trace };
      }
    } else {
      cur[0] = -1;
    }
    // Interior diagonals: both neighbours sit inside the previous depth's
    // array, so no bounds checks are needed here either.
    for (let k = -d + 2; k <= d - 2; k += 2) {
      const r = prev[k - 1 + pd];
      const a2 = prev[k + 1 + pd];
      const canRemove = r >= 0 && r < N;
      const canAdd = a2 >= 0 && a2 - k <= M;
      if (!canRemove && !canAdd) {
        cur[k + d] = -1;
        continue;
      }
      let nx = canRemove && (!canAdd || r + 1 >= a2) ? r + 1 : a2;
      let ny = nx - k;
      while (nx < N && ny < M && A[a0 + nx] === B[b0 + ny]) {
        nx++;
        ny++;
      }
      cur[k + d] = nx;
      if (nx === N && ny === M) {
        trace.push(cur);
        return { depth: d, diagonal: k, trace };
      }
    }
    // Diagonal k = d: only a deletion from the previous depth's last
    // diagonal can reach it.
    const r = prev[2 * d - 2];
    if (r >= 0 && r < N) {
      let nx = r + 1;
      let ny = nx - d;
      while (nx < N && ny < M && A[a0 + nx] === B[b0 + ny]) {
        nx++;
        ny++;
      }
      cur[2 * d] = nx;
      if (nx === N && ny === M) {
        trace.push(cur);
        return { depth: d, diagonal: d, trace };
      }
    } else {
      cur[2 * d] = -1;
    }
    trace.push(cur);
  }
  throw new Error('diff: the search ended without reaching both ends');
}

/**
 * The edit script's ops, one per middle line, in reverse order (from the
 * ends back to the start), walked back from the search's end point using
 * the same tie-break the search used. 0 is kept, 1 deleted, 2 inserted.
 */
function walkBack(N, M, depth, diagonal, trace) {
  const ops = [];
  let x = N;
  let y = M;
  let k = diagonal;
  for (let d = depth; d >= 1; d--) {
    const prev = trace[d - 1];
    const pd = d - 1;
    const ri = k - 1 + pd;
    const ai = k + 1 + pd;
    const r = ri >= 0 && ri < prev.length ? prev[ri] : -1;
    const a = ai >= 0 && ai < prev.length ? prev[ai] : -1;
    const canRemove = r >= 0 && r < N;
    const canAdd = a >= 0 && a - k <= M;
    let xMove;
    let prevK;
    let op;
    if (canRemove && (!canAdd || r + 1 >= a)) {
      // A deletion: the old line r goes, from diagonal k - 1.
      xMove = r + 1;
      prevK = k - 1;
      op = DELETE;
    } else {
      // An insertion: the new line a - (k + 1) comes in, from diagonal k + 1.
      xMove = a;
      prevK = k + 1;
      op = INSERT;
    }
    // The run of equal lines the move's path then follows, kept.
    for (let i = x - xMove; i > 0; i--) ops.push(KEEP);
    ops.push(op);
    x = op === DELETE ? r : a;
    y = x - prevK;
    k = prevK;
  }
  // The opening run of equal lines, from the start to the first move.
  for (let i = x; i > 0; i--) ops.push(KEEP);
  return ops;
}

/** The ops, reversed back into order, merged into runs of one kind. */
function runsOf(ops) {
  const runs = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const kind = ops[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === kind) last.count++;
    else runs.push({ kind, count: 1 });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const aLines = splitLines(input.old, []);
  const bLines = splitLines(input.new, []);
  const n = aLines.length;
  const m = bLines.length;
  const aIds = new Int32Array(n);
  const bIds = new Int32Array(m);
  for (let i = 0; i < n; i++) aIds[i] = idOf(aLines[i]);
  for (let i = 0; i < m; i++) bIds[i] = idOf(bLines[i]);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const found = search(aIds, prefix, midN, bIds, prefix, midM);
  const midRuns = runsOf(walkBack(midN, midM, found.depth, found.diagonal, found.trace));

  // The runs over the whole texts, the prefix and suffix keeps merged in.
  const runs = [];
  const addRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  addRun(KEEP, prefix);
  for (const r of midRuns) addRun(r.kind, r.count);
  addRun(KEEP, suffix);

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
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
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
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
