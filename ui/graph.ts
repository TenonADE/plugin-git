import type { Commit, FileEntry } from "../src/messages.ts";

type Lane = { id: string; color: number };
export type GraphLine = { from: number; to: number; color: number };
export interface GraphRow {
  column: number;
  color: number;
  incoming: boolean;
  through: GraphLine[];
  parents: GraphLine[];
}

/** 轨道存下一次要遇到的提交。首父延续颜色，其他父各开一轨，遇到已在等待的父提交时汇合。 */
export function graphRows(commits: Commit[], more: boolean) {
  const lanes: (Lane | undefined)[] = [];
  const visible = new Set(commits.map(c => c.hash));
  let colors = 0;
  let width = 1;
  const free = () => {
    const at = lanes.indexOf(undefined);
    return at < 0 ? lanes.length : at;
  };
  const rows = commits.map(commit => {
    const index = lanes.findIndex(lane => lane?.id === commit.hash);
    const column = index < 0 ? free() : index;
    const color = lanes[column]?.color ?? colors++;
    lanes[column] = undefined;
    const through: GraphLine[] = [];
    lanes.forEach((lane, i) => { if (lane) through.push({ from: i, to: i, color: lane.color }); });
    const parents: GraphLine[] = [];
    for (const [i, id] of (commit.parents ?? []).entries()) {
      // 搜索时中间提交可能被隐藏，不连到不相干的结果上。
      if (!visible.has(id) && !more) continue;
      const existing = lanes.findIndex(lane => lane?.id === id);
      // 右侧支线先走到了共同祖先。把它接回左边的首父轨道，避免每次合并主线都向右移。
      if (i === 0 && existing > column && index >= 0) {
        through.find(line => line.from === existing)!.to = column;
        lanes[existing] = undefined;
        lanes[column] = { id, color };
        parents.push({ from: column, to: column, color });
        continue;
      }
      const to = existing >= 0 ? existing : i === 0 ? column : free();
      const next = lanes[to] ??= { id, color: i === 0 ? color : colors++ };
      parents.push({ from: column, to, color: i === 0 ? color : next.color });
    }
    width = Math.max(width, lanes.length);
    return { column, color, incoming: index >= 0, through, parents };
  });
  return { rows, width };
}

export interface Directory {
  path: string;
  folders: Map<string, Directory>;
  files: FileEntry[];
}

export function fileTree(files: FileEntry[], prefix: string) {
  const root: Directory = { path: prefix, folders: new Map(), files: [] };
  const paths: string[] = [];
  for (const file of files) {
    let node = root;
    const parts = file.path.slice(prefix.length).split("/");
    for (const part of parts.slice(0, -1)) {
      let child = node.folders.get(part);
      if (!child) {
        child = { path: node.path + part + "/", folders: new Map(), files: [] };
        paths.push(child.path);
        node.folders.set(part, child);
      }
      node = child;
    }
    node.files.push(file);
  }
  return { root, paths };
}
