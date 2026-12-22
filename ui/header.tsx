import { ChevronDown, Folder, FolderGit2, GitBranch, GitPullRequest, Plus } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import type { Branches, PullRequest, RepoInfo, Snapshot } from "../src/messages.ts";
import { failureOf, request } from "./client.ts";
import { Button, Popover, Spinner, useT } from "./parts.tsx";

export function RepoPicker({ repos, limited, current, onSelect }: { repos: RepoInfo[]; limited: boolean; current: string; onSelect(id: string): void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const selected = repos.find(repo => repo.id === current);
  return (
    <>
      <button type="button" class="picker" aria-label={`${t.repos}: ${selected?.name ?? current}`} aria-expanded={open} onClick={() => {
        setOpen(!open);
        if (!open) request("scan", {}).catch(() => {});
      }}><Folder /><span>{selected?.name ?? current}</span><ChevronDown /></button>
      {open && (
        <Popover label={t.repos} onClose={() => setOpen(false)}>
          <ul>
            {repos.map(repo => (
              <li key={repo.id}>
                <button type="button" class="item" aria-current={repo.id === current} onClick={() => { setOpen(false); onSelect(repo.id); }}>
                  <FolderGit2 /><span class="name">{repo.name}</span>
                  {t.repoKind[repo.kind] && <span class="tag">{t.repoKind[repo.kind]}</span>}
                  {repo.changes > 0 && <span class="total" title={t.changedFiles(repo.changes)}>{repo.changes}</span>}
                </button>
              </li>
            ))}
          </ul>
          {limited && <p class="muted">{t.repoLimited}</p>}
        </Popover>
      )}
    </>
  );
}

function BranchMenu({ snapshot, busy, onSwitch, onCreate }: {
  snapshot: Snapshot; busy: boolean; onSwitch(branch: string, remote?: string): void; onCreate(branch: string): void;
}) {
  const t = useT();
  const [branches, setBranches] = useState<Branches>();
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState("");
  const [name, setName] = useState<string>();
  const { repo, operation } = snapshot;
  const locked = busy || (operation !== null && operation.kind !== "bisect");
  useEffect(() => {
    request("branches", { repo }).then(setBranches, reason => setError(failureOf(reason).detail));
  }, [repo]);
  const create = () => { if (name?.trim() && !locked) onCreate(name.trim()); };
  const match = (branch: string) => branch.toLowerCase().includes(filter.trim().toLowerCase());
  const local = branches?.local.filter(branch => match(branch.name)) ?? [];
  const remote = branches?.remote.filter(branch => match(branch.name)) ?? [];
  return (
    <>
      {operation && operation.kind !== "bisect" && <p class="muted">{t.finishFirst}</p>}
      {name === undefined ? (
        <button type="button" class="item" disabled={locked} onClick={() => setName("")}><Plus /><span class="name">{t.newBranch}</span></button>
      ) : (
        // 沙箱里的表单不会触发提交，回车自己处理。输入法选字时的回车不算。
        <div class="new-branch" onKeyDown={event => { if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) create(); }}>
          <input ref={input => { if (input && !name) input.focus(); }} aria-label={t.branchName} placeholder={t.branchName} value={name} onInput={event => setName(event.currentTarget.value)} />
          <Button variant="primary" disabled={!name.trim() || locked} onClick={create}>{t.create}</Button>
          <p class="muted">{t.newBranchFrom}</p>
        </div>
      )}
      <input aria-label={t.findBranch} placeholder={t.findBranch} value={filter} onInput={event => setFilter(event.currentTarget.value)} />
      {error !== undefined && <p class="muted">{error}</p>}
      {!branches && error === undefined && <p class="loading"><Spinner /></p>}
      {branches && !local.length && !remote.length && <p class="muted">{t.noBranch}</p>}
      {local.length > 0 && <h3>{t.localBranches}</h3>}
      <ul>
        {local.map(branch => (
          <li key={branch.name}>
            <button type="button" class="item" aria-current={branch.current} disabled={locked || branch.elsewhere} title={branch.elsewhere ? t.elsewhere : branch.name}
              onClick={() => { if (!branch.current) onSwitch(branch.name); }}>
              <GitBranch /><span class="name">{branch.name}</span>{branch.elsewhere && <span class="tag">{t.elsewhere}</span>}
            </button>
          </li>
        ))}
      </ul>
      {remote.length > 0 && <h3>{t.remoteBranches}</h3>}
      <ul>
        {remote.map(branch => (
          <li key={branch.name}>
            <button type="button" class="item" disabled={locked} title={branch.name} onClick={() => onSwitch(branch.branch, branch.remote)}><GitBranch /><span class="name">{branch.name}</span></button>
          </li>
        ))}
      </ul>
    </>
  );
}

export function BranchPicker({ snapshot, busy, onSwitch, onCreate }: Parameters<typeof BranchMenu>[0]) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { branch, head } = snapshot;
  const label = branch ?? (head ? t.detached(head.slice(0, 7)) : t.emptyRepo);
  return (
    <>
      <button type="button" class="picker branch" aria-label={`${t.branches}: ${label}`} title={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <GitBranch /><span>{label}</span><ChevronDown />
      </button>
      {open && (
        <Popover label={t.branches} onClose={() => setOpen(false)}>
          <BranchMenu snapshot={snapshot} busy={busy} onSwitch={(...to) => { setOpen(false); onSwitch(...to); }} onCreate={name => { setOpen(false); onCreate(name); }} />
        </Popover>
      )}
    </>
  );
}

export function PullRequestCard({ pullRequest }: { pullRequest: PullRequest }) {
  const t = useT();
  const { number, title, url, state, review, conflicting, checks } = pullRequest;
  const count = (name: PullRequest["checks"][number]["state"]) => checks.filter(check => check.state === name).length;
  const [failed, pending] = [count("failed"), count("pending")];
  const counted = checks.length - count("skipped");
  const summary = failed ? t.checksFailed(failed) : pending ? t.checksPending(pending) : t.checks(count("passed"), counted);
  return (
    <section class="pull-request" aria-label={`#${number}`}>
      <button type="button" class="link" title={t.openPr} onClick={() => window.tenonPanel.open({ type: "url", url })}>
        <GitPullRequest /><span class="name">{title}</span><span class="muted">#{number}</span>
      </button>
      <div class="facts">
        <span class={"tag state-" + state}>{t.pr[state]}</span>
        {review && state === "open" && <span class={"review-" + review}>{t.review[review]}</span>}
        {conflicting && <span class="failed">{t.prConflict}</span>}
      </div>
      {checks.length > 0 && (
        <details>
          <summary class={failed ? "failed" : pending ? "pending" : "passed"}>{summary}</summary>
          <ul>
            {checks.map((check, at) => (
              <li key={at}>
                {check.url ? <button type="button" class="link" onClick={() => window.tenonPanel.open({ type: "url", url: check.url! })}><span class="name">{check.name}</span></button> : <span class="name">{check.name}</span>}
                <span class={check.state}>{t.check[check.state]}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
