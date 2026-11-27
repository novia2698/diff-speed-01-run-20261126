// solve.js -- a fast drop-in for makefun-diff 1.0.0.
//
// Given { old, new }, run() returns exactly the patch string that
// makefun-diff 1.0.0's diffPatch returns, but in far less CPU time. The
// reference walks Myers's greedy search while building a linked list of
// path components, one heap object per step; this module runs the same
// search over flat integer arrays instead: one Int32Array per edit depth,
// holding, for each diagonal, the furthest old-line count reached, and a
// backtrack that rebuilds the edit script from those rows. Line equality
// is tested on small integer ids (each distinct line string interned
// once) instead of on the strings themselves.
//
// The search rule is the reference header's, not jsdiff's: common
// prefix, then common suffix, then Myers from the first lines; on a
// diagonal the furthest reach wins, a deletion wins a tie with an
// insertion, no move may pass either text's end, no edge diagonal is
// pruned, and every run of equal lines is followed to its end. The first
// path to reach both ends is the script, and the patch is rendered from
// it exactly as the reference renders it.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** Split a text into its lines, each keeping its "\n" except a last bare line. */
function splitLines(text) {
  if (text === '') return [];
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + 1);
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  else lines.length = last;
  return lines;
}

/** Replace each line string by a small integer id, shared across both texts. */
function intern(oldLines, newLines) {
  const ids = new Map();
  const a = new Int32Array(oldLines.length);
  const b = new Int32Array(newLines.length);
  for (let i = 0; i < oldLines.length; i++) {
    const s = oldLines[i];
    let id = ids.get(s);
    if (id === undefined) { id = ids.size; ids.set(s, id); }
    a[i] = id;
  }
  for (let i = 0; i < newLines.length; i++) {
    const s = newLines[i];
    let id = ids.get(s);
    if (id === undefined) { id = ids.size; ids.set(s, id); }
    b[i] = id;
  }
  return { a, b };
}

/**
 * The edit script of the trimmed middle, as runs [{ kind, count }].
 *
 * vs[d] is an Int32Array over the diagonals k in [-d, d] step 2, at index
 * k + d, holding the furthest old-line count reached on that diagonal by
 * a path of d edits, or -1 where no such path reaches it. The rows are
 * kept so the script can be rebuilt by walking back from the end.
 */
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  const vs = [];
  const first = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  first[0] = x;
  vs.push(first);
  let D = 0;
  if (x >= n && y >= m) return x > 0 ? [{ kind: KEEP, count: x }] : [];
  for (let d = 1; d <= n + m; d++) {
    const prev = vs[d - 1];
    const cur = new Int32Array(2 * d + 1).fill(-1);
    let reached = false;
    for (let k = -d; k <= d; k += 2) {
      const idx = k + d;
      // Deletion candidate: one old line past the (d-1)-point on k-1,
      // valid only while that point still has an old line to delete.
      // Insertion candidate: one new line past the (d-1)-point on k+1,
      // valid only while that point still has a new line to insert.
      const delIdx = k + d - 2;
      const insIdx = k + d;
      let delX = -1;
      let insX = -1;
      if (delIdx >= 0) {
        const p = prev[delIdx];
        if (p >= 0 && p < n) delX = p + 1;
      }
      if (insIdx < prev.length) {
        const p = prev[insIdx];
        if (p >= 0 && p - (k + 1) < m) insX = p;
      }
      if (delX < 0 && insX < 0) continue;
      // Furthest into the old text wins; a deletion wins the tie.
      x = delX >= insX ? delX : insX;
      y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      cur[idx] = x;
      if (x >= n && y >= m) { reached = true; break; }
    }
    vs.push(cur);
    if (reached) { D = d; break; }
  }
  if (D === 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  return backtrack(a, b, vs, D);
}

/**
 * Rebuild the edit script from the V rows, walking back from (n, m).
 * At each depth the same deletion-on-tie choice is recomputed from the
 * previous row, the snake after that edit is the run of kept lines, and
 * the edit itself is one deleted or one inserted line.
 */
function backtrack(a, b, vs, D) {
  const n = a.length;
  const m = b.length;
  let x = n;
  let y = m;
  const rev = [];
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const prev = vs[d - 1];
    const delIdx = k + d - 2;
    const insIdx = k + d;
    let delX = -1;
    let insX = -1;
    if (delIdx >= 0) {
      const p = prev[delIdx];
      if (p >= 0 && p < n) delX = p + 1;
    }
    if (insIdx < prev.length) {
      const p = prev[insIdx];
      if (p >= 0 && p - (k + 1) < m) insX = p;
    }
    if (delX >= insX) {
      const xEdit = delX;
      const yEdit = delX - k;
      const kept = x - xEdit;
      if (kept > 0) rev.push({ kind: KEEP, count: kept });
      rev.push({ kind: DELETE, count: 1 });
      x = xEdit - 1;
      y = yEdit;
    } else {
      const xEdit = insX;
      const yEdit = insX - k;
      const kept = x - xEdit;
      if (kept > 0) rev.push({ kind: KEEP, count: kept });
      rev.push({ kind: INSERT, count: 1 });
      x = xEdit;
      y = yEdit - 1;
    }
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const n = oldLines.length;
  const m = newLines.length;
  const { a, b } = intern(oldLines, newLines);
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const mid = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix));
  const runs = [];
  for (const r of mid) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (prefix > 0) {
    const first = runs[0];
    if (first !== undefined && first.kind === KEEP) first.count += prefix;
    else runs.unshift({ kind: KEEP, count: prefix });
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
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
      for (; at < c.o; at++) out.push(written(KEEP, oldLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, oldLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, newLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, oldLines[at]));
  }
  return out.join('');
}
