import { readdir, realpath } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { git, GitError, run } from "./git.ts";
import type { RepoInfo } from "./messages.ts";
import { Repo } from "./repo.ts";

/** 从任务目录往下找几层、最多看多少个文件夹、最多列多少个仓库。 */
const DEPTH = 3;
const MAX_FOLDERS = 3000;
const MAX_REPOS = 50;
const PARALLEL = 6;

export interface Found {
  info: RepoInfo;
  /** 读不出来的仓库没有。 */
  repo?: Repo;
}

/** 不同面板打开同一个仓库时共用一个实例，写操作才能排队。 */
const repos = new Map<string, Repo>();
export const openRepos = () => repos.values();

async function open(directory: string): Promise<Repo> {
  const [root, gitDir] = (await git(directory, ["rev-parse", "--show-toplevel", "--absolute-git-dir"])).stdout.trimEnd().split("\n");
  const real = await realpath(root!);
  const prefix = relative(real, directory).split(sep).join("/");
  const key = `${real}\0${prefix}`;
  const repo = repos.get(key) ?? new Repo(real, gitDir!, prefix && prefix + "/");
  repos.set(key, repo);
  return repo;
}

async function count(repo: Repo) {
  const { stdout } = await git(repo.root, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=normal", "--", ...repo.prefix ? [repo.prefix] : []]);
  return stdout.split("\0").filter(Boolean).length;
}

async function describe(id: string, name: string, directory: string): Promise<Found> {
  try {
    const repo = await open(directory);
    const kind = id === "." ? "root" : /[/\\]modules[/\\]/.test(repo.gitDir) ? "submodule" : /[/\\]worktrees[/\\]/.test(repo.gitDir) ? "worktree" : "nested";
    return { info: { id, name: id === "." ? basename(repo.root) : name, kind, changes: await count(repo) }, repo };
  } catch (error) {
    if (!(error instanceof GitError) || error.code === "noGit") throw error;
    return { info: { id, name, kind: id === "." ? "root" : "nested", changes: 0, error: error.detail } };
  }
}

/** 任务目录在某个仓库里，并且没有被那个仓库忽略。 */
async function insideRepository(cwd: string) {
  const root = await run("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (root.code !== 0) return !/not a git repository \(or /.test(root.stderr);
  return (await run("git", ["check-ignore", "-q", "."], { cwd })).code !== 0;
}

async function folders(cwd: string) {
  const found: string[] = [];
  let level = [cwd];
  let seen = 0;
  for (let depth = 0; depth <= DEPTH; depth++) {
    const next: string[] = [];
    for (const directory of level) {
      if (++seen > MAX_FOLDERS || found.length >= MAX_REPOS) return { found, limited: true };
      // 没有权限读取的文件夹里也打不开仓库。
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      if (directory !== cwd && entries.some(entry => entry.name === ".git")) found.push(directory);
      for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") next.push(join(directory, entry.name));
      }
    }
    level = next;
  }
  return { found, limited: false };
}

/** 列出任务目录所在的仓库和下面的独立仓库，有改动的在前。 */
export async function scan(cwd: string): Promise<{ repos: Found[]; limited: boolean }> {
  const root = await realpath(cwd);
  const [here, { found, limited }] = await Promise.all([insideRepository(root), folders(root)]);
  const targets = [...here ? [root] : [], ...found];
  const result: Found[] = [];
  for (let at = 0; at < targets.length; at += PARALLEL) {
    result.push(...await Promise.all(targets.slice(at, at + PARALLEL).map(directory => {
      const id = relative(root, directory).split(sep).join("/") || ".";
      return describe(id, id, directory);
    })));
  }
  return { repos: result.sort((a, b) => Number(b.info.changes > 0) - Number(a.info.changes > 0)), limited };
}
