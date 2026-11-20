import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { homedir } from "node:os";
import { candidates, GLOBAL_SKILLS, installSkill } from "./candidates.ts";
import { detect } from "./detect.ts";
import { initTarget } from "./init.ts";
import { registerTarget } from "./register.ts";
import { checkScaffold, scaffoldProject, STACKS } from "./scaffold.ts";
import { verifyTarget } from "./verify.ts";

const factoryRoot = resolve(import.meta.dirname, "../..");
const configFile = process.env.FACTORY_CONFIG ? resolve(process.env.FACTORY_CONFIG) : resolve(factoryRoot, "factory.json");

const USAGE = `usage: tsx src/onboard/cli.ts <command> <target path> [--name <target name>]

  candidates <dir>...   which folders can be onboarded (the workspace's folders); no <target path>
  install-skill         link /onboard and /bootstrap into ~/.claude/skills so any session can run them
  stacks    list the starter stacks \`scaffold\` can write (JSON); no <target path>
  scaffold  create the folder, git repo and starter code: --stack <id> [--name <name>] [--description <text>] [--no-install]
  detect    print what the repo already has (JSON)
  init      create git repo, factory.config.json, issue-loop skill, tracker docs (never overwrites)
  register  add the target to factory.json (creates it if missing)
  verify    check the target is ready to run; exit 1 if not`;

const [command, rawPath, ...rest] = process.argv.slice(2);

function registeredPaths(): string[] {
  if (!existsSync(configFile)) return [];
  try {
    return (JSON.parse(readFileSync(configFile, "utf8")).targets ?? []).map((t: { path: string }) => t.path);
  } catch {
    return [];
  }
}

if (command === "install-skill") {
  let failed = false;
  for (const skill of GLOBAL_SKILLS) {
    const r = installSkill(homedir(), factoryRoot, skill);
    console.log(r.ok ? `${r.changed ? "linked" : "already linked"} ${r.link}` : r.error);
    failed ||= !r.ok;
  }
  process.exit(failed ? 1 : 0);
}
if (command === "stacks") {
  console.log(JSON.stringify(STACKS, null, 2));
  process.exit(0);
}
if (command === "candidates") {
  console.log(JSON.stringify(candidates([rawPath, ...rest].filter((d): d is string => !!d).map((d) => resolve(d)), factoryRoot, registeredPaths()), null, 2));
  process.exit(0);
}
if (!command || !rawPath) {
  console.error(USAGE);
  process.exit(2);
}
const path = resolve(rawPath);
const nameAt = rest.indexOf("--name");
const wanted = nameAt >= 0 ? rest[nameAt + 1] : undefined;
const flag = (f: string) => (rest.includes(f) ? rest[rest.indexOf(f) + 1] : undefined);

const registered = () => registeredPaths().includes(path);

switch (command) {
  case "detect":
    console.log(JSON.stringify(detect(path), null, 2));
    break;
  case "scaffold": {
    const stack = flag("--stack");
    if (!stack) {
      console.error("scaffold needs --stack <id>; see `stacks`");
      process.exit(2);
    }
    const made = scaffoldProject(path, { stack, name: wanted ?? basename(path), description: flag("--description") });
    if (!made.ok) {
      console.error(made.error);
      process.exit(1);
    }
    const checked = rest.includes("--no-install") ? ({ ok: true } as const) : await checkScaffold(path);
    console.log(JSON.stringify({ ...made, checked }, null, 2));
    process.exit(checked.ok ? 0 : 1);
    break;
  }
  case "init": {
    const r = initTarget(detect(path));
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.errors.length ? 1 : 0);
    break;
  }
  case "register": {
    const r = registerTarget(existsSync(configFile) ? readFileSync(configFile, "utf8") : null, path, wanted);
    if (!r.ok) {
      console.error(r.error);
      process.exit(1);
    }
    if (r.changed) writeFileSync(configFile, r.text);
    console.log(`${r.changed ? "registered" : "already registered"} "${r.name}" in ${configFile}`);
    break;
  }
  case "verify": {
    const report = await verifyTarget(path, { registered: registered() });
    for (const c of report.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
    console.log(report.ok ? `\nready: ${report.ready} of ${report.total} issues can run` : "\nnot ready");
    process.exit(report.ok ? 0 : 1);
    break;
  }
  default:
    console.error(USAGE);
    process.exit(2);
}
