import { Check, Minus, Plus, Trash2, Undo2 } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { FileEntry, Group, Snapshot } from "../src/messages.ts";
import { FileRow } from "./diff.tsx";
import { fileKey } from "./parse.ts";
import { Button, Dialog, Note, useT } from "./parts.tsx";

export interface ChangesProps {
  snapshot: Snapshot;
  open: ReadonlySet<string>;
  onOpen(open: Set<string>): void;
  draft: string;
  onDraft(text: string): void;
  busy: boolean;
  act(method: "stage" | "unstage", paths: string[]): void;
  discard(group: "unstaged" | "untracked", file: FileEntry): void;
  commit(message: string): void;
}

const ORDER: Group[] = ["conflicts", "staged", "unstaged", "untracked"];

type Doomed = { group: "unstaged" | "untracked"; file: FileEntry };

function DiscardDialog({ group, file, staged, onConfirm, onClose }: Doomed & { staged: boolean; onConfirm(): void; onClose(): void }) {
  const t = useT();
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const [title, confirm, loss] = group === "untracked" ? [t.confirmDelete(name), t.deleteFile, t.loseNew]
    : file.status === "deleted" ? [t.confirmRestore(name), t.restore, t.loseDelete]
    : [t.confirmDiscard(name), t.discard, file.additions || file.deletions ? t.loseEdits(file.additions!, file.deletions!) : t.loseBinary];
  return (
    <Dialog title={title} confirm={confirm} danger={file.status !== "deleted"} onConfirm={onConfirm} onClose={onClose}>
      <p class="path">{file.path}</p>
      <p>{loss}{staged && " " + t.keepStaged}</p>
      {file.status !== "deleted" && <p><strong>{t.noUndo}</strong></p>}
    </Dialog>
  );
}

function CommitBox({ snapshot, draft, onDraft, busy, stale, commit }: Pick<ChangesProps, "snapshot" | "draft" | "onDraft" | "busy" | "commit"> & { stale: boolean }) {
  const t = useT();
  const input = useRef<HTMLTextAreaElement>(null);
  const { groups, operation, outsideStaged } = snapshot;
  const count = groups.staged.total;
  const merging = operation?.kind === "merge";
  const blocked = groups.conflicts.total ? t.needResolve : count + outsideStaged === 0 && !merging ? t.needStage : undefined;
  const ready = !blocked && !busy && !stale && draft.trim() !== "";
  useEffect(() => {
    const { style } = input.current!;
    style.height = "auto";
    style.height = Math.min(input.current!.scrollHeight, 160) + 2 + "px";
  }, [draft]);
  return (
    <div class="commit">
      <textarea
        ref={input} aria-label={t.message} placeholder={t.messagePlaceholder} rows={1} value={draft} readOnly={busy}
        onInput={event => onDraft(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && ready) commit(draft); }}
      />
      {outsideStaged > 0 && <p class="muted">{t.outsideStaged(outsideStaged)}</p>}
      <div class="commit-actions">
        <span class="muted">{blocked}</span>
        <Button variant="primary" disabled={!ready} onClick={() => commit(draft)}>{merging ? t.commitMerge : t.commit(count + outsideStaged)}</Button>
      </div>
    </div>
  );
}

export function Changes({ snapshot, open, onOpen, draft, onDraft, busy, act, discard, commit }: ChangesProps) {
  const t = useT();
  const [doomed, setDoomed] = useState<Doomed>();
  /** 展开的文件正在显示哪一版 diff。 */
  const [seen, setSeen] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const { repo, groups, operation, prefix } = snapshot;
  const shown = ORDER.filter(group => groups[group].total);
  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    onOpen(next);
  };
  /** 展开了，但显示的还不是列表里的这一版。等看到最新内容才能丢弃或提交。 */
  const stale = (group: Group, file: FileEntry) => {
    const key = fileKey(group, file.path);
    return open.has(key) && !file.repository && seen.get(key) !== file.stamp;
  };
  /** 暂存只对提交指针变了的子模块有意义，别的仓库不能暂存进来。 */
  const stageable = (file: FileEntry) => !file.repository && file.submodule?.commits !== false;
  const actions = (group: Group, file: FileEntry) => {
    if (group === "staged") return <Button icon variant="ghost" title={t.unstage} aria-label={`${t.unstage} ${file.path}`} disabled={busy} onClick={() => act("unstage", [file.path])}><Minus /></Button>;
    const label = group === "conflicts" ? t.resolved : t.stage;
    const drop = group === "untracked" ? t.deleteFile : file.status === "deleted" ? t.restore : t.discard;
    return (
      <>
        {file.canDiscard && group !== "conflicts" && (
          <Button icon variant="ghost" title={drop} aria-label={`${drop} ${file.path}`} disabled={busy || stale(group, file)} onClick={() => setDoomed({ group, file })}>{group === "untracked" ? <Trash2 /> : <Undo2 />}</Button>
        )}
        {stageable(file) && <Button icon variant="ghost" title={label} aria-label={`${label} ${file.path}`} disabled={busy} onClick={() => act("stage", [file.path])}>{group === "conflicts" ? <Check /> : <Plus />}</Button>}
      </>
    );
  };
  const all = (group: Group) => {
    if (group === "conflicts") return null;
    const paths = groups[group].files.filter(file => group === "staged" || stageable(file)).map(file => file.path);
    return paths.length > 0 && (
      <Button variant="ghost" aria-label={`${group === "staged" ? t.unstageAll : t.stageAll} ${t.groups[group]}`} disabled={busy} onClick={() => act(group === "staged" ? "unstage" : "stage", paths)}>
        {group === "staged" ? t.unstageAll : t.stageAll}
      </Button>
    );
  };
  // 变基和打补丁由 git 自己提交，这里提交会打乱步骤。
  const committable = operation?.kind !== "rebase" && operation?.kind !== "am";
  return (
    <>
      <div class="scroll" data-scroll="changes">
        {prefix && <p class="muted prefix">{t.prefix(prefix)}</p>}
        {!shown.length && (snapshot.head ? <Note title={t.clean} detail={t.cleanHint} /> : <Note title={t.emptyRepo} detail={t.emptyRepoHint} />)}
        {shown.map(group => (
          <section key={group} aria-label={t.groups[group]}>
            <header class="group">
              <h2 title={t.groupHints[group]}>{t.groups[group]} <span class="total">{groups[group].total}</span></h2>
              <span class="hint">{t.groupHints[group]}</span>
              {all(group)}
            </header>
            <ul>
              {groups[group].files.map(file => {
                const key = fileKey(group, file.path);
                return (
                  <FileRow key={key} file={file} open={open.has(key)} source={{ repo, group, path: file.path }} onToggle={() => toggle(key)} onShown={stamp => setSeen(all => new Map(all).set(key, stamp))}>
                    <span class="file-actions">{actions(group, file)}</span>
                  </FileRow>
                );
              })}
            </ul>
            {groups[group].total > groups[group].files.length && <p class="muted more-files">{t.moreFiles(groups[group].total - groups[group].files.length)}</p>}
          </section>
        ))}
      </div>
      {committable && (shown.length > 0 || operation || snapshot.outsideStaged > 0 || draft) && <CommitBox snapshot={snapshot} draft={draft} onDraft={onDraft} busy={busy} stale={groups.staged.files.some(file => stale("staged", file))} commit={commit} />}
      {doomed && (
        <DiscardDialog
          {...doomed} staged={groups.staged.files.some(file => file.path === doomed.file.path)}
          onConfirm={() => discard(doomed.group, doomed.file)} onClose={() => setDoomed(undefined)}
        />
      )}
    </>
  );
}
