import { ArrowLeft, Check, ChevronRight, GitBranch, GitCommitHorizontal, LockKeyhole, MessageSquare } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import type { Group, Snapshot, WorktreeInfo } from "../src/messages.ts";
import { failureOf, request } from "./client.ts";
import { FileRow } from "./diff.tsx";
import { fileKey } from "./parse.ts";
import { Button, Note, Spinner, useT } from "./parts.tsx";
import "./worktrees.css";

function Summary({ tree, detail }: { tree: WorktreeInfo; detail?: boolean }) {
  const t = useT();
  const { branch, main, current, locked, path, changes, compared, saved } = tree;
  const label = tree.bare ? t.treeBare : tree.prunable ? t.treeMissing : changes === undefined ? t.treeUnavailable
    : changes > 0 ? t.treeChanges(changes) : t.treeClean;
  return (
    <span class="tree-summary">
      <span class="tree-title">
        {branch ? <GitBranch /> : <GitCommitHorizontal />}
        <strong title={branch}>{branch ?? (tree.bare ? t.treeBare : t.treeDetached)}</strong>
        {current && <span class="tag tree-current">{t.treeCurrent}</span>}
        {main && <span class="tag">{t.treeMain}</span>}
        {locked && <span class="tree-lock"><LockKeyhole />{t.treeLocked}</span>}
      </span>
      <span class="tree-path" title={path}><bdi>{path}</bdi></span>
      <span class="tree-status">
        {!tree.bare && <span class={changes === undefined ? "pending" : changes > 0 ? "tree-count" : ""}>
          {changes === 0 && <Check />}{label}
        </span>}
        {saved !== undefined && !compared?.included && <span class={saved ? "" : "pending"}>{saved ? t.treeSaved : t.treeUnsaved}</span>}
        {compared && saved !== false && <span>{compared.included ? t.treeIncluded(compared.branch) : t.treeAhead(compared.branch)}</span>}
        {!detail && tree.sessions.length > 0 && <span><MessageSquare />{tree.sessions.length}</span>}
        {!detail && tree.sessions.some(s => s.active) && <span class="tree-active">{t.treeActive}</span>}
      </span>
    </span>
  );
}

function Related({ tree }: { tree: WorktreeInfo }) {
  const t = useT();
  if (!tree.sessions.length) return null;
  return (
    <section class="tree-chats">
      <h2>{t.treeRelated}</h2>
      {tree.sessions.map(session => {
        const name = session.title || (session.current ? t.treeThisChat : t.treeTask);
        const content = <>
          <MessageSquare /><span class="name">{name}</span>
          {session.current && session.title && <span class="tag">{t.treeThisChat}</span>}
          {session.active && <span class="tree-active">{t.treeActive}</span>}
        </>;
        return session.current ? <p key={session.id} title={name}>{content}</p> : (
          <button type="button" key={session.id} title={name}
            onClick={() => window.tenonPanel.open({ type: "session", sessionId: session.id })}>
            {content}<ChevronRight />
          </button>
        );
      })}
    </section>
  );
}

function Changes({ tree, repo }: { tree: WorktreeInfo; repo: string }) {
  const t = useT();
  const [data, setData] = useState<Snapshot["groups"]>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState("");
  useEffect(() => {
    let current = true;
    setError(undefined);
    if (tree.changes === undefined) return;
    request("worktreeChanges", { repo, tree: tree.id }).then(groups => {
      if (current) setData(groups);
    }, reason => {
      if (current) setError(failureOf(reason).detail || t.treeUnavailable);
    });
    return () => { current = false; };
  }, [repo, tree]);
  if (tree.changes === undefined) return null;
  if (error) return <Note title={t.treeUnavailable} detail={error} />;
  if (!data) return <p class="loading"><Spinner /></p>;
  const groups: Group[] = ["conflicts", "staged", "unstaged", "untracked"];
  if (!groups.some(group => data[group].total)) return <p class="tree-empty muted">{t.clean}</p>;
  return <>
    {groups.map(group => {
      const { total, files } = data[group];
      if (!total) return null;
      return (
        <section key={group} aria-label={t.groups[group]}>
          <header class="group"><h2>{t.groups[group]} <span class="total">{total}</span></h2></header>
          <ul>{files.map(file => {
            const key = fileKey(group, file.path);
            return <FileRow file={file} key={key} open={open === key} onToggle={() => setOpen(open === key ? "" : key)}
              source={{ repo, tree: tree.id, group, path: file.path }} />;
          })}</ul>
          {total > files.length && <p class="muted more-files">{t.moreFiles(total - files.length)}</p>}
        </section>
      );
    })}
  </>;
}

export function Worktrees({ snapshot, revision }: { snapshot: Snapshot; revision: number }) {
  const t = useT();
  const { repo, prefix, head, branch } = snapshot;
  const [items, setItems] = useState<WorktreeInfo[]>();
  const [selected, setSelected] = useState<string>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    let current = true;
    setFailure(undefined);
    request("worktrees", { repo }).then(list => {
      if (!current) return;
      setItems(list);
      setSelected(id => list.some(tree => tree.id === id) ? id : undefined);
    }, reason => { if (current) setFailure(failureOf(reason).detail || t.treeUnavailable); });
    return () => { current = false; };
  }, [repo, revision, branch, head]);
  const tree = items?.find(item => item.id === selected);
  if (failure) return <Note title={t.repoFailed} detail={failure} />;
  if (!items) return <p class="loading"><Spinner /></p>;
  return (
    <>
      <div class="scroll" data-scroll="worktrees" hidden={!!tree}>
        {prefix && <p class="muted prefix">{t.prefix(prefix)}</p>}
        <ul class="tree-list" aria-label={t.worktrees}>
          {items.map(item => (
            <li key={item.id}><button type="button" onClick={() => setSelected(item.id)}>
              <Summary tree={item} /><ChevronRight />
            </button></li>
          ))}
        </ul>
        <p class="tree-note muted">{t.treeScope}</p>
      </div>
      {tree && <div class="scroll" data-scroll="worktree">
        <div class="back"><Button variant="ghost" onClick={() => setSelected(undefined)}><ArrowLeft />{t.back}</Button></div>
        <div class="tree-info">
          <Summary tree={tree} detail />
          {tree.head && <code>{tree.head}</code>}
          {prefix && <p class="muted">{t.prefix(prefix)}</p>}
        </div>
        <Related tree={tree} />
        <Changes key={tree.id} repo={repo} tree={tree} />
        <p class="tree-note muted">{t.treeScope}</p>
      </div>}
    </>
  );
}
