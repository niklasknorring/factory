// No imports: the UI bundles this file, so it must not pull in anything that needs Node.

/** What one part of a denied call would need in allowedTools. */
export type PartSuggestion =
  | { part: string; pattern: string; warning?: string }
  /** No pattern is safe to suggest for this part. */
  | { part: string; pattern: null; reason: string };

// Claude Code lets read-only commands through on its own; they never need a pattern.
const READ_ONLY = new Set([
  "echo", "printf", "grep", "rg", "cat", "head", "tail", "wc", "ls", "pwd", "true", "false", "test", "[",
  "which", "sort", "uniq", "cut", "tr", "diff", "stat", "file", "date", "basename", "dirname", "realpath",
]);
const READ_ONLY_GIT = new Set(["status", "diff", "log", "show", "ls-files", "rev-parse", "blame", "grep", "shortlog"]);

// Commands that can delete, rewrite or run anything; worth a second look before allowing broadly.
const RISKY: [RegExp, string][] = [
  [/^(rm|rmdir|mv|chmod|chown|dd)$/, "This command can delete or overwrite files."],
  [/^sed$/, "With -i, sed rewrites files in place; the Edit tool does the same visibly."],
  [/^(xargs|sh|bash|zsh|eval|env|sudo|exec|find)$/, "This command can run any other command."],
  [/^git (push|reset|clean|checkout|switch|rebase|branch)$/, "This changes history, branches or the remote."],
  [/^(npm|npx) (i|install|exec)$/, "This installs or runs packages from the network."],
];

type Part = { text: string; writes: boolean; nested: boolean };

/**
 * Split a shell line into the commands Claude Code checks one by one (on `&&`, `||`, `;`, `|`,
 * newlines), outside quotes. Notes parts that write files (`>`, heredocs) or nest commands.
 * Returns null for unbalanced quotes.
 */
export function splitCommand(line: string): Part[] | null {
  const parts: Part[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let writes = false;
  let nested = false;
  const flush = () => {
    if (cur.trim()) parts.push({ text: cur.trim(), writes, nested });
    cur = "";
    writes = false;
    nested = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    const two = line.slice(i, i + 2);
    if (quote) {
      if (c === quote) quote = null;
      else if (quote === '"' && (two === "$(" || c === "`")) nested = true;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (two === "<<") {
      // A heredoc: the rest of the input is its body, not commands.
      writes = true;
      cur += line.slice(i, line.indexOf("\n", i) === -1 ? undefined : line.indexOf("\n", i));
      flush();
      return parts;
    } else if (two === "&&" || two === "||") {
      flush();
      i++;
    } else if (c === ";" || c === "|" || c === "\n") {
      flush();
    } else {
      if (c === ">" && line[i + 1] !== "&" && !/[0-9]$/.test(cur)) writes = true;
      if (two === "$(" || c === "`") nested = true;
      cur += c;
    }
  }
  if (quote) return null;
  flush();
  return parts;
}

/**
 * The patterns that would let a denied call through next time: one per part that needs it, in the
 * syntax of the agent that ran it ("claude" or "copilot"). For Claude, read-only parts are left
 * out (Claude Code allows them anyway).
 */
export function suggestPatterns(tool: string, command: string, agent = "claude"): PartSuggestion[] {
  if (agent === "copilot") return suggestCopilot(tool, command);
  if (tool !== "Bash") return [{ part: tool, pattern: tool }];
  const parts = splitCommand(command.trim());
  if (!parts) return [{ part: command, pattern: null, reason: "its quotes don't balance, so its parts can't be told apart" }];
  const out: PartSuggestion[] = [];
  for (const p of parts) {
    const words = p.text.split(/\s+/);
    // Leading VAR=value assignments don't name the command.
    while (words.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    const [first, second] = words;
    if (p.writes) {
      out.push({ part: p.text, pattern: null, reason: "it writes a file through the shell; the agent's Write and Edit tools do that without a permission" });
      continue;
    }
    if (p.nested) {
      out.push({ part: p.text, pattern: null, reason: "it runs a nested command; allow that command itself" });
      continue;
    }
    if (READ_ONLY.has(first!) || (first === "git" && READ_ONLY_GIT.has(second ?? ""))) continue;
    // A sub-command ("git commit", "npx eslint") narrows the pattern; a flag or a path does not.
    const prefix = second && /^[a-z][a-z0-9:-]*$/i.test(second) ? `${first} ${second}` : first!;
    const risk = RISKY.find(([re]) => re.test(prefix) || re.test(first!));
    out.push({ part: p.text, pattern: `Bash(${prefix} *)`, ...(risk ? { warning: risk[1] } : {}) });
  }
  return out;
}

/**
 * Copilot CLI: `shell(cmd sub)` per command of a chain, `write` for its file tools, `url(host)` for
 * web fetches. Which shell commands Copilot lets through on its own wasn't recorded, so every
 * command part gets a pattern.
 */
function suggestCopilot(tool: string, input: string): PartSuggestion[] {
  if (tool === "create" || tool === "edit") return [{ part: input, pattern: "write" }];
  if (tool === "web_fetch") {
    const host = /^https?:\/\/([^/?#]+)/.exec(input.trim())?.[1];
    return [host ? { part: input, pattern: `url(${host})` } : { part: input, pattern: null, reason: "its address has no host to allow" }];
  }
  if (tool !== "bash") {
    return [{ part: tool, pattern: null, reason: "allow its MCP server or tool by hand, as server(tool)" }];
  }
  const parts = splitCommand(input.trim());
  if (!parts) return [{ part: input, pattern: null, reason: "its quotes don't balance, so its parts can't be told apart" }];
  const out: PartSuggestion[] = [];
  for (const p of parts) {
    const words = p.text.split(/\s+/);
    while (words.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    const [first, second] = words;
    if (p.writes) {
      out.push({ part: p.text, pattern: null, reason: "Copilot refuses shell redirections unless every tool is allowed; its create and edit tools write files instead" });
      continue;
    }
    if (p.nested) {
      out.push({ part: p.text, pattern: null, reason: "it runs a nested command; allow that command itself" });
      continue;
    }
    // `cd` only moves within the call; Copilot checks the command after it.
    if (first === "cd") continue;
    const prefix = second && /^[a-z][a-z0-9:-]*$/i.test(second) ? `${first} ${second}` : first!;
    const risk = RISKY.find(([re]) => re.test(prefix) || re.test(first!));
    out.push({ part: p.text, pattern: `shell(${prefix})`, ...(risk ? { warning: risk[1] } : {}) });
  }
  return out;
}
