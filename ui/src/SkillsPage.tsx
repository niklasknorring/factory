import { useEffect, useState } from "react";
import { load, post, type Candidate, type Load, type SkillInstalled, type SkillLookup, type SkillView, type SkillsView } from "./api.ts";
import { Lamp } from "./Lamp.tsx";
import { Problem } from "./Problem.tsx";

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/**
 * What the target's agents can use, and a way to add more from GitHub without a terminal.
 * Added skills come first; the ones onboarding put there sit below.
 */
export function SkillsPage({ target, canInstall }: { target: string; canInstall: boolean }) {
  const [view, setView] = useState<Load<SkillsView>>({ state: "loading" });
  const base = `/api/targets/${encodeURIComponent(target)}/skills`;

  useEffect(() => {
    setView({ state: "loading" });
    let live = true;
    load<SkillsView>(base).then((v) => live && setView(v));
    return () => {
      live = false;
    };
  }, [base]);

  if (view.state === "loading") return <p className="empty">Reading the skills…</p>;
  if (view.state === "error") return <Problem title="The skills can't be read" errors={view.errors} />;
  const skills = view.data.skills;
  const added = skills.filter((s) => s.origin === "added");
  const rest = skills.filter((s) => s.origin !== "added");

  return (
    <section className="skills" aria-labelledby="skills-title">
      <h3 id="skills-title" className="issue-title">
        Skills in {target}
      </h3>
      <p className="hint skills-lede">
        A skill is a folder of instructions an agent follows. Pick one in any chat, or let the agent reach for it on its own. Installed skills are committed to {target}.
      </p>

      <Install
        target={target}
        base={base}
        canInstall={canInstall}
        onInstalled={(list) => setView({ state: "ready", data: { skills: list } })}
      />

      <h4 className="section-title">Added to this project</h4>
      {added.length === 0 ? (
        <p className="empty">Nothing added yet. Paste a GitHub link above to install a skill.</p>
      ) : (
        <ul className="skill-list">{added.map((s) => <SkillRow key={s.dir} skill={s} />)}</ul>
      )}

      <h4 className="section-title">Built in</h4>
      <ul className="skill-list">{rest.map((s) => <SkillRow key={s.dir} skill={s} />)}</ul>
    </section>
  );
}

function SkillRow({ skill }: { skill: SkillView }) {
  return (
    <li className={`skill skill-${skill.origin}`}>
      <p className="skill-name">
        <strong>{skill.dir}</strong>
        {skill.name !== skill.dir && <span className="skill-alias">{skill.name}</span>}
        {skill.origin === "loop" && <span className="skill-tag">Runs the issues</span>}
      </p>
      {skill.description && <p className="skill-desc">{skill.description}</p>}
      <p className="hint skill-path">{skill.path}</p>
    </li>
  );
}

type Step = { kind: "idle" } | { kind: "looking" } | { kind: "found"; found: SkillLookup } | { kind: "installing"; found: SkillLookup };

function Install({
  target,
  base,
  canInstall,
  onInstalled,
}: {
  target: string;
  base: string;
  canInstall: boolean;
  onInstalled: (skills: SkillView[]) => void;
}) {
  const [url, setUrl] = useState("");
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [picked, setPicked] = useState<string[]>([]);
  const [replace, setReplace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SkillInstalled | null>(null);

  useEffect(() => {
    setStep({ kind: "idle" });
    setUrl("");
    setError(null);
    setDone(null);
  }, [target]);

  const lookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || step.kind === "looking") return;
    setStep({ kind: "looking" });
    setError(null);
    setDone(null);
    const r = await post<SkillLookup>(`${base}/lookup`, { url });
    if (r.state === "ready") {
      setStep({ kind: "found", found: r.data });
      // One skill in the repo: ready to go. Several: the owner chooses.
      setPicked(r.data.candidates.length === 1 && !r.data.candidates[0]!.problem ? [r.data.candidates[0]!.dir] : []);
      setReplace(false);
    } else {
      setStep({ kind: "idle" });
      setError(r.state === "error" ? r.errors[0]! : "Lookup failed.");
    }
  };

  const install = async () => {
    if (step.kind !== "found") return;
    const { found } = step;
    setStep({ kind: "installing", found });
    setError(null);
    const r = await post<SkillInstalled>(`${base}/install`, { stage: found.stage, skills: picked, replace });
    if (r.state === "ready") {
      setDone(r.data);
      setStep({ kind: "idle" });
      setUrl("");
      onInstalled(r.data.skills);
    } else {
      setStep({ kind: "found", found });
      setError(r.state === "error" ? r.errors[0]! : "Install failed.");
    }
  };

  const found = step.kind === "found" || step.kind === "installing" ? step.found : null;
  const needsReplace = !!found && found.candidates.some((c) => picked.includes(c.dir) && c.installed);

  return (
    <div className="skill-install">
      <form onSubmit={lookup} aria-label="Install a skill">
        <label htmlFor="skill-url">Install a skill from GitHub</label>
        <span className="skill-url-row">
          <input
            id="skill-url"
            value={url}
            placeholder="https://github.com/owner/skill-repo"
            onChange={(e) => setUrl(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
          />
          <button type="submit" disabled={!url.trim() || step.kind === "looking" || step.kind === "installing"}>
            {step.kind === "looking" ? "Looking…" : "Look up"}
          </button>
        </span>
        <span className="hint">A repository, or a folder inside one. Public repositories only. Nothing is written until you install.</span>
      </form>

      {error && (
        <p className="run-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="skill-done" role="status">
          <Lamp tone="done" /> Installed {done.installed.join(", ")} in commit {done.commit}. It is in the chat's skill list now.
        </p>
      )}

      {found && (
        <div className="skill-found" role="group" aria-label={`Skills in ${found.source}`}>
          <p className="skill-found-head">
            {found.candidates.length === 1 ? "Found 1 skill" : `Found ${found.candidates.length} skills`} in {found.source}
          </p>
          <ul className="skill-list">
            {found.candidates.map((c) => (
              <CandidateRow
                key={c.dir}
                c={c}
                checked={picked.includes(c.dir)}
                onChange={(on) => setPicked((old) => (on ? [...old, c.dir] : old.filter((d) => d !== c.dir)))}
              />
            ))}
          </ul>
          <p className="hint skill-warning">
            Skills are instructions that agents follow, and some include scripts they may run. Install only what you trust. Read the SKILL.md first if unsure.
          </p>
          {needsReplace && (
            <label className="skill-replace">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace the copy already in {target}
            </label>
          )}
          <span className="answer-actions">
            <button type="button" onClick={install} disabled={!canInstall || step.kind === "installing" || picked.length === 0 || (needsReplace && !replace)}>
              {step.kind === "installing" ? "Installing…" : picked.length > 1 ? `Install ${picked.length} skills` : "Install"}
            </button>
            {!canInstall && <span className="hint">Wait until nothing is running.</span>}
          </span>
        </div>
      )}
    </div>
  );
}

function CandidateRow({ c, checked, onChange }: { c: Candidate; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <li className="skill skill-candidate">
      <label>
        <input type="checkbox" checked={checked} disabled={!!c.problem} onChange={(e) => onChange(e.target.checked)} />
        <span className="skill-name">
          <strong>{c.dir}</strong>
          {c.name !== c.dir && <span className="skill-alias">{c.name}</span>}
          {c.installed && <span className="skill-tag">Already installed</span>}
        </span>
      </label>
      {c.description && <p className="skill-desc">{c.description}</p>}
      <p className="hint">
        {c.files} {c.files === 1 ? "file" : "files"}, {mb(c.bytes)}
        {c.scripts.length > 0 && <> · includes scripts: {c.scripts.join(", ")}{c.scripts.length >= 6 ? " …" : ""}</>}
      </p>
      {c.problem && <p className="run-error">{c.problem}</p>}
    </li>
  );
}
