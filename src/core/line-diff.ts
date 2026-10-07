/**
 * A line diff for showing a proposed issue edit. No imports: the UI may bundle it.
 * Issues are a few hundred lines at most, so a plain LCS table is fine.
 */
export type DiffLine = { op: "same" | "add" | "del"; text: string };

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  // lcs[i][j] = length of the longest common subsequence of a[i..] and b[j..]
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: "same", text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ op: "del", text: a[i++]! });
    } else {
      out.push({ op: "add", text: b[j++]! });
    }
  }
  while (i < n) out.push({ op: "del", text: a[i++]! });
  while (j < m) out.push({ op: "add", text: b[j++]! });
  return out;
}

/** Hunks for display: changed lines with `context` unchanged lines around them; long unchanged runs fold. */
export type DiffHunk = { lines: DiffLine[] } | { folded: number };

export function foldDiff(diff: DiffLine[], context = 2): DiffHunk[] {
  const keep = diff.map(() => false);
  diff.forEach((l, k) => {
    if (l.op === "same") return;
    for (let x = Math.max(0, k - context); x <= Math.min(diff.length - 1, k + context); x++) keep[x] = true;
  });
  const out: DiffHunk[] = [];
  let k = 0;
  while (k < diff.length) {
    if (keep[k]) {
      const lines: DiffLine[] = [];
      while (k < diff.length && keep[k]) lines.push(diff[k++]!);
      out.push({ lines });
    } else {
      let folded = 0;
      while (k < diff.length && !keep[k]) (folded++, k++);
      out.push({ folded });
    }
  }
  return out;
}
