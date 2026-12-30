import { GitBranch, Tag } from "lucide-preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Commit, GraphPage, HistoryFilters, Snapshot } from "../src/messages.ts";
import { failureOf, request } from "./client.ts";
import { Avatar, Detail } from "./commit-detail.tsx";
import { branchName, Filters } from "./filters.tsx";
import { graphRows, type GraphRow } from "./graph.ts";
import { Button, Locale, Note, Spinner, useT } from "./parts.tsx";
import "./history.css";

const colors = ["#668ed7", "#5fb77e", "#d47e8c", "#ad81db", "#3eb2b3", "#d99657", "#98a855", "#dc86bc"];
const ink = (index: number) => colors[index % colors.length];

function Lines({ row, width }: { row: GraphRow; width: number }) {
  const height = MOBILE ? 44 : 26;
  const mid = height / 2;
  const step = Math.max(4, Math.min(15, 90 / width));
  const x = (index: number) => 8 + index * step;
  const size = x(width - 1) + 8;
  const cx = x(row.column);
  const stroke = ink(row.color);
  return (
    <svg class="graph-lines" aria-hidden="true" width={size} height={height} viewBox={"0 0 " + size + " " + height}
      preserveAspectRatio="none" style={{ width: size }} fill="none" strokeWidth="1.6" strokeLinecap="round">
      {row.through.map(({ from, to, color }) =>
        <path key={from} stroke={ink(color)} d={from === to ? "M" + x(from) + " 0V" + height
          : "M" + x(from) + " 0V" + mid + "C" + x(from) + " " + height + " " + x(to) + " " + mid + " " + x(to) + " " + height} />)}
      {row.incoming && <path stroke={stroke} d={"M" + cx + " 0V" + mid} />}
      {row.parents.map(({ to, color }) => (
        <path key={to} stroke={ink(color)} d={row.column === to ? "M" + cx + " " + mid + "V" + height
          : "M" + cx + " " + mid + "C" + x(to) + " " + mid + " " + x(to) + " " + mid + " " + x(to) + " " + height} />
      ))}
      <circle cx={cx} cy={mid} r={row.parents.length > 1 ? 3.9 : 3.1} stroke={stroke}
        fill={row.parents.length > 1 ? "var(--tn-surface-panel, var(--tn-surface-app))" : stroke} />
    </svg>
  );
}

function Refs({ refs, current }: { refs: string[]; current: string | null }) {
  const items = new Map<string, string>();
  for (const ref of refs) {
    const match = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);
    const local = match && "refs/heads/" + match[2];
    if (match && local && refs.includes(local)) items.set(local, (items.get(local) ?? match[2]) + " · " + match[1]);
    else if (ref !== "HEAD") items.set(ref, branchName(ref));
  }
  const active = "refs/heads/" + current;
  const sorted = [...items].sort(([a], [b]) => Number(b === active) - Number(a === active));
  return <span class="log-refs" title={[...items.values()].join(", ")}>
    {sorted.map(([key, label]) => {
      const tag = key.startsWith("refs/tags/") || key.startsWith("tag: ");
      return <span key={key} class={"ref " + (tag ? "tag-ref" : key === active ? "current-ref" : "")}>
        {tag ? <Tag /> : <GitBranch />}<span class="name">{label}</span>
      </span>;
    })}
  </span>;
}

function CommitTime({ date }: { date: string }) {
  const locale = useContext(Locale);
  const t = useT();
  const time = new Date(date);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const today = time.toDateString() === now.toDateString();
  const day = today ? t.today : time.toDateString() === yesterday.toDateString() ? t.yesterday :
    time.toLocaleDateString(locale, { month: "numeric", day: "numeric", ...(time.getFullYear() !== now.getFullYear() && { year: "2-digit" }) });
  const clock = time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  return <time dateTime={date} title={time.toLocaleString(locale)}>
    <span class="long-time">{day} {clock}</span><span class="short-time">{today ? clock : day}</span>
  </time>;
}

type Page = Omit<GraphPage, "cursor"> & { cursor?: string };

function Rows({ page, branch, selected, onCommit, filtered }: {
  page: Page; branch: string | null; selected?: string; onCommit(hash: string): void; filtered: boolean;
}) {
  const t = useT();
  const { commits, more } = page;
  const { rows, width } = useMemo(() => graphRows(commits, more && !filtered), [commits, more, filtered]);
  return <ul class="commits" aria-label={t.history}>
    {commits.map((item: Commit, i) => (
      <li key={item.hash}>
        <button type="button" title={item.subject} aria-current={selected === item.hash} onClick={() => onCommit(item.hash)}>
          <Lines row={rows[i]!} width={width} />
          <span class="log-title name">{item.subject}</span>
          {!!item.refs.length && <Refs refs={item.refs} current={branch} />}
          <span class="log-person" title={item.author}><Avatar author={item.author} /><span class="name">{item.author}</span></span>
          <CommitTime date={item.date} />
        </button>
      </li>
    ))}
  </ul>;
}

export function HistoryView({ snapshot, graph, revision, commit, onCommit }: {
  snapshot: Snapshot; graph: boolean; revision: number; commit?: string; onCommit(hash: string | undefined): void;
}) {
  const t = useT();
  const { repo, branch, head, upstream, ahead, behind, prefix, op } = snapshot;
  const [filters, setFilters] = useState<HistoryFilters>({});
  const [list, setList] = useState<Page>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string>();
  const trail = useRef<string[]>([]);
  const view = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const fetched = op?.kind === "fetch" && op.state === "done" ? op.id : undefined;
  const filtered = Object.values(filters).some(v => v !== undefined);
  const load = async (previous?: Page): Promise<Page> => {
    // 旧版电脑只支持当前 HEAD 的列表，不向它发送新请求。
    const result: Page = graph ? await request("graph", { repo, filters, ...(previous?.cursor && { cursor: previous.cursor }) })
      : await request("log", { repo, skip: previous?.commits.length ?? 0 });
    if (!previous) return result;
    const seen = new Set(previous.commits.map(item => item.hash));
    return { ...result, branches: previous.branches, commits: [...previous.commits, ...result.commits.filter(item => !seen.has(item.hash))] };
  };
  const read = async (append = false) => {
    const run = ++generation.current;
    setError(undefined);
    setLoading(true);
    try {
      let next = await load(append ? list : undefined);
      // 当前分支更新时整批替换已看的页，避免把两个时刻的拓扑拼在一起。
      while (!append && graph && run === generation.current && next.more && next.commits.length < (list?.commits.length ?? 0)) {
        next = await load(next);
      }
      if (run === generation.current) setList(next);
    } catch (reason) {
      const failure = failureOf(reason);
      if (run === generation.current) setError(failure.detail || t.errors[failure.code] || t.error);
    } finally {
      if (run === generation.current) setLoading(false);
    }
  };
  useEffect(() => {
    void read();
    return () => { generation.current++; };
  }, [repo, graph, filters, revision, branch, head, upstream, ahead, behind, fetched]);
  const authors = useMemo(() => [...new Set(list?.commits.map(c => c.author))], [list]);
  const change = (next: HistoryFilters) => {
    setFilters(next);
    setList(old => old && { ...old, commits: [], more: false });
    if (view.current) view.current.scrollTop = 0;
  };
  return (
    <>
      <div class="history-list" hidden={!!commit}>
        {graph && <Filters value={filters} onChange={change} branches={list?.branches ?? []} authors={authors}
          count={list ? t.commitCount(list.commits.length, list.more) : ""} />}
        <div class="scroll" data-scroll="history" ref={view}>
          {prefix && <p class="muted prefix">{t.prefix(prefix)}</p>}
          {error ? <Note title={t.error} detail={error}><Button onClick={() => void read()}>{t.retry}</Button></Note>
            : !list || (!list.commits.length && loading) ? <p class="loading"><Spinner /></p>
            : !list.commits.length ? filtered ? <Note title={t.noMatch} /> : <Note title={t.emptyRepo} detail={t.emptyRepoHint} />
            : <Rows page={list} branch={branch} selected={selected} filtered={filtered} onCommit={hash => {
              setSelected(hash);
              trail.current = [];
              onCommit(hash);
            }} />}
          {list?.more && !error && <Button class="more" disabled={loading} onClick={() => void read(true)}>{t.loadMore}</Button>}
        </div>
      </div>
      {commit && <Detail key={commit} repo={repo} hash={commit} prefix={prefix} onBack={() => onCommit(trail.current.pop())}
        onJump={hash => { trail.current.push(commit); onCommit(hash); }} />}
    </>
  );
}
