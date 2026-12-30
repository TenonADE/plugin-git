import { ArrowLeft, Check, ChevronDown, ChevronRight, Copy, Folder, FolderOpen, FolderTree, List, ListCollapse } from "lucide-preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CommitDetail, FileEntry } from "../src/messages.ts";
import { failureOf, request } from "./client.ts";
import { Count, FileRow } from "./diff.tsx";
import { branchName } from "./filters.tsx";
import { fileTree, type Directory } from "./graph.ts";
import { ago } from "./i18n.ts";
import { Button, Locale, Note, Spinner, useT } from "./parts.tsx";

export function Avatar({ author }: { author: string }) {
  const hue = [...author].reduce((n, ch) => (n * 31 + ch.codePointAt(0)!) % 360, 0);
  return <span aria-hidden="true" class="log-avatar" style={{ backgroundColor: "hsl(" + hue + " 58% 79%)" }}>{[...author][0]?.toUpperCase()}</span>;
}

function CommitId({ hash }: { hash: string }) {
  const t = useT();
  const id = useRef<HTMLElement>(null);
  const [result, setResult] = useState<"copied" | "selected">();
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 2200);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(hash);
      setResult("copied");
    } catch {
      if (!id.current) return;
      // WebView 没有剪贴板权限时只选中完整 ID，仍可通过系统菜单复制。
      window.getSelection()?.selectAllChildren(id.current);
      setResult(document.execCommand("copy") ? "copied" : "selected");
    }
  };
  return (
    <div class="commit-value">
      <code ref={id}>{hash}</code>
      <Button variant="ghost" icon title={t.copyId} aria-label={t.copyId} onClick={copy}>{result === "copied" ? <Check /> : <Copy />}</Button>
      {result && <span role="status">{result === "copied" ? t.copiedId : t.selectId}</span>}
    </div>
  );
}

function CommitFiles({ repo, detail, prefix }: { repo: string; detail: CommitDetail; prefix: string }) {
  const t = useT();
  const { files, total } = detail.files;
  const { root, paths } = useMemo(() => fileTree(files, prefix), [files, prefix]);
  const [flat, setFlat] = useState(false);
  const [folded, setFolded] = useState(new Set<string>());
  const [open, setOpen] = useState(new Set(!MOBILE && files.length === 1 ? [files[0]!.path] : []));
  const toggle = (values: Set<string>, path: string) => {
    const next = new Set(values);
    if (!next.delete(path)) next.add(path);
    return next;
  };
  const renderFile = (file: FileEntry, depth = 0) => (
    <FileRow key={file.path} file={file} depth={flat ? undefined : depth} open={open.has(file.path)}
      source={{ repo, commit: detail.hash, path: file.path, ...(file.from && { from: file.from }) }}
      onToggle={() => setOpen(toggle(open, file.path))} />
  );
  const renderDirectory = (node: Directory, depth: number) => (
    <ul>
      {[...node.folders].map(([name, child]) => {
        const closed = folded.has(child.path);
        return <li key={child.path}>
          <button type="button" class="folder-row" style={{ "--level": depth }} aria-expanded={!closed} title={child.path}
            onClick={() => setFolded(toggle(folded, child.path))}>
            {closed ? <><ChevronRight /><Folder /></> : <><ChevronDown /><FolderOpen /></>}<span class="name">{name}</span>
          </button>
          {!closed && renderDirectory(child, depth + 1)}
        </li>;
      })}
      {node.files.map(file => renderFile(file, depth))}
    </ul>
  );
  const collapse = folded.size ? t.expand : t.collapse;
  const layout = flat ? t.asTree : t.asList;
  return (
    <>
      <header class="group commit-stats">
        <h2>{total ? t.files(total) : t.noFiles}</h2><Count additions={detail.additions} deletions={detail.deletions} />
        {paths.length > 0 && <div>
          {!flat && <Button variant="ghost" icon title={collapse} aria-label={collapse}
            onClick={() => setFolded(new Set(folded.size ? [] : paths))}><ListCollapse /></Button>}
          <Button variant="ghost" icon title={layout} aria-label={layout} onClick={() => setFlat(!flat)}>
            {flat ? <FolderTree /> : <List />}
          </Button>
        </div>}
      </header>
      {flat ? <ul>{files.map(file => renderFile(file))}</ul> : renderDirectory(root, 0)}
      {total > files.length && <p class="muted more-files">{t.moreFiles(total - files.length)}</p>}
    </>
  );
}

export function Detail({ repo, hash, prefix, onJump, onBack }: {
  repo: string; hash: string; prefix: string; onJump(id: string): void; onBack(): void;
}) {
  const t = useT();
  const locale = useContext(Locale);
  const [detail, setDetail] = useState<CommitDetail>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    request("commitDetail", { repo, hash }).then(result => {
      if (current) setDetail(result);
    }, reason => { if (current) setError(failureOf(reason).detail || t.errors.gone!); });
    return () => { current = false; };
  }, [repo, hash]);
  const links = (label: string, ids?: string[]) => ids && ids.length > 0 && <>
    <dt>{label}</dt><dd>{ids.map(id => (
      <button class="commit-link" type="button" key={id} onClick={() => onJump(id)}><code>{id}</code></button>
    ))}</dd>
  </>;
  return (
    <div class="scroll" data-scroll="commit">
      <div class="back"><Button variant="ghost" onClick={onBack}><ArrowLeft />{t.back}</Button></div>
      {error ? <Note title={t.error} detail={error} /> : !detail ? <p class="loading"><Spinner /></p> : (
        <article aria-label={detail.subject}>
          <header class="commit-head">
            <h2>{detail.subject}</h2>
            {detail.body && <pre>{detail.body}</pre>}
            <p class="commit-author"><Avatar author={detail.author} />{detail.author}<span>{detail.email}</span></p>
            <time dateTime={detail.date}>{new Date(detail.date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })} · {ago(detail.date, locale)}</time>
            <dl>
              <dt>{t.commitId}</dt><dd><CommitId hash={hash} /></dd>
              {links(t.parents, detail.parents)}
              {links(t.children, detail.children)}
              {!!detail.branches?.length && <>
                <dt>{t.contains}</dt><dd class="branch-list">{detail.branches.map(name => <span key={name}>{branchName(name)}</span>)}</dd>
              </>}
            </dl>
            {detail.merge && <p class="muted">{t.merge}</p>}
          </header>
          <CommitFiles repo={repo} detail={detail} prefix={prefix} />
        </article>
      )}
    </div>
  );
}
