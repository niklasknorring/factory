// Claude Code PermissionRequest hook: answers the one prompt no allow rule can clear.
//
// Claude Code treats `.claude/` as protected (a "safetyCheck"), so `Edit` in allowedTools still
// gets "you haven't granted it yet" on `.claude/skills/*/SKILL.md` in a headless run. A hook is the
// only thing that can answer that prompt. This one allows file edits only under the project's own
// `.claude/skills`, `.claude/commands` and `.claude/agents`, never `settings*.json` or hooks, so an
// agent can't widen its own permissions. Plain JS: it runs as `node <file> <tool>...` with no tsx.
// The tools after the file name are the ones the contract allowed; any other tool is left alone.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const FOLDERS = ["skills", "commands", "agents"];

/** True when `file` sits inside one of the project's editable `.claude` folders (symlinks resolved). */
export function editableClaudePath(cwd, file) {
  if (typeof cwd !== "string" || typeof file !== "string" || !file) return false;
  const real = (p) => {
    // The file may not exist yet; resolve its nearest existing parent instead.
    let head = resolve(cwd, p);
    const tail = [];
    while (!existsSync(head) && dirname(head) !== head) {
      tail.unshift(head.slice(dirname(head).length + 1));
      head = dirname(head);
    }
    return join(realpathSync(head), ...tail);
  };
  try {
    const target = real(file);
    return FOLDERS.some((f) => target.startsWith(join(real(join(cwd, ".claude", f))) + sep));
  } catch {
    return false;
  }
}

/** The hook's JSON answer for one request, or null to stay out of it. */
export function decide(input, allowedTools) {
  if (!allowedTools.includes(input?.tool_name)) return null;
  const file = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
  if (!editableClaudePath(input?.cwd, file)) return null;
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  let input = null;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {}
  const answer = decide(input, process.argv.slice(2));
  if (answer) process.stdout.write(JSON.stringify(answer));
}
