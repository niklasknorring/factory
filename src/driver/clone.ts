import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type RepoUrl = { ok: true; url: string; transport: "ssh" | "https"; name: string } | { ok: false; error: string };
export type SshKey = { name: string; path: string };

/**
 * A clone URL the factory is willing to hand to git: ssh (`git@host:owner/repo.git`, `ssh://…`) or
 * https. Anything else is refused: `ext::` and `file://` make git run commands or read local paths,
 * a leading dash would be read as an option, and a token in an https URL would end up in the
 * repository's remote config and in the job view.
 */
export function parseRepoUrl(input: unknown): RepoUrl {
  const url = typeof input === "string" ? input.trim() : "";
  if (!url) return { ok: false, error: "Give the Git URL to clone." };
  if (/[\s\0]/.test(url) || url.startsWith("-")) return { ok: false, error: "That does not look like a Git URL." };

  let transport: "ssh" | "https";
  let path: string;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(url);
  if (/^https:\/\//i.test(url)) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, error: "That does not look like a Git URL." };
    }
    if (parsed.username || parsed.password) return { ok: false, error: "Remove the user name or token from the URL. Use an SSH URL, or let a Git credential helper hold the login." };
    transport = "https";
    path = parsed.pathname;
  } else if (/^ssh:\/\//i.test(url)) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, error: "That does not look like a Git URL." };
    }
    if (parsed.password) return { ok: false, error: "Remove the password from the URL; SSH logins use keys." };
    transport = "ssh";
    path = parsed.pathname;
  } else if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^[\w.-]+::/.test(url)) {
    transport = "ssh";
    path = scp[2]!;
  } else {
    return { ok: false, error: "Use an SSH URL (git@host:owner/repo.git) or an https URL." };
  }

  const name = path.replace(/\/+$/, "").split("/").at(-1)?.replace(/\.git$/i, "") ?? "";
  if (!name) return { ok: false, error: "The URL does not name a repository." };
  return { ok: true, url, transport, name };
}

const PRIVATE_KEY = /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

function startsWithPrivateKeyHeader(file: string): boolean {
  let fd: number | null = null;
  try {
    // Only the first line is read: enough to tell a key from a config or a known_hosts file.
    fd = openSync(file, "r");
    const buf = Buffer.alloc(48);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return PRIVATE_KEY.test(buf.subarray(0, n).toString("utf8"));
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The private keys in the SSH folder, by file name. Their contents are never read past the header. */
export function listSshKeys(sshDir: string = join(homedir(), ".ssh")): SshKey[] {
  let names: string[];
  try {
    names = readdirSync(sshDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith(".") && !n.endsWith(".pub"))
    .map((name) => ({ name, path: join(sshDir, name) }))
    .filter((k) => {
      try {
        return statSync(k.path).isFile() && startsWithPrivateKeyHeader(k.path);
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The environment for a clone. Git never prompts (there is no terminal), so a missing login fails
 * with a reason. SSH runs in batch mode for the same reason, trusts a host on first sight but never
 * a changed key, and offers only the chosen key when one is picked. Without a pick, ssh does what
 * it does in a terminal: the agent, then ~/.ssh/config and the default keys.
 */
export function cloneEnv(key?: SshKey | null, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const ssh = ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new"];
  if (key) ssh.push("-i", shellQuote(key.path), "-o", "IdentitiesOnly=yes");
  return { ...base, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "ssh:https", GIT_SSH_COMMAND: ssh.join(" ") };
}

/** Turn git's complaint into what the person can do about it. */
export function explainCloneError(stderr: string, transport: "ssh" | "https"): string {
  const text = stderr.trim().split("\n").filter((l) => !/^Cloning into/.test(l)).join("\n") || "git clone failed.";
  if (/Permission denied \(publickey|Could not read from remote repository/i.test(text) && transport === "ssh") {
    return `${text}\nThe SSH login was refused. Pick the key that has access, or check that this machine's key is added to the Git host. A key with a passphrase must be loaded in ssh-agent first (ssh-add), since the factory cannot type one.`;
  }
  if (/Host key verification failed/i.test(text)) return `${text}\nThe host's key differs from the one in ~/.ssh/known_hosts. Check it before removing the old entry.`;
  if (/could not read Username|Authentication failed|terminal prompts disabled/i.test(text) && transport === "https") {
    return `${text}\nThe repository needs a login over https. Use its SSH URL, or set up a Git credential helper for this host.`;
  }
  return text;
}

export type CloneResult = { ok: true } | { ok: false; error: string };

/**
 * `git clone` into `dest`, which must be missing or empty. A failed clone removes what it made, so a
 * retry starts clean. The remote keeps the plain URL; nothing is checked out beyond the default branch.
 */
export function cloneRepo(url: string, dest: string, o: { key?: SshKey | null; timeoutMs?: number } = {}): Promise<CloneResult> {
  const parsed = parseRepoUrl(url);
  if (!parsed.ok) return Promise.resolve(parsed);
  const existed = existsSync(dest);
  return new Promise((resolve) => {
    execFile(
      "git",
      ["clone", "--no-recurse-submodules", "--", parsed.url, dest],
      { env: cloneEnv(o.key), maxBuffer: 10 * 1024 * 1024, timeout: o.timeoutMs ?? 10 * 60_000 },
      (err, _out, stderr) => {
        if (!err) return resolve({ ok: true });
        try {
          if (!existed) rmSync(dest, { recursive: true, force: true });
          else for (const entry of readdirSync(dest)) rmSync(join(dest, entry), { recursive: true, force: true });
        } catch {
          // leave what is there; the error below says what failed
        }
        const timedOut = (err as NodeJS.ErrnoException & { killed?: boolean }).killed;
        resolve({ ok: false, error: timedOut ? "The clone took too long and was stopped." : explainCloneError(stderr || err.message, parsed.transport) });
      },
    );
  });
}
