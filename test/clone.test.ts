import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneEnv, cloneRepo, explainCloneError, listSshKeys, parseRepoUrl } from "../src/driver/clone.ts";
import { planClone } from "../src/driver/bootstrap.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-clone-")));

test("url: ssh and https forms are accepted and named after the repository", () => {
  for (const [url, name, transport] of [
    ["git@github.com:owner/repo.git", "repo", "ssh"],
    ["ssh://git@host.example:2222/owner/my.repo.git", "my.repo", "ssh"],
    ["host.example:owner/repo", "repo", "ssh"],
    ["https://github.com/owner/repo/", "repo", "https"],
  ] as const) {
    const r = parseRepoUrl(url);
    assert.ok(r.ok, url);
    assert.equal(r.name, name);
    assert.equal(r.transport, transport);
  }
});

test("url: transports that run commands or read local files, options and tokens are refused", () => {
  for (const url of ["", "  ", "ext::sh -c touch% /tmp/x", "ext::foo", "file:///etc", "/local/path", "--upload-pack=x", "-oProxyCommand=x", "http://github.com/o/r", "git://github.com/o/r", "https://user:tok@github.com/o/r.git", "ssh://git:pw@host/o/r", "https://github.com/", "git@host:o/r name"]) {
    assert.equal(parseRepoUrl(url).ok, false, url);
  }
  assert.equal(parseRepoUrl(42).ok, false);
});

test("keys: only private keys in the ssh folder are listed, by name, sorted", () => {
  const dir = tmp();
  writeFileSync(join(dir, "id_ed25519"), "-----BEGIN OPENSSH PRIVATE KEY-----\nxxx\n");
  writeFileSync(join(dir, "id_ed25519.pub"), "ssh-ed25519 AAAA me\n");
  writeFileSync(join(dir, "work_rsa"), "-----BEGIN RSA PRIVATE KEY-----\nxxx\n");
  writeFileSync(join(dir, "config"), "Host *\n");
  writeFileSync(join(dir, "known_hosts"), "github.com ssh-ed25519 AAAA\n");
  mkdirSync(join(dir, "sockets"));
  assert.deepEqual(listSshKeys(dir).map((k) => k.name), ["id_ed25519", "work_rsa"]);
  assert.equal(listSshKeys(join(dir, "missing")).length, 0);
});

test("env: git and ssh never prompt; a picked key is the only one offered", () => {
  const plain = cloneEnv(null, { PATH: "/bin", GIT_SSH_COMMAND: "evil" });
  assert.equal(plain.GIT_TERMINAL_PROMPT, "0");
  assert.equal(plain.GIT_ALLOW_PROTOCOL, "ssh:https");
  assert.match(plain.GIT_SSH_COMMAND!, /BatchMode=yes/);
  assert.doesNotMatch(plain.GIT_SSH_COMMAND!, /-i |evil/);
  const picked = cloneEnv({ name: "k", path: "/home/o'neil/.ssh/k" }, {});
  assert.match(picked.GIT_SSH_COMMAND!, /-i '\/home\/o'\\''neil\/\.ssh\/k' -o IdentitiesOnly=yes/);
});

test("errors: a refused key and a missing https login each say what to do", () => {
  assert.match(explainCloneError("git@github.com: Permission denied (publickey).", "ssh"), /ssh-add/);
  assert.match(explainCloneError("fatal: could not read Username for 'https://github.com'", "https"), /SSH URL/);
  assert.match(explainCloneError("", "ssh"), /git clone failed/);
});

test("clone: refuses a bad URL without running git, and a failed clone leaves no folder behind", async () => {
  const dest = join(tmp(), "x");
  assert.equal((await cloneRepo("ext::sh -c id", dest)).ok, false);
  assert.ok(!existsSync(dest));
  const r = await cloneRepo("https://127.0.0.1:1/o/r.git", dest, { timeoutMs: 20_000 });
  assert.equal(r.ok, false);
  assert.ok(!existsSync(dest));
});

const keys = [{ name: "work", path: "/h/.ssh/work" }];
const plan = (req: object, parent = tmp()) => planClone({ url: "git@github.com:o/demo.git", parent, ...req }, { defaultParent: parent, existingNames: [], keys });

test("plan: a clone resolves to parent/name with the picked key", () => {
  const parent = tmp();
  const p = plan({ sshKey: "work" }, parent);
  assert.ok(p.ok);
  assert.equal(p.path, join(parent, "demo"));
  assert.equal(p.key?.path, "/h/.ssh/work");
  const named = plan({ name: "other" }, parent);
  assert.ok(named.ok);
  assert.equal(named.name, "other");
});

test("plan: keys are picked by listed name only, never by path, and only for ssh", () => {
  const unknown = plan({ sshKey: "../../etc/passwd" });
  assert.ok(!unknown.ok && /no SSH key named/.test(unknown.errors.join()));
  const https = plan({ url: "https://github.com/o/demo.git", sshKey: "work" });
  assert.ok(!https.ok && /only applies to an SSH URL/.test(https.errors.join()));
});

test("plan: taken names, repos around the location and non-empty destinations are refused", () => {
  const parent = tmp();
  const taken = planClone({ url: "git@h:o/demo.git" }, { defaultParent: parent, existingNames: ["Demo"], keys });
  assert.ok(!taken.ok && /already has a target/.test(taken.errors.join()));
  mkdirSync(join(parent, "demo"));
  writeFileSync(join(parent, "demo", "a"), "x");
  const full = plan({}, parent);
  assert.ok(!full.ok && /already has files/.test(full.errors.join()));
  const repo = tmp();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const inside = plan({}, repo);
  assert.ok(!inside.ok && /inside the git repo/.test(inside.errors.join()));
  assert.ok(!plan({ url: "nope" }).ok);
});
