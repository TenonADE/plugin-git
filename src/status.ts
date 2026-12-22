import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { FileEntry, FileStatus, Group } from "./messages.ts";

export interface Status {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  groups: Record<Group, FileEntry[]>;
}

const STATUS: Record<string, FileStatus> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", T: "type" };

/** 按空格取前 count 段，其余原样是路径。 */
function split(record: string, count: number): [string[], string] {
  const parts = record.split(" ");
  return [parts.slice(0, count), parts.slice(count).join(" ")];
}

/** 解析 git status --porcelain=v2 --branch -z。 */
export function parseStatus(raw: string): Status {
  const status: Status = {
    branch: null, head: null, upstream: null, upstreamGone: false, ahead: 0, behind: 0,
    groups: { conflicts: [], staged: [], unstaged: [], untracked: [] },
  };
  const { conflicts, staged, unstaged, untracked } = status.groups;
  let counted = false;
  const records = raw.split("\0");
  for (let at = 0; at < records.length; at++) {
    const record = records[at]!;
    if (record.startsWith("# ")) {
      const [[, key], value] = split(record, 2);
      if (key === "branch.oid") status.head = value === "(initial)" ? null : value;
      else if (key === "branch.head") status.branch = value === "(detached)" ? null : value;
      else if (key === "branch.upstream") status.upstream = value;
      else if (key === "branch.ab") {
        const [ahead, behind] = value.split(" ").map(Number);
        status.ahead = ahead!;
        status.behind = -behind!;
        counted = true;
      }
    } else if (record.startsWith("1 ") || record.startsWith("2 ")) {
      const renamed = record.startsWith("2 ");
      const [[, xy, sub, headMode, indexMode, , headHash, indexHash], path] = split(record, renamed ? 9 : 8);
      const from = renamed ? records[++at] : undefined;
      const [index, tree] = [xy![0]!, xy![1]!];
      const submodule = sub!.startsWith("S") ? { commits: sub![1] === "C", dirty: sub![2] === "M" || sub![3] === "U" } : undefined;
      if (index !== ".") {
        staged.push({
          path, status: STATUS[index]!, stamp: `${headHash}:${indexHash}:${indexMode}`, canDiscard: false,
          ...(index === "R" || index === "C" ? { from } : {}), ...(submodule && { submodule: { commits: true, dirty: false } }),
        });
      }
      if (tree !== ".") {
        unstaged.push({
          path, status: STATUS[tree]!, stamp: `${indexHash}:${sub}`, submodule,
          ...(tree === "R" || tree === "C" ? { from } : {}),
          // git add -N 登记的新文件在暂存区是空的，恢复它等于清空文件。
          canDiscard: !submodule && (tree === "M" || tree === "D" || tree === "T") && !(headMode === "000000" && indexMode === "000000"),
        });
      }
    } else if (record.startsWith("u ")) {
      const [fields, path] = split(record, 10);
      conflicts.push({ path, status: "conflict", stamp: fields.slice(7).join(":"), canDiscard: false });
    } else if (record.startsWith("? ")) {
      const path = record.slice(2);
      const repository = path.endsWith("/");
      untracked.push({ path, status: "untracked", stamp: "", canDiscard: !repository, ...(repository && { repository }) });
    }
  }
  status.upstreamGone = status.upstream !== null && status.head !== null && !counted;
  return status;
}

/** 解析 --numstat -z，二进制文件没有行数。 */
export function parseNumstat(raw: string) {
  const counts = new Map<string, { additions: number; deletions: number }>();
  const records = raw.split("\0");
  for (let at = 0; at < records.length; at++) {
    const match = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(records[at]!);
    if (!match) continue;
    // 改名时路径为空，后面跟着旧路径和新路径。
    const path = match[3] || records[at += 2]!;
    if (match[1] !== "-") counts.set(path, { additions: Number(match[1]), deletions: Number(match[2]) });
  }
  return counts;
}

/** 解析 --name-status -z。 */
export function parseNameStatus(raw: string): FileEntry[] {
  const records = raw.split("\0");
  const files: FileEntry[] = [];
  for (let at = 0; at + 1 < records.length;) {
    const letter = records[at++]![0]!;
    const from = letter === "R" || letter === "C" ? records[at++] : undefined;
    files.push({ path: records[at++]!, status: STATUS[letter] ?? "modified", stamp: "", canDiscard: false, ...(from !== undefined && { from }) });
  }
  return files;
}

/** 工作区里的文件用修改时间和大小区分内容，git status 本身看不出同一个文件又改了一次。 */
export async function stampFiles(root: string, files: FileEntry[]) {
  await Promise.all(files.map(async file => {
    const info = await lstat(join(root, file.path)).catch(() => undefined);
    file.stamp += info ? `:${info.mtimeMs}:${info.size}:${info.mode}` : ":gone";
  }));
}
