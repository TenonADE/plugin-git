// 解析一个文件的统一格式 diff。
import type { FileList, Group } from "../src/messages.ts";

export interface Line {
  kind: "context" | "add" | "delete";
  text: string;
  /** 新增和未改的行用新行号，删除的行用旧行号。 */
  number: number;
}
export interface Hunk {
  /** 所在的函数或段落，git 从代码里猜的。 */
  heading: string;
  start: number;
  lines: Line[];
}
export interface Patch {
  hunks: Hunk[];
  lines: number;
  binary: boolean;
  /** 只改了权限时的新旧值。 */
  mode?: [string, string];
}

export function parsePatch(text: string): Patch {
  const patch: Patch = { hunks: [], lines: 0, binary: false };
  let hunk: Hunk | undefined;
  let [oldLeft, newLeft, oldAt, newAt] = [0, 0, 0, 0];
  let oldMode = "";
  for (const raw of text.split("\n")) {
    // 按 @@ 里写的行数判断段落结束，内容本身以 --- 或 @@ 开头也不会认错。
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const line = raw.slice(1).replace(/\r$/, "");
      if (raw[0] === "+") {
        hunk.lines.push({ kind: "add", text: line, number: newAt++ });
        newLeft--;
      } else if (raw[0] === "-") {
        hunk.lines.push({ kind: "delete", text: line, number: oldAt++ });
        oldLeft--;
      } else if (raw[0] === " ") {
        hunk.lines.push({ kind: "context", text: line, number: newAt++ });
        oldAt++;
        oldLeft--;
        newLeft--;
      } else continue;
      patch.lines++;
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(raw);
    if (header) {
      oldAt = Number(header[1]);
      newAt = Number(header[3]);
      oldLeft = Number(header[2] ?? 1);
      newLeft = Number(header[4] ?? 1);
      hunk = { heading: header[5]!, start: newAt, lines: [] };
      patch.hunks.push(hunk);
    } else if (raw.startsWith("Binary files ")) patch.binary = true;
    else if (raw.startsWith("old mode ")) oldMode = raw.slice(9);
    else if (raw.startsWith("new mode ")) patch.mode = [oldMode, raw.slice(9)];
  }
  return patch;
}

/** 只留前 limit 行，按段落切开。 */
export function firstLines(hunks: Hunk[], limit: number): Hunk[] {
  const shown: Hunk[] = [];
  for (const hunk of hunks) {
    if (limit <= 0) break;
    shown.push(hunk.lines.length > limit ? { ...hunk, lines: hunk.lines.slice(0, limit) } : hunk);
    limit -= hunk.lines.length;
  }
  return shown;
}

export const fileKey = (group: Group, path: string) => `${group}:${path}`;

/** 展开的文件被暂存或取消暂存后，跟到新的分组里继续展开。 */
export function followOpen(open: ReadonlySet<string>, groups: Record<Group, FileList>): Set<string> {
  const names = Object.keys(groups) as Group[];
  const has = (group: Group, path: string) => groups[group].files.some(file => file.path === path);
  return new Set([...open].flatMap(key => {
    const at = key.indexOf(":");
    const [group, path] = [key.slice(0, at) as Group, key.slice(at + 1)];
    if (has(group, path)) return [key];
    const moved = names.find(name => has(name, path));
    return moved ? [fileKey(moved, path)] : [];
  }));
}
