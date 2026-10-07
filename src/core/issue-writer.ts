import type { TargetContract } from "./contract.ts";

/**
 * Edits an issue file's status line and Comments while leaving every other byte as it was.
 * The target's own skills parse these files, so after each edit the result is re-read with the
 * contract's pattern and refused if it would not read back.
 */

function headerEnd(text: string): number {
  const i = text.search(/^## /m);
  return i === -1 ? text.length : i;
}

export function setStatus(text: string, contract: TargetContract, status: string, date: string): string {
  const header = text.slice(0, headerEnd(text));
  const re = new RegExp(contract.status.pattern.source, "md");
  const m = re.exec(header);
  if (!m || !m.indices) throw new Error("the issue has no status line to change");
  const [start, end] = m.indices[0]!;
  const fmt = status === contract.status.done ? contract.status.format.dated : contract.status.format.plain;
  const line = fmt.replaceAll("{status}", status).replaceAll("{date}", date);
  const out = text.slice(0, start) + line + text.slice(end);

  const check = contract.status.pattern.exec(out.slice(0, headerEnd(out)));
  if (check?.[1] !== status) {
    throw new Error(`the new status line "${line}" does not read back as "${status}" with status.pattern`);
  }
  return out;
}

/** Append a dated comment at the end, adding the Comments heading if the file has none. */
export function appendComment(text: string, contract: TargetContract, body: string, date: string): string {
  const hasHeading = text.split("\n").some((l) => l.trim() === contract.comments);
  const trimmed = text.replace(/\s+$/, "");
  const prefix = hasHeading ? `${trimmed}\n\n` : `${trimmed}\n\n${contract.comments}\n\n`;
  return `${prefix}${date} — ${body.trim()}\n`;
}

/** The text after the Comments heading ("" when there is none). */
export function commentsOf(text: string, contract: TargetContract): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.trim() === contract.comments);
  return i === -1 ? "" : lines.slice(i + 1).join("\n").trim();
}

/**
 * The newest comment: from the last line under Comments that starts with a date
 * ("2026-10-07 — …" or "### 2026-10-07 — …") to the end. "" when there is none.
 */
export function lastComment(text: string, contract: TargetContract): string {
  const lines = commentsOf(text, contract).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^(#+\s*)?\d{4}-\d{2}-\d{2}\b/.test(lines[i]!)) return lines.slice(i).join("\n").trim();
  }
  return lines.join("\n").trim();
}
