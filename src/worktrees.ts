import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { join, resolve, win32 } from "node:path";
import { GitError, localConfig, localEnvironment, localGit, redact, run } from "./git.ts";
import type { WorktreeInfo } from "./messages.ts";
import { Repo } from "./repo.ts";
import { validHash } from "./history.ts";

type Tree = Pick<WorktreeInfo, "path" | "id" | "main" | "current" | "branch" | "head" | "bare" | "locked" | "prunable">;
export type Related = { path: string; session: WorktreeInfo["sessions"][number] };

// Windows 的 Git 也输出斜杠路径，比较前统一到本机格式。POSIX 文件名里的反斜杠要原样保留。
export const gitPath = (path: string, platform = process.platform) => platform === "win32" ? win32.normalize(path) : path;

/** -z 保留路径中的空格、引号和换行，空记录分隔工作树。 */
function parse(raw: string, current: string): Tree[] {
  return raw.split("\0\0").filter(Boolean).map((record, index) => {
    const [first, ...fields] = record.split("\0");
    if (!first.startsWith("worktree ")) throw new GitError("gone");
    const path = gitPath(first.slice(9));
    const value = (key: string) => fields.find(field => field.startsWith(key))?.slice(key.length);
    const head = value("HEAD ");
    return { path, id: createHash("sha256").update(path).digest("hex"), main: index === 0, current: path === current,
      branch: value("branch refs/heads/"), head: head && validHash(head) && !/^0+$/.test(head) ? head : undefined,
      bare: fields.includes("bare"), locked: fields.some(field => field === "locked" || field.startsWith("locked ")),
      prunable: fields.some(field => field === "prunable" || field.startsWith("prunable ")) };
  });
}

async function identity(root: string) {
  // 必须是工作树根，拒绝向上发现的另一个仓库。只去掉最后一个换行，保留路径原文。
  const { stdout } = await localGit(root, ["rev-parse", "--show-prefix", "--path-format=absolute", "--git-common-dir"]);
  if (!stdout.startsWith("\n")) throw new GitError("gone");
  return realpath(stdout.slice(1, -1));
}

async function registered(repo: Repo) {
  const [common, { stdout, truncated }] = await Promise.all([
    identity(repo.root), localGit(repo.root, ["worktree", "list", "--porcelain", "-z"]),
  ]);
  if (truncated) throw new GitError("failed");
  const trees = parse(stdout, repo.root);
  if (!trees.some(tree => tree.current)) throw new GitError("gone");
  return { trees, common };
}

async function open(repo: Repo, tree: Tree, common: string) {
  const { path } = tree;
  if (tree.prunable || tree.bare || await realpath(path) !== path ||
    (await lstat(join(path, ".git"))).isSymbolicLink() || await identity(path) !== common) throw new GitError("gone");
  const top = await localGit(path, ["rev-parse", "--show-toplevel"]);
  if (gitPath(top.stdout.slice(0, -1)) !== path) throw new GitError("gone");
  const dir = await localGit(path, ["rev-parse", "--absolute-git-dir"]);
  // 不登记到 scan 的可写仓库列表。即使面板从某个子目录打开，也沿用同一个范围。
  return new Repo(path, dir.stdout.slice(0, -1), repo.prefix);
}

/** 展开和读 diff 时分别重新核对登记与公共目录。只向面板暴露读取方法。 */
export async function openWorktree(repo: Repo, id: string): Promise<Pick<Repo, "changes" | "diff">> {
  const { trees, common } = await registered(repo);
  const tree = trees.find(item => item.id === id);
  if (!tree) throw new GitError("gone");
  return open(repo, tree, common).catch(() => { throw new GitError("gone"); });
}

async function summary(repo: Repo, tree: Tree, common: string, primary: Tree): Promise<WorktreeInfo> {
  const info: WorktreeInfo = { ...tree, path: redact(tree.path), sessions: [] };
  if (tree.prunable || tree.bare) return info;
  const target = await open(repo, tree, common).catch(() => undefined);
  const status = await target?.status(false).catch(() => undefined);
  if (!status) return info;
  info.changes = new Set(Object.values(status.groups).flat().map(file => file.path)).size;
  info.head = status.head ?? undefined;
  info.branch = status.branch ?? undefined;
  if (!info.head) return info;
  if (!info.branch) {
    const refs = await localGit(repo.root, ["for-each-ref", "--count=1", "--format=%(refname)", "--contains=" + info.head,
      "refs/heads", "refs/remotes"]).catch(() => undefined);
    if (refs) info.saved = !!refs.stdout;
  }
  if (!tree.main && primary.head && primary.branch && !primary.prunable && !primary.bare) {
    const { code } = await run("git", [...localConfig, "merge-base", "--is-ancestor", info.head, primary.head],
      { cwd: repo.root, env: localEnvironment });
    if (code === 0 || code === 1) info.compared = { branch: primary.branch, included: code === 0 };
  }
  return info;
}

export async function worktrees(repo: Repo, links?: (paths: Set<string>) => Promise<Related[]>) {
  const { trees, common } = await registered(repo);
  const related = links?.(new Set(trees.filter(t => !t.bare && !t.prunable).map(t => t.path))) ?? [];
  const list: WorktreeInfo[] = [];
  for (let offset = 0; offset < trees.length; offset += 4) {
    list.push(...await Promise.all(trees.slice(offset, offset + 4).map(tree => summary(repo, tree, common, trees[0]!))));
  }
  for (const { path, session } of await related) {
    const index = trees.findIndex(tree => tree.path === resolve(path));
    if (index >= 0 && list[index].changes !== undefined) list[index].sessions.push(session);
  }
  return list.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.main) - Number(a.main));
}
