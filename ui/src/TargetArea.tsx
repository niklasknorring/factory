import { useEffect, useRef, useState } from "react";
import {
  agentLabel,
  agentNames,
  agentProfileOptions,
  load,
  post,
  type AgentOptions,
  type BacklogPlan,
  type Load,
  appTone,
  type TargetView,
} from "./api.ts";
import { Board } from "./Board.tsx";
import { IssuePage } from "./IssuePage.tsx";
import { Problem } from "./Problem.tsx";
import { Queue } from "./Queue.tsx";
import { Inbox } from "./Inbox.tsx";
import { RunHistory } from "./RunHistory.tsx";
import { RunPage } from "./RunPage.tsx";
import { NewIssuePage } from "./NewIssuePage.tsx";
import { PushPage } from "./PushPage.tsx";
import { BranchBar } from "./BranchBar.tsx";
import { Chat } from "./Chat.tsx";
import { SkillsPage } from "./SkillsPage.tsx";
import { AppPage } from "./AppPage.tsx";
import { Lamp } from "./Lamp.tsx";
import type { PushView } from "./api.ts";
import { linkTo, type Place } from "./nav.ts";

/** The selected target's area: tabs, then the board, your queue, or one issue. */
export function TargetArea({
  target,
  place,
  go,
  version,
  runSignal,
  chatSignal,
  appSignal,
  appLogSignal,
}: {
  target: TargetView | null;
  place: Place;
  go: (p: Place, mode?: "push" | "replace") => void;
  /** Changes when the backlog changed on disk. */
  version: number;
  /** Changes when any run changed. */
  runSignal: number;
  /** Changes when the open issue's chat changed. */
  chatSignal: number;
  /** Changes when this target's app changed state. */
  appSignal: number;
  /** Changes when this target's app printed more. */
  appLogSignal: number;
}) {
  const [plan, setPlan] = useState<Load<BacklogPlan>>({ state: "loading" });
  const [agent, setAgent] = useState(target?.agent ?? "claude");
  const [agentProfiles, setAgentProfiles] = useState(target?.agentProfiles ?? {});
  const [editingAgent, setEditingAgent] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState<AgentProfileDraft>(() => profileDraftOf(target?.agentProfiles?.[target?.agent ?? "claude"], target?.agent ?? "claude"));
  const [savingAgent, setSavingAgent] = useState(false);
  const [agentError, setAgentError] = useState<string[] | null>(null);
  const selectedTarget = useRef(target?.name ?? null);
  selectedTarget.current = target?.name ?? null;
  // Commits the remote doesn't have, for the Push tab's count. Local git only; the page itself asks the remote.
  const [toPush, setToPush] = useState<number | null>(null);
  const ready = !!target?.reachable && target.contract?.state === "valid";

  useEffect(() => {
    setAgent(target?.agent ?? "claude");
    setAgentProfiles(target?.agentProfiles ?? {});
    setEditingAgent(null);
    setSavingAgent(false);
    setAgentError(null);
  }, [target?.name, target?.agent]);

  const editAgentProfile = (name: string) => {
    setEditingAgent(name);
    setProfileDraft(profileDraftOf(agentProfiles[name], name));
    setAgentError(null);
  };

  const saveAgentProfile = async () => {
    if (!target || !editingAgent) return;
    const parsed = agentProfileFromDraft(profileDraft);
    if (!parsed.ok) {
      setAgentError([parsed.error]);
      return;
    }
    const targetName = target.name;
    setSavingAgent(true);
    setAgentError(null);
    const result = await post<{ agent: string; profiles: Record<string, AgentOptions> }>(
      `/api/targets/${encodeURIComponent(targetName)}/agent`,
      { agent: editingAgent, profile: parsed.profile },
    );
    if (selectedTarget.current !== targetName) return;
    if (result.state === "ready") {
      setAgent(result.data.agent);
      setAgentProfiles(result.data.profiles);
      setEditingAgent(null);
    } else if (result.state === "error") {
      setAgentError(result.errors);
    }
    setSavingAgent(false);
  };

  // A new target shows "Reading…"; a refresh of the same target swaps data in place, without a flash.
  useEffect(() => {
    if (!target || !ready) return;
    setPlan({ state: "loading" });
  }, [target?.name, ready]);

  useEffect(() => {
    if (!target || !ready) return;
    let live = true;
    load<BacklogPlan>(`/api/targets/${encodeURIComponent(target.name)}/backlog`).then((p) => live && setPlan(p));
    return () => {
      live = false;
    };
  }, [target?.name, ready, version]);

  useEffect(() => {
    if (!target?.pushable) return setToPush(null);
    let live = true;
    load<PushView>(`/api/targets/${encodeURIComponent(target.name)}/push`).then((p) => live && setToPush(p.state === "ready" ? p.data.ahead.length : null));
    return () => {
      live = false;
    };
  }, [target?.name, target?.pushable, target?.pushing, version, runSignal]);

  if (!target) {
    return (
      <main className="main">
        <p className="empty">Choose a target to see its backlog.</p>
      </main>
    );
  }

  const queueCount = plan.state === "ready" ? plan.data.yourQueue.length : null;
  const inboxCount = plan.state === "ready" ? plan.data.inbox.length : null;
  const at = (view: Place["view"]): Place => ({ target: target.name, view, issue: null });
  // Run buttons show only when nothing is running, draining or pushing on this target.
  const draining = !!target.drain && target.drain.state !== "stopped";
  const canRun = !target.activeRun && !target.pushing && !draining;
  const profileOptions = editingAgent ? agentProfileOptions(editingAgent) : null;
  const selectedToolPreset = profileOptions
    ? profileOptions.toolPresets.find(
        (preset) =>
          sameLines(preset.allowedTools, profileDraft.allowedTools) &&
          sameLines(preset.disallowedTools, profileDraft.disallowedTools),
      )
    : undefined;

  return (
    <main className="main" aria-labelledby="target-title">
      <header className="main-header">
        <div className="target-heading">
          <h2 id="target-title" className="target-title">
            {target.name}
          </h2>
          {ready && (
            <div className="agent-setting">
              <label htmlFor="target-agent">Run agent</label>
              <select
                id="target-agent"
                value={editingAgent ?? agent}
                disabled={!canRun || savingAgent}
                onChange={(event) => editAgentProfile(event.target.value)}
              >
                {agentNames().map((name) => (
                  <option key={name} value={name}>
                    {agentLabel(name)}
                  </option>
                ))}
              </select>
              <button type="button" className="agent-setting-edit" disabled={!canRun || savingAgent} onClick={() => editAgentProfile(agent)}>
                Edit profile
              </button>
              {savingAgent && <span className="agent-setting-status">Saving…</span>}
              {!canRun && !savingAgent && <span className="agent-setting-status">Available when idle</span>}
            </div>
          )}
        </div>
        {ready && editingAgent && (
          <section className="agent-profile" aria-labelledby="agent-profile-title">
            <header>
              <h3 id="agent-profile-title">{agentLabel(editingAgent)} settings</h3>
              <p>Each agent keeps its own settings. The selected profile is used for the next run.</p>
            </header>
            {editingAgent !== agent && !agentProfiles[editingAgent] && (
              <p className="agent-profile-notice">
                This is a new profile. {agentLabel(agent)} settings stay saved, but their budget and permission rules do not automatically carry over.
                Copilot patterns use forms such as <code>shell(npm run:*)</code>.
              </p>
            )}
            {editingAgent === "copilot" && (
              <p className="agent-profile-notice">
                Copilot has no budget cap or Claude setting sources. Blank lists use Copilot CLI defaults, which may deny writes and
                commands in a headless run. Choose a tool preset below to grant the permissions your project needs.
              </p>
            )}
            <div className="agent-profile-fields">
              <label>
                Model
                <select
                  value={profileDraft.customModel ? "__custom__" : profileDraft.model}
                  onChange={(event) => {
                    const customModel = event.target.value === "__custom__";
                    setProfileDraft({
                      ...profileDraft,
                      model: customModel ? "" : event.target.value,
                      customModel,
                    });
                  }}
                >
                  {profileOptions?.models.map((model) => (
                    <option key={model.value || "default"} value={model.value}>
                      {model.label}
                    </option>
                  ))}
                  <option value="__custom__">Other model ID…</option>
                </select>
                {profileDraft.customModel && (
                  <input
                    aria-label="Custom model ID"
                    value={profileDraft.model}
                    onChange={(event) => setProfileDraft({ ...profileDraft, model: event.target.value })}
                    placeholder="Exact model ID from your agent CLI"
                  />
                )}
                {editingAgent === "copilot" && (
                  <span className="agent-profile-help">
                    Model availability depends on your plan. For other models, use the exact name shown by Copilot CLI’s /model command.
                  </span>
                )}
              </label>
              <label>
                Effort
                <select value={profileDraft.effort} onChange={(event) => setProfileDraft({ ...profileDraft, effort: event.target.value })}>
                  <option value="">CLI default</option>
                  {profileOptions?.efforts.map((effort) => (
                    <option key={effort} value={effort}>
                      {effort === "none" ? "none — no extra reasoning" : effort}
                    </option>
                  ))}
                </select>
              </label>
              <div className="agent-profile-tools">
                <label>
                  Tool permissions
                  <select
                    value={selectedToolPreset?.id ?? "custom"}
                    onChange={(event) => {
                      const preset = profileOptions?.toolPresets.find((candidate) => candidate.id === event.target.value);
                      if (preset) {
                        setProfileDraft({
                          ...profileDraft,
                          allowedTools: preset.allowedTools.join("\n"),
                          disallowedTools: preset.disallowedTools.join("\n"),
                        });
                      }
                    }}
                  >
                    <option value="custom">Custom or current rules</option>
                    {profileOptions?.toolPresets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="agent-profile-help">
                  {selectedToolPreset?.description ?? "Keep the current allow/deny rules, or edit individual rules below."}
                  {" "}Choosing a preset replaces both tool lists in this profile.
                </p>
                <details className="agent-profile-advanced">
                  <summary>Advanced: edit individual permission rules</summary>
                  <div className="agent-profile-fields">
                    <label>
                      Allowed tools, one per line
                      <textarea
                        rows={4}
                        value={profileDraft.allowedTools}
                        onChange={(event) => setProfileDraft({ ...profileDraft, allowedTools: event.target.value })}
                        placeholder={editingAgent === "copilot" ? "shell(npm run:*)" : "Bash(npm run *)"}
                      />
                    </label>
                    <label>
                      Denied tools, one per line
                      <textarea
                        rows={4}
                        value={profileDraft.disallowedTools}
                        onChange={(event) => setProfileDraft({ ...profileDraft, disallowedTools: event.target.value })}
                        placeholder={editingAgent === "copilot" ? "shell(git push)" : "Bash(git push *)"}
                      />
                    </label>
                  </div>
                </details>
              </div>
              {editingAgent === "claude" && (
                <>
                  <label>
                    Budget limit (USD)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={profileDraft.maxBudgetUsd}
                      onChange={(event) => setProfileDraft({ ...profileDraft, maxBudgetUsd: event.target.value })}
                    />
                  </label>
                  <label>
                    Permission mode
                    <select
                      value={profileDraft.permissionMode}
                      onChange={(event) => setProfileDraft({ ...profileDraft, permissionMode: event.target.value })}
                    >
                      <option value="">CLI default</option>
                      {["acceptEdits", "auto", "default", "dontAsk", "manual", "plan"].map((mode) => (
                        <option key={mode} value={mode}>{mode}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Setting sources, one per line
                    <textarea
                      rows={2}
                      value={profileDraft.settingSources}
                      onChange={(event) => setProfileDraft({ ...profileDraft, settingSources: event.target.value })}
                      placeholder="project&#10;local"
                    />
                  </label>
                </>
              )}
            </div>
            {agentError && (
              <div className="agent-profile-errors" role="alert">
                <p>{agentError[0]}</p>
                {agentError.length > 1 && (
                  <details>
                    <summary>Show all {agentError.length} validation errors</summary>
                    <ul>{agentError.map((error) => <li key={error}>{error}</li>)}</ul>
                  </details>
                )}
              </div>
            )}
            <div className="agent-profile-actions">
              <button type="button" onClick={saveAgentProfile} disabled={savingAgent || !canRun}>
                {savingAgent ? "Saving…" : editingAgent === agent ? "Save profile" : "Save profile and switch"}
              </button>
              <button type="button" className="secondary" onClick={() => { setEditingAgent(null); setAgentError(null); }} disabled={savingAgent}>
                Cancel
              </button>
            </div>
          </section>
        )}
        {ready && (
          <nav className="tabs" aria-label="Views">
            <a {...linkTo(at("board"), go)} aria-current={place.view === "board" && !place.issue ? "page" : undefined}>
              Board
            </a>
            <a {...linkTo(at("queue"), go)} aria-current={place.view === "queue" && !place.issue ? "page" : undefined}>
              Your queue{queueCount !== null && <span className="tab-count">{queueCount}</span>}
            </a>
            <a {...linkTo(at("inbox"), go)} aria-current={place.view === "inbox" && !place.issue ? "page" : undefined}>
              Inbox{inboxCount !== null && <span className={inboxCount ? "tab-count tab-count-stop" : "tab-count"}>{inboxCount}</span>}
            </a>
            <a {...linkTo(at("runs"), go)} aria-current={place.view === "runs" && !place.issue ? "page" : undefined}>
              Runs
            </a>
            <a {...linkTo(at("new"), go)} aria-current={place.view === "new" && !place.issue ? "page" : undefined}>
              New issue
            </a>
            <a {...linkTo(at("project-chat"), go)} aria-current={place.view === "project-chat" && !place.issue ? "page" : undefined}>
              Chat
            </a>
            <a {...linkTo(at("skills"), go)} aria-current={place.view === "skills" && !place.issue ? "page" : undefined}>
              Skills
            </a>
            <a {...linkTo(at("run"), go)} aria-current={place.view === "run" && !place.issue ? "page" : undefined}>
              {target.app && <Lamp tone={appTone(target.app.state)} />}
              Run app
            </a>
            {target.pushable && (
              <a {...linkTo(at("push"), go)} aria-current={place.view === "push" && !place.issue ? "page" : undefined}>
                Push{toPush !== null && <span className="tab-count">{toPush}</span>}
              </a>
            )}
          </nav>
        )}
      </header>

      {ready && target.workBranches && <BranchBar target={target.name} signal={version + runSignal} canSwitch={canRun} />}

      {place.run ? (
        <RunPage
          runId={place.run}
          plan={plan.state === "ready" ? plan.data : null}
          signal={runSignal}
          back={{ ...place, run: null }}
          go={go}
        />
      ) : !ready ? (
        <NotReady target={target} />
      ) : place.view === "project-chat" && !place.issue ? (
        <div className="project-chat">
          <Chat
            key={target.name}
            api={{ base: `/api/targets/${encodeURIComponent(target.name)}/project-chat`, params: {} }}
            signal={chatSignal}
            canApply={false}
            loadWithoutParams
            title={`Chat with ${target.name}`}
            intro="Ask about this project, its code or Git history. The agent reads the repository and does not change it."
            placeholder="Ask a question about this project"
            skillsFor={target.name}
          />
        </div>
      ) : place.view === "run" && !place.issue ? (
        <AppPage key={target.name} target={target.name} signal={appSignal} logSignal={appLogSignal} />
      ) : plan.state === "loading" ? (
        <p className="empty">Reading the backlog…</p>
      ) : plan.state === "error" ? (
        <Problem title="The backlog can't be read" errors={plan.errors} />
      ) : place.issue ? (
        <IssuePage
          target={target.name}
          path={place.issue}
          plan={plan.data}
          back={at(place.view)}
          go={go}
          version={version}
          canRun={canRun}
          pushable={!!target.pushable}
          activeRun={target.activeRun ?? null}
          runSignal={runSignal}
          chatSignal={chatSignal}
        />
      ) : place.view === "skills" ? (
        <SkillsPage target={target.name} canInstall={canRun} />
      ) : place.view === "push" ? (
        <PushPage target={target.name} signal={version + runSignal} canPush={canRun} />
      ) : place.view === "new" ? (
        <NewIssuePage target={target.name} place={place} go={go} signal={chatSignal} version={version} canRun={canRun} />
      ) : place.view === "runs" ? (
        <RunHistory target={target.name} plan={plan.data} signal={runSignal} from={at("runs")} go={go} />
      ) : place.view === "inbox" ? (
        <Inbox target={target.name} version={version} canAnswer={canRun} go={go} />
      ) : place.view === "queue" ? (
        <Queue target={target.name} plan={plan.data} go={go} />
      ) : (
        <Board target={target.name} plan={plan.data} go={go} canRun={canRun} running={target.activeRun?.issue ?? null} drain={target.drain ?? null} agent={target.agent ?? "claude"} pushable={!!target.pushable} />
      )}
    </main>
  );
}

type AgentProfileDraft = {
  model: string;
  customModel: boolean;
  effort: string;
  maxBudgetUsd: string;
  permissionMode: string;
  settingSources: string;
  allowedTools: string;
  disallowedTools: string;
};

function profileDraftOf(profile: AgentOptions | undefined, agent: string): AgentProfileDraft {
  const model = profile?.model ?? "";
  return {
    model,
    customModel: !!model && !agentProfileOptions(agent).models.some((option) => option.value === model),
    effort: profile?.effort ?? "",
    maxBudgetUsd: profile?.maxBudgetUsd === undefined ? "" : String(profile.maxBudgetUsd),
    permissionMode: profile?.permissionMode ?? "",
    settingSources: profile?.settingSources?.join("\n") ?? "",
    allowedTools: profile?.allowedTools?.join("\n") ?? "",
    disallowedTools: profile?.disallowedTools?.join("\n") ?? "",
  };
}

function sameLines(values: readonly string[], draft: string): boolean {
  const lines = draft.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return values.length === lines.length && values.every((value, index) => value === lines[index]);
}

function agentProfileFromDraft(draft: AgentProfileDraft): { ok: true; profile: AgentOptions } | { ok: false; error: string } {
  let maxBudgetUsd: number | undefined;
  if (draft.maxBudgetUsd.trim()) {
    maxBudgetUsd = Number(draft.maxBudgetUsd);
    if (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0) return { ok: false, error: "Budget limit must be a positive number." };
  }
  const list = (value: string) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return {
    ok: true,
    profile: {
      ...(maxBudgetUsd !== undefined ? { maxBudgetUsd } : {}),
      ...(draft.permissionMode ? { permissionMode: draft.permissionMode } : {}),
      ...(draft.settingSources.trim() ? { settingSources: list(draft.settingSources) } : {}),
      ...(draft.allowedTools.trim() ? { allowedTools: list(draft.allowedTools) } : {}),
      ...(draft.disallowedTools.trim() ? { disallowedTools: list(draft.disallowedTools) } : {}),
      ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
      ...(draft.effort.trim() ? { effort: draft.effort.trim() } : {}),
    },
  };
}

function NotReady({ target }: { target: TargetView }) {
  if (!target.reachable) {
    return <Problem title="The target folder doesn't exist" errors={[`Check the path in factory.json: ${target.path}`]} />;
  }
  if (target.contract?.state === "invalid") {
    return <Problem title="factory.config.json has problems" errors={target.contract.errors} />;
  }
  return (
    <p className="empty">
      Add a factory.config.json to {target.path} to show its backlog here. The factory's README describes the format.
    </p>
  );
}
