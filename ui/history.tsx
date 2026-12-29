import { ArrowLeft } from "lucide-preact";
import { useContext, useEffect, useState } from "preact/hooks";
import type { Commit, CommitDetail, Snapshot } from "../src/messages.ts";
import { failureOf, request } from "./client.ts";
import { FileRow } from "./diff.tsx";
import { ago } from "./i18n.ts";
import { Button, Locale, Note, Spinner, useT } from "./parts.tsx";

function Refs({ refs }: { refs: string[] }) {
  return refs.map(ref => <span key={ref} class="tag">{ref.replace(/^HEAD -> /, "").replace(/^tag: /, "")}</span>);
}

function Meta({ commit }: { commit: Commit }) {
  const locale = useContext(Locale);
  return <span class="meta"><code>{commit.short}</code><span class="author">{commit.author}</span><time dateTime={commit.date} title={new Date(commit.date).toLocaleString(locale)}>{ago(commit.date, locale)}</time></span>;
}

function Detail({ repo, hash, onBack }: { repo: string; hash: string; onBack(): void }) {
  const t = useT();
  const [detail, setDetail] = useState<CommitDetail>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let current = true;
    setDetail(undefined);
    setError(undefined);
    request("commitDetail", { repo, hash }).then(result => {
      if (!current) return;
      setDetail(result);
      setOpen(new Set(!MOBILE && result.files.files.length === 1 ? [result.files.files[0]!.path] : []));
    }, reason => { if (current) setError(failureOf(reason).detail || t.errors.gone!); });
    return () => { current = false; };
  }, [repo, hash]);
  const toggle = (path: string) => {
    const next = new Set(open);
    if (!next.delete(path)) next.add(path);
    setOpen(next);
  };
  return (
    <div class="scroll" data-scroll="commit">
      <div class="back"><Button variant="ghost" onClick={onBack}><ArrowLeft />{t.back}</Button></div>
      {error !== undefined ? <Note title={t.error} detail={error} /> : !detail ? <p class="loading"><Spinner /></p> : (
        <article aria-label={detail.subject}>
          <header class="commit-head">
            <h2>{detail.subject}</h2>
            {detail.body && <pre>{detail.body}</pre>}
            <Meta commit={detail} />
            {detail.merge && <p class="muted">{t.merge}</p>}
          </header>
          <header class="group"><h2>{detail.files.total ? t.files(detail.files.total) : t.noFiles}</h2></header>
          <ul>
            {detail.files.files.map(file => (
              <FileRow key={file.path} file={file} open={open.has(file.path)} source={{ repo, commit: hash, path: file.path, ...(file.from && { from: file.from }) }} onToggle={() => toggle(file.path)} />
            ))}
          </ul>
          {detail.files.total > detail.files.files.length && <p class="muted more-files">{t.moreFiles(detail.files.total - detail.files.files.length)}</p>}
        </article>
      )}
    </div>
  );
}

export function HistoryView({ snapshot, commit, onCommit }: { snapshot: Snapshot; commit: string | undefined; onCommit(hash: string | undefined): void }) {
  const t = useT();
  const [list, setList] = useState<{ commits: Commit[]; more: boolean }>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const { repo, branch, head, upstream, ahead, behind, prefix } = snapshot;
  useEffect(() => {
    let current = true;
    request("log", { repo, skip: 0 }).then(first => {
      if (!current) return;
      setError(undefined);
      // 新提交接在前面，已经加载的旧提交保留，滚动位置不变。
      setList(old => {
        const at = old?.commits.findIndex(item => item.hash === first.commits.at(-1)?.hash) ?? -1;
        return at < 0 ? first : { commits: [...first.commits, ...old!.commits.slice(at + 1)], more: old!.more };
      });
    }, reason => { if (current) setError(failureOf(reason).detail); });
    return () => { current = false; };
  }, [repo, branch, head, upstream, ahead, behind]);
  const more = () => {
    setLoading(true);
    request("log", { repo, skip: list!.commits.length }).then(
      next => setList(old => ({ commits: [...old!.commits, ...next.commits.filter(item => !old!.commits.some(({ hash }) => hash === item.hash))], more: next.more })),
      reason => setError(failureOf(reason).detail)).finally(() => setLoading(false));
  };
  return (
    <>
      <div class="scroll" data-scroll="history" hidden={commit !== undefined}>
        {prefix && <p class="muted prefix">{t.prefix(prefix)}</p>}
        {error !== undefined ? <Note title={t.error} detail={error} /> : !list ? <p class="loading"><Spinner /></p>
          : !list.commits.length ? <Note title={t.emptyRepo} detail={t.emptyRepoHint} /> : (
            <ul class="commits" aria-label={t.history}>
              {list.commits.map(item => (
                <li key={item.hash}>
                  <button type="button" onClick={() => onCommit(item.hash)}>
                    <span class="subject">{item.subject}</span>
                    {item.refs.length > 0 && <span class="refs"><Refs refs={item.refs} /></span>}
                    <Meta commit={item} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        {list?.more && <Button class="more" disabled={loading} onClick={more}>{t.loadMore}</Button>}
      </div>
      {commit !== undefined && <Detail repo={repo} hash={commit} onBack={() => onCommit(undefined)} />}
    </>
  );
}
