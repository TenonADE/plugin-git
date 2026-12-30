import "./style.css";
import { ArrowDown, ArrowUp, CloudUpload, Eye, RefreshCw, X } from "lucide-preact";
import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Commit, Failure, Op, PullRequest, RepoInfo, Snapshot } from "../src/messages.ts";
import { Changes } from "./changes.tsx";
import { failureOf, listen, reportVisibility, request } from "./client.ts";
import { BranchPicker, PullRequestCard, RepoPicker } from "./header.tsx";
import { Worktrees } from "./worktrees.tsx";
import { HistoryView } from "./history.tsx";
import { fileKey, followOpen } from "./parse.ts";
import { Button, Dialog, Locale, Note, Spinner, useT } from "./parts.tsx";

const panel = window.tenonPanel;

interface Saved {
  repo?: string;
  tab?: "changes" | "history" | "worktrees";
  draft?: string;
  /** 手机按仓库保存全部草稿，换仓库后关掉也不丢。 */
  drafts?: Record<string, string>;
  open?: string[];
}

/** 保存的内容有 16 KiB 上限，超长的说明只在面板打开期间保留。 */
function save(state: Saved) {
  const size = (value: Saved) => new TextEncoder().encode(JSON.stringify(value)).length;
  let kept: Saved = { ...state, open: state.open!.slice(-20) };
  if (size(kept) > 15_000) kept = { ...kept, open: [] };
  if (size(kept) > 15_000) kept = { ...kept, ...(MOBILE ? { drafts: {} } : { draft: "" }) };
  panel.update({ state: kept as never });
}

interface Notice {
  title: string;
  failure?: Failure;
  commit?: Commit;
}

function Banner({ tone, title, output, onClose, children }: { tone: "info" | "waiting" | "error" | "success"; title: ComponentChildren; output?: string; onClose?(): void; children?: ComponentChildren }) {
  const t = useT();
  return (
    <div class={"banner " + tone} role={tone === "error" ? "alert" : "status"}>
      <div class="banner-body">
        <p>{title}</p>
        {output && <pre>{output}</pre>}
        {children}
      </div>
      {onClose && <Button icon variant="ghost" aria-label={t.close} onClick={onClose}><X /></Button>}
    </div>
  );
}

function OpBanner({ op, repo }: { op: Op; repo: string }) {
  const t = useT();
  const dismiss = () => void request("dismiss", { repo, op: op.id }).catch(() => {});
  useEffect(() => {
    if (op.state !== "done") return;
    const timer = setTimeout(dismiss, 5000);
    // 切到别的仓库也算看过，回来时不再显示。
    return () => { clearTimeout(timer); dismiss(); };
  }, [op.id, op.state]);
  if (op.state === "running") {
    return <Banner tone="info" title={<><Spinner /> {t.running[op.kind]}</>}><Button onClick={() => void request("cancel", { repo, op: op.id }).catch(() => {})}>{t.stop}</Button></Banner>;
  }
  if (op.state === "done") return <Banner tone="success" title={t.done(op.kind, op.target)} onClose={dismiss} />;
  return <Banner tone="error" title={<><strong>{t.failed[op.kind]}</strong>{op.code && <> · {t.errors[op.code]}</>}</>} output={op.output} onClose={dismiss} />;
}

function Sync({ snapshot, busy, run }: { snapshot: Snapshot; busy: boolean; run(method: "push" | "pull"): void }) {
  const t = useT();
  const { branch, head, upstream, upstreamGone, ahead, behind, push, operation, hasRemote } = snapshot;
  if (!branch || !hasRemote) return null;
  const tracked = upstream !== null && !upstreamGone;
  const target = push && `${push.remote}/${push.branch}`;
  const same = tracked && target === upstream;
  const diverged = same && ahead > 0 && behind > 0;
  const locked = busy || operation !== null || diverged;
  const canPush = push !== null && (!same || ahead > 0);
  return (
    <div class="sync">
      {tracked && (
        <Button disabled={locked} title={t.pullFrom(upstream)} aria-label={behind ? `${t.pull}, ${t.behind(behind)}` : t.pull} onClick={() => run("pull")}><ArrowDown />{t.pull}{behind > 0 && <span class="total">{behind}</span>}</Button>
      )}
      {head && target && (
        <Button disabled={locked || !canPush || (same && behind > 0)} title={same && !ahead ? t.synced(upstream) : t.pushTo(target)} aria-label={same && ahead ? `${t.push}, ${t.ahead(ahead)}` : tracked ? t.push : t.publish} onClick={() => run("push")}>
          {tracked ? <ArrowUp /> : <CloudUpload />}{tracked ? t.push : t.publish}{same && ahead > 0 && <span class="total">{ahead}</span>}
        </Button>
      )}
    </div>
  );
}

// 仓库目录可能叫 constructor 或 __proto__，不能取到对象原型上的同名属性。
function valueFor<T>(all: Record<string, T>, repo: string) {
  return !MOBILE || Object.prototype.hasOwnProperty.call(all, repo) ? all[repo] : undefined;
}

function App({ saved }: { saved: Saved }) {
  const t = useT();
  const [repos, setRepos] = useState<{ list: RepoInfo[]; limited: boolean; graph?: boolean; worktrees?: boolean }>();
  const [revision, setRevision] = useState(0);
  const [repo, setRepo] = useState(saved.repo);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [broken, setBroken] = useState<{ repo: string; error: Failure }>();
  const [pulls, setPulls] = useState<{ repo: string; branch: string | null; pullRequest: PullRequest | null }>();
  const [notice, setNotice] = useState<Notice>();
  const [tab, setTab] = useState(saved.tab ?? "changes");
  const [commit, setCommit] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, string>>(saved.drafts ?? (saved.repo && saved.draft ? { [saved.repo]: saved.draft } : {}));
  const [open, setOpen] = useState<Record<string, ReadonlySet<string>>>(saved.repo ? { [saved.repo]: new Set(saved.open) } : {});
  const [pushing, setPushing] = useState<Snapshot>();
  const [reveal, setReveal] = useState<string>();
  const committed = useRef(0);

  const fail = (reason: unknown) => {
    const failure = failureOf(reason);
    setNotice({ title: t.errors[failure.code] ?? t.error, failure });
  };
  const select = (id: string) => {
    if (id === repo) return Promise.resolve();
    setRepo(id);
    setCommit(undefined);
    setNotice(undefined);
    return request("select", { repo: id }).then(() => {}, MOBILE ? window.gitFailed : fail);
  };

  // 只登记一次，用到的最新状态都经函数式更新拿到。
  const latest = useRef({ select });
  latest.current = { select };
  useEffect(() => {
    listen(message => {
      switch (message.type) {
        case "repos":
          setRepos({ list: message.repos, limited: message.limited, graph: message.graph, worktrees: message.worktrees });
          if (!message.worktrees) setTab(old => old === "worktrees" ? "changes" : old);
          break;
        case "snapshot": {
          const next = message.snapshot;
          setRepo(next.repo);
          setSnapshot(next);
          setBroken(undefined);
          setOpen(all => ({ ...all, [next.repo]: followOpen(valueFor(all, next.repo) ?? new Set(), next.groups) }));
          const { op, operation } = next;
          if (op?.kind === "commit" && op.state === "done" && op.id !== committed.current) {
            committed.current = op.id;
            setDrafts(all => all[next.repo] === op.message ? { ...all, [next.repo]: "" } : all);
          } else if (operation?.message) setDrafts(all => valueFor(all, next.repo) === undefined ? { ...all, [next.repo]: operation.message! } : all);
          break;
        }
        case "broken":
          setRepo(message.repo);
          setSnapshot(undefined);
          setBroken(message);
          break;
        case "pullRequest":
          setPulls(message);
      }
    });
    const ready = request("start", { repo: saved.repo });
    ready.catch(fail);
    // 由链接打开时目标已经在等，登记后马上回调。
    panel.onOpen(target => {
      if (target.type !== "diff") return;
      // 工作树页没有写操作横幅。外部文件定位的结果和失败提示都回到改动页显示。
      setTab(old => old === "worktrees" ? "changes" : old);
      setNotice(undefined);
      void ready.then(() => request("locate", { path: target.path })).then(async found => {
        await latest.current.select(found.repo);
        if (!found.group) return setNotice({ title: t.notChanged(found.path), commit: found.commit });
        const key = fileKey(found.group, found.path);
        setTab("changes");
        setOpen(all => ({ ...all, [found.repo]: MOBILE ? new Set([key]) : new Set([...all[found.repo] ?? [], key]) }));
        setReveal(found.path);
      }).catch(fail);
    });
    reportVisibility();
  }, []);

  const current = snapshot?.repo === repo ? snapshot : undefined;
  const files = current && Object.values(current.groups).reduce((sum, group) => sum + group.total, 0);
  const draft = valueFor(drafts, repo!) ?? "";
  const opened = valueFor(open, repo!) ?? new Set<string>();
  useEffect(() => panel.update({ badge: files ? String(files) : "" }), [files]);
  // 手机关页会立即销毁 WebView，输入和返回时同步交给 App 保存。
  useLayoutEffect(() => {
    if (MOBILE && current) save({ repo, tab, drafts: Object.fromEntries(Object.entries(drafts).filter(([, text]) => text)), open: [...opened] });
  }, [repo, tab, drafts, opened]);
  useEffect(() => {
    if (MOBILE || repo === undefined) return;
    const timer = setTimeout(() => save({ repo, tab, draft, open: [...opened] }), 400);
    return () => clearTimeout(timer);
  }, [repo, tab, draft, opened]);
  useEffect(() => {
    if (!reveal || !current) return;
    const row = document.querySelector(`[data-path="${CSS.escape(reveal)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "start" });
    setReveal(undefined);
  }, [reveal, current, tab]);

  if (!repos) return notice ? <Note title={notice.title} detail={notice.failure?.detail}>
    {MOBILE && <Button onClick={() => { setNotice(undefined); request("start", { repo }).catch(fail); }}>{t.retry}</Button>}
  </Note> : <Note title={t.loading} />;
  if (!repos.list.length) return <Note title={t.noRepo} detail={t.noRepoHint}><Button onClick={() => void request("refresh", {}).catch(fail)}><RefreshCw />{t.retry}</Button></Note>;

  const trees = tab === "worktrees";
  const refreshTitle = trees ? t.refreshTrees : t.refresh;
  const op = current?.op;
  const busy = op?.state === "running";
  const operation = current?.operation;
  const push = (from: Snapshot, confirmed: boolean) => void request("push", { repo: from.repo, plan: from.push!, confirmed }).catch(fail);
  const refresh = () => {
    setNotice(undefined);
    if (tab === "history" || trees) setRevision(value => value + 1);
    if (trees) return;
    if (current?.hasRemote && !busy) request("fetch", { repo: current.repo }).catch(fail);
    request("refresh", {}).catch(fail);
  };
  const diverged = current?.push && current.upstream === `${current.push.remote}/${current.push.branch}` && current.ahead > 0 && current.behind > 0;
  const pullRequest = current && pulls?.repo === repo && pulls!.branch === current.branch ? pulls!.pullRequest : null;

  return (
    <main>
      <div class="top">
        <div class="pickers">
          {(repos.list.length > 1 || repos.list[0]!.id !== ".") && <RepoPicker repos={repos.list} limited={repos.limited} current={repo!} onSelect={id => void select(id)} />}
          {trees && <span class="tree-readonly"><Eye />{t.readOnly}</span>}
          {current && !trees && (
            <BranchPicker snapshot={current} busy={busy}
              onSwitch={(branch, remote) => void request("switch", { repo: current.repo, branch, ...(remote && { remote }) }).catch(fail)}
              onCreate={branch => void request("create", { repo: current.repo, branch }).catch(fail)} />
          )}
          <Button icon variant="ghost" class="refresh" title={refreshTitle} aria-label={refreshTitle} onClick={refresh}><RefreshCw /></Button>
        </div>
        <div class="bar">
          <div class="tabs" role="tablist">
            {(["changes", "history", ...(repos.worktrees ? ["worktrees" as const] : [])] as const).map(name => (
              <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => { setTab(name); if (name === "history") setCommit(undefined); }}>
                {t[name]}{name === "changes" && !!files && <span class="total">{files}</span>}
              </button>
            ))}
          </div>
          {current && !trees && <Sync snapshot={current} busy={busy} run={method => {
            if (method === "pull") return void request("pull", { repo: current.repo, branch: current.branch! }).catch(fail);
            if (current.push!.isDefault) setPushing(current);
            else push(current, false);
          }} />}
        </div>
      </div>
      {!trees && <div class="banners">
        {op && <OpBanner key={op.id} op={op} repo={current!.repo} />}
        {notice && (
          <Banner tone={notice.failure ? "error" : "info"} title={notice.title} output={notice.failure?.detail} onClose={() => setNotice(undefined)}>
            {notice.commit && <Button onClick={() => { setTab("history"); setCommit(notice.commit!.hash); setNotice(undefined); }}>{t.lastCommit}</Button>}
          </Banner>
        )}
        {operation && <Banner tone="waiting" title={t.operation(operation, current!.groups.conflicts.total)} />}
        {current && !current.branch && !operation && <Banner tone="waiting" title={t.detachedNote} />}
        {current?.upstreamGone && <Banner tone="info" title={t.upstreamGone(current.upstream!)} />}
        {diverged && <Banner tone="waiting" title={t.diverged(current!.ahead, current!.behind)} />}
        {pullRequest && <PullRequestCard pullRequest={pullRequest} />}
      </div>}
      {broken && broken.repo === repo ? <Note title={t.errors[broken.error.code] ?? t.repoFailed} detail={broken.error.detail} />
        : !current ? <p class="loading"><Spinner /></p>
        : (
          <>
            <div class="view" hidden={tab !== "changes"}>
              <Changes
                key={current.repo} snapshot={current} busy={busy}
                open={opened} onOpen={next => setOpen(all => ({ ...all, [current.repo]: next }))}
                draft={draft} onDraft={text => setDrafts(all => ({ ...all, [current.repo]: text }))}
                act={(method, paths) => { setNotice(undefined); request(method, { repo: current.repo, paths }).catch(fail); }}
                discard={(group, { path, stamp }) => { setNotice(undefined); request("discard", { repo: current.repo, group, path, stamp }).catch(fail); }}
                commit={message => { setNotice(undefined); request("commit", { repo: current.repo, message, version: current.version }).catch(fail); }}
              />
            </div>
            {trees && <div class="view"><Worktrees key={current.repo} snapshot={current} revision={revision} /></div>}
            {tab === "history" && <div class="view"><HistoryView key={current.repo} snapshot={current} graph={!!repos.graph} revision={revision} commit={commit} onCommit={setCommit} /></div>}
          </>
        )}
      {pushing && (
        <Dialog title={t.confirmPush(`${pushing.push!.remote}/${pushing.push!.branch}`)} confirm={t.push} onConfirm={() => push(pushing, true)} onClose={() => setPushing(undefined)}>
          <p>{t.confirmPushBody(pushing.ahead)}</p>
        </Dialog>
      )}
    </main>
  );
}

function Root({ saved }: { saved: Saved }) {
  const [locale, setLocale] = useState(panel.environment.locale);
  useEffect(() => panel.onEnvironment(environment => setLocale(environment.locale)), []);
  return <Locale.Provider value={locale}><App saved={saved} /></Locale.Provider>;
}

const { state } = await panel.ready;
render(<Root saved={(state ?? {}) as Saved} />, document.getElementById("app")!);
