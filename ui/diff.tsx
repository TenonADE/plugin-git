import type { ComponentChildren } from "preact";
import { memo } from "preact/compat";
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import type { Diff as DiffData, FileEntry, Requests } from "../src/messages.ts";
import { MobileDiff } from "./mobile-diff.tsx";
import { failureOf, request } from "./client.ts";
import { highlight, languageOf, type Tokens } from "./highlight.ts";
import { firstLines, parsePatch, type Line } from "./parse.ts";
import { Button, Spinner, useT } from "./parts.tsx";

/** 先显示这么多行，其余点开再看。 */
const FOLD = 300;
const MORE = 2000;

const SIGN = { context: " ", add: "+", delete: "-" };

const Row = memo(({ line, tokens }: { line: Line; tokens: Tokens[number] | undefined }) => (
  <div class={"line " + line.kind}>
    <span class="number">{line.number}</span>
    <span class="sign">{SIGN[line.kind]}</span>
    <code>{tokens?.length ? tokens.map(token => <span class="token" style={token.htmlStyle as Record<string, string>}>{token.content}</span>) : line.text || "\n"}</code>
  </div>
));

function Content({ data, path }: { data: DiffData; path: string }) {
  const t = useT();
  const [limit, setLimit] = useState(FOLD);
  const [colors, setColors] = useState<{ hunks: unknown; tokens: Tokens[] }>();
  const patch = useMemo(() => parsePatch(data.patch), [data.patch]);
  const hunks = useMemo(() => firstLines(patch.hunks, limit), [patch, limit]);
  useEffect(() => {
    const language = languageOf(path);
    if (!language || !hunks.length) return;
    let current = true;
    // 高亮失败时保留纯文本。
    highlight(hunks, language).then(tokens => { if (current) setColors({ hunks, tokens }); }, error => console.error(error));
    return () => { current = false; };
  }, [hunks, path]);
  const tokens = colors?.hunks === hunks ? colors.tokens : undefined;
  if (patch.binary) return <p class="diff-note">{t.binary}</p>;
  return (
    <>
      {patch.mode && <p class="diff-note">{t.mode(...patch.mode)}</p>}
      {!patch.mode && !hunks.length && <p class="diff-note">{t.noDiff}</p>}
      {hunks.map((hunk, at) => (
        <div key={at} class="hunk">
          {(at > 0 || hunk.start > 1) && <div class="hunk-heading">⋯ {hunk.heading}</div>}
          {hunk.lines.map((line, index) => <Row key={index} line={line} tokens={tokens?.[at]?.[index]} />)}
        </div>
      ))}
      {patch.lines > limit && (
        <Button class="more" onClick={() => setLimit(limit + MORE)}>{t.showMore(Math.min(MORE, patch.lines - limit))}</Button>
      )}
      {data.truncated && patch.lines <= limit && <p class="diff-note">{t.tooLarge}</p>}
    </>
  );
}

type Source = Requests["diff"][0] | Requests["worktreeDiff"][0];

/** stamp 变化时重新读取，新内容到达前继续显示旧的，避免闪动和跳动。onShown 报告正在显示的是哪一版。 */
export function Diff({ source, stamp, onShown }: { source: Source; stamp: string; onShown?(stamp: string | undefined): void }) {
  const t = useT();
  const [data, setData] = useState<DiffData>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    const diff = "tree" in source ? request("worktreeDiff", source) : request("diff", source);
    diff.then(
      result => {
        if (!current) return;
        setError(undefined);
        setData(result);
      },
      reason => {
        // 文件刚被处理掉，下一次刷新会从列表里消失。
        const { code, detail } = failureOf(reason);
        if (current && (MOBILE || "tree" in source || "commit" in source)) setError(detail || t.errors[code] || t.error);
        else if (current && code !== "gone") setError(detail);
      });
    return () => { current = false; };
  }, [JSON.stringify(source), stamp]);
  useLayoutEffect(() => {
    onShown?.(data?.stamp);
    return () => onShown?.(undefined);
  }, [data?.stamp]);
  return (
    <div class="diff">
      {error !== undefined ? <pre class="diff-note">{error}</pre> : data ? <Content data={data} path={source.path} /> : <p class="diff-note"><Spinner /></p>}
    </div>
  );
}

export function Count({ additions, deletions }: { additions?: number; deletions?: number }) {
  if (additions === undefined || deletions === undefined) return null;
  return <span class="count">{additions > 0 && <span class="plus">+{additions}</span>}{deletions > 0 && <span class="minus">−{deletions}</span>}</span>;
}

/** 一个文件：点开后在下面显示 diff。 */
export function FileRow({ file, open, source, depth, onToggle, onShown, children }: {
  file: FileEntry; open: boolean; source: Source; depth?: number; onToggle(): void; onShown?(stamp: string | undefined): void; children?: ComponentChildren;
}) {
  const t = useT();
  const path = file.path.replace(/\/$/, "");
  const at = path.lastIndexOf("/") + 1;
  const { submodule, repository, from } = file;
  const status = submodule ? t.submodule : t.status[file.status];
  const content = open && (repository ? <p class="diff-note">{t.otherRepo}</p> : (
    <>
      {from && <p class="diff-note">{from} → {path}</p>}
      {submodule?.dirty && <p class="diff-note">{t.submoduleDirty}</p>}
      <Diff source={source} stamp={file.stamp} onShown={onShown} />
    </>
  ));
  return (
    <li class="file" data-path={file.path}>
      <div class={"file-row" + (open ? " open" : "")}>
        <button type="button" class={"file-name" + (depth === undefined ? "" : " tree-file")} style={{ "--level": depth }}
          aria-expanded={open} title={from ? `${from} → ${path}` : path} onClick={onToggle}>
          <span class={"dot " + file.status} aria-hidden="true" />
          <span class="name">{path.slice(at)}</span>
          {depth === undefined && at > 0 && <span class="folder"><bdi>{path.slice(0, at - 1)}</bdi></span>}
          {status && <span class="tag">{status}</span>}
          <Count {...file} />
        </button>
        {children}
      </div>
      {MOBILE && open ? <MobileDiff path={path} status={status} onBack={onToggle}>{content}</MobileDiff> : content}
    </li>
  );
}
