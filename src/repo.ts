import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, readlink, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { git, GitError, localConfig, localEnvironment, localGit, reason, redact, run } from "./git.ts";
import { relations, validHash } from "./history.ts";
import type { Branches, Commit, CommitDetail, Diff, FileEntry, FileList, Group, Op, OpKind, Operation, PushPlan, Snapshot } from "./messages.ts";
import { parseNameStatus, parseNumstat, parseStatus, stampFiles, type Status } from "./status.ts";

/** 每组最多列出的文件数和单个 diff 最多读取的大小。 */
const MAX_FILES = 1000;
const MAX_DIFF = 2 * 1024 * 1024;
const LOG_PAGE = 50;
const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "-M"];

export function inside(root: string, path: string) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

const cap = (files: FileEntry[]): FileList => ({ files: files.slice(0, MAX_FILES), total: files.length });
const fileLists = (groups: Status["groups"]) =>
  ({ conflicts: cap(groups.conflicts), staged: cap(groups.staged), unstaged: cap(groups.unstaged), untracked: cap(groups.untracked) });
const lines = (text: string) => text.split("\n").filter(Boolean);

const readNumber = async (path: string) => Number(await readFile(path, "utf8").catch(() => "")) || undefined;

/** 正在进行、还没结束的合并或变基。 */
async function readOperation(gitDir: string): Promise<Operation | null> {
  const at = (name: string) => join(gitDir, name);
  const branch = async (name: string) => (await readFile(at(name), "utf8").catch(() => "")).trim().replace(/^refs\/heads\//, "") || undefined;
  const message = async () => (await readFile(at("MERGE_MSG"), "utf8").catch(() => "")).split("\n").filter(line => !line.startsWith("#")).join("\n").trim() || undefined;
  if (existsSync(at("rebase-merge"))) {
    return { kind: "rebase", branch: await branch("rebase-merge/head-name"),
      step: await readNumber(at("rebase-merge/msgnum")), total: await readNumber(at("rebase-merge/end")) };
  }
  if (existsSync(at("rebase-apply"))) {
    return { kind: existsSync(at("rebase-apply/applying")) ? "am" : "rebase", branch: await branch("rebase-apply/head-name"),
      step: await readNumber(at("rebase-apply/next")), total: await readNumber(at("rebase-apply/last")) };
  }
  if (existsSync(at("MERGE_HEAD"))) return { kind: "merge", message: await message() };
  if (existsSync(at("CHERRY_PICK_HEAD"))) return { kind: "cherry-pick", message: await message() };
  if (existsSync(at("REVERT_HEAD"))) return { kind: "revert", message: await message() };
  if (existsSync(at("BISECT_LOG"))) return { kind: "bisect" };
  return null;
}

const COMMIT_FORMAT = "--format=%H%x1f%h%x1f%an%x1f%cI%x1f%D%x1f%P%x1f%ae%x1f%s%x1f%b";

function parseCommit(record: string) {
  const [hash, short, author, date, refs, parentList, email, subject, ...body] = redact(record).split("\x1f");
  const parents = parentList ? parentList.split(" ") : [];
  const commit: Commit = { hash: hash!, short, author: author!, date: date!, refs: refs ? refs.split(", ") : [], subject: subject!, parents };
  return { commit, parents, email, body: body.join("\x1f").trim() };
}

/** 一个仓库的工作目录。面板之间共用同一个实例，写操作依次执行。 */
export class Repo {
  readonly root: string;
  readonly gitDir: string;
  /** 任务目录在仓库里的位置，末尾带 /。任务目录就是仓库或包含仓库时为空。 */
  readonly prefix: string;
  op: Op | null = null;
  private static nextOp = 0;
  private abort?: AbortController;
  private queue: Promise<unknown> = Promise.resolve();
  private numstat?: { key: string; counts: Record<"staged" | "unstaged", ReturnType<typeof parseNumstat>> };

  constructor(root: string, gitDir: string, prefix: string) {
    this.root = root;
    this.gitDir = gitDir;
    this.prefix = prefix;
  }

  private get scope() {
    return this.prefix ? ["--", this.prefix] : ["--"];
  }

  private git(args: string[], options?: Parameters<typeof git>[2]) {
    return git(this.root, args, options);
  }

  private async config(name: string) {
    return (await run("git", ["config", "--get", name], { cwd: this.root })).stdout.trim();
  }

  async status(stamp = true): Promise<Status> {
    const { stdout, truncated } = await localGit(this.root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", ...this.scope]);
    if (truncated) throw new GitError("failed");
    const status = parseStatus(stdout);
    if (!stamp) return status;
    const { conflicts, unstaged, untracked } = status.groups;
    await stampFiles(this.root, [conflicts, unstaged, untracked].flatMap(files => files.slice(0, MAX_FILES)));
    return status;
  }

  private async count(groups: Status["groups"]) {
    const key = JSON.stringify([groups.staged, groups.unstaged]);
    if (this.numstat?.key !== key) {
      const read = async (files: FileEntry[], args: string[]) =>
        parseNumstat(files.length ? (await localGit(this.root, ["diff", ...args, "--numstat", "-z", ...DIFF, ...this.scope])).stdout : "");
      const [staged, unstaged] = await Promise.all([read(groups.staged, ["--cached"]), read(groups.unstaged, [])]);
      this.numstat = { key, counts: { staged, unstaged } };
    }
    for (const group of ["staged", "unstaged"] as const) {
      for (const file of groups[group]) Object.assign(file, this.numstat.counts[group].get(file.path));
    }
  }

  async changes(): Promise<Snapshot["groups"]> {
    const { groups } = await this.status();
    await this.count(groups);
    for (const files of Object.values(groups)) for (const file of files) file.canDiscard = false;
    return fileLists(groups);
  }

  private async pushPlan({ branch, head, upstream }: Status, remotes: string[]): Promise<PushPlan | null> {
    if (!branch || !head || !remotes.length) return null;
    const { stdout } = await this.git(["for-each-ref", "--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)", "refs/heads/" + branch]);
    // 同名前缀的分支也会匹配，自己总是第一条。
    const [tracked, ref, pushTo] = stdout.split("\n")[0]!.split("\0");
    const remote = [pushTo, tracked, "origin", ...remotes.length === 1 ? remotes : []].find(name => remotes.includes(name!));
    if (!remote) return null;
    const main = await run("git", ["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`], { cwd: this.root });
    const isDefault = (name: string) => name === "main" || name === "master" || `refs/remotes/${remote}/${name}` === main.stdout.trim();
    const target = tracked === remote ? ref!.replace(/^refs\/heads\//, "") : undefined;
    // 从 origin/main 拉出来的分支可能还跟踪着 main，推送时用自己的名字，不直接推到默认分支。
    const name = target && (target === branch || !isDefault(target)) ? target : branch;
    return { source: branch, head, remote, branch: name, isDefault: isDefault(name), setUpstream: !upstream || (tracked === remote && name !== target) };
  }

  private readIndex() {
    return this.git(["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z"]);
  }

  private version({ branch, head }: Pick<Status, "branch" | "head">, index: string) {
    return createHash("sha256").update(JSON.stringify([branch, head, index])).digest("hex");
  }

  async snapshot(id: string): Promise<Snapshot> {
    // 先记下操作结果再读状态，不会出现“已提交”却还列着旧改动。
    const { op } = this;
    // 指纹要先于列表读取。期间又有暂存时指纹偏旧，提交会被拦下，不会带上没显示的内容。
    const index = (await this.readIndex()).stdout;
    const [status, operation, remotes] = await Promise.all([this.status(), readOperation(this.gitDir), this.git(["remote"])]);
    const { groups, ...branch } = status;
    await this.count(groups);
    const names = lines(remotes.stdout);
    return {
      repo: id, prefix: this.prefix, ...branch, version: this.version(status, index), operation,
      groups: fileLists(groups),
      // 每个文件两段：以冒号开头的状态和路径。
      outsideStaged: index.split("\0").filter((path, at) => at % 2 === 1 && !path.startsWith(this.prefix)).length,
      hasRemote: names.length > 0, push: await this.pushPlan(status, names), op,
    };
  }

  // 读取改动

  private async parentOf(hash: string) {
    const parent = await run("git", ["rev-parse", "--verify", "-q", hash + "^1"], { cwd: this.root });
    // 第一个提交和空目录比较。
    return parent.stdout.trim() || (await this.git(["hash-object", "-t", "tree", "--stdin"], { input: "" })).stdout.trim();
  }

  private async show(hash: string) {
    if (!validHash(hash)) throw new GitError("gone");
    return parseCommit((await this.git(["show", "-s", "--no-show-signature", COMMIT_FORMAT, hash])).stdout);
  }

  async log(skip: number) {
    const head = await run("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: this.root });
    if (!head.stdout) return { commits: [], more: false };
    const { stdout } = await this.git(["log", "-z", "--no-show-signature", `--max-count=${LOG_PAGE + 1}`, `--skip=${Math.trunc(skip)}`, COMMIT_FORMAT, "HEAD", ...this.scope]);
    const commits = stdout.split("\0").filter(Boolean).map(record => parseCommit(record).commit);
    return { commits: commits.slice(0, LOG_PAGE), more: commits.length > LOG_PAGE };
  }

  async commitDetail(hash: string): Promise<CommitDetail> {
    const { commit, parents, email, body } = await this.show(hash);
    const range = [await this.parentOf(hash), hash, ...this.scope];
    const [names, counts, related] = await Promise.all([
      this.git(["diff", "--name-status", "-z", ...DIFF, ...range]), this.git(["diff", "--numstat", "-z", ...DIFF, ...range]),
      relations(this.root, hash),
    ]);
    const files = parseNameStatus(names.stdout);
    const numbers = parseNumstat(counts.stdout);
    for (const file of files) Object.assign(file, numbers.get(file.path));
    let additions = 0, deletions = 0;
    for (const count of numbers.values()) {
      additions += count.additions;
      deletions += count.deletions;
    }
    return { ...commit, ...related, email, body, merge: parents.length > 1, additions, deletions, files: cap(files) };
  }

  async commitDiff(hash: string, path: string, from?: string): Promise<Diff> {
    if (!validHash(hash)) throw new GitError("gone");
    const parent = await this.parentOf(hash);
    const names = await this.git(["diff", "--name-status", "-z", ...DIFF, parent, hash, ...this.scope]);
    if (!parseNameStatus(names.stdout).some(file => file.path === path && file.from === from)) throw new GitError("gone");
    return { ...await this.patch(["diff", ...DIFF, parent, hash, "--", ...from ? [from] : [], path]), stamp: "" };
  }

  private async patch(args: string[]): Promise<Omit<Diff, "stamp">> {
    const { stdout, truncated } = await localGit(this.root, args, { limit: MAX_DIFF });
    return { patch: stdout, truncated };
  }

  /** 路径只认 git 刚报告过的，网页传来的其他路径一律拒绝。 */
  private async entry(groups: Group[], path: string) {
    const status = await this.status();
    const entry = groups.flatMap(group => status.groups[group]).find(file => file.path === path);
    if (!entry) throw new GitError("gone", path);
    return entry;
  }

  async diff(group: Group, path: string): Promise<Diff> {
    // stamp 先于内容读取，期间文件又变时 stamp 偏旧，丢弃会被拦下。
    const entry = await this.entry([group], path);
    return { ...await this.readDiff(group, entry), stamp: entry.stamp };
  }

  private async readDiff(group: Group, { path, from, repository }: FileEntry): Promise<Omit<Diff, "stamp">> {
    const paths = ["--", ...from ? [from] : [], path];
    if (group === "staged") return this.patch(["diff", "--cached", ...DIFF, ...paths]);
    if (group === "unstaged") return this.patch(["diff", ...DIFF, ...paths]);
    // 冲突文件和本地版本比较，冲突标记显示为新增的行。
    if (group === "conflicts") return this.patch(["diff", ...DIFF, "HEAD", ...paths]);
    if (repository) return { patch: "", truncated: false };
    const file = join(this.root, path);
    if ((await lstat(file)).isSymbolicLink()) {
      return { patch: `@@ -0,0 +1 @@\n+${await readlink(file)}\n\\ No newline at end of file\n`, truncated: false };
    }
    // 有差异时 --no-index 以 1 退出。
    const result = await run("git", [...localConfig, "diff", "--no-index", ...DIFF, "--", "/dev/null", "./" + path],
      { cwd: this.root, limit: MAX_DIFF, env: localEnvironment });
    if (!result.truncated && result.code !== 0 && result.code !== 1) throw new GitError("failed", result.stderr);
    return { patch: result.stdout, truncated: result.truncated };
  }

  // 写操作

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.op?.state === "running") return Promise.reject(new GitError("busy"));
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  private fromFile(args: string[], paths: string[]) {
    return this.git([...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { input: paths.join("\0") });
  }

  stage(paths: string[]) {
    return this.exclusive(async () => {
      const { conflicts, unstaged, untracked } = (await this.status()).groups;
      const known = new Map([...conflicts, ...unstaged, ...untracked].map(file => [file.path, file]));
      for (const path of paths) {
        const file = known.get(path);
        if (!file || file.repository) throw new GitError("gone", path);
        if (file.status !== "conflict") continue;
        const text = await readFile(join(this.root, path), "utf8").catch(() => "");
        if (/^(<{7}|>{7}) /m.test(text)) throw new GitError("markers", path);
      }
      await this.fromFile(["add"], paths);
    });
  }

  unstage(paths: string[]) {
    return this.exclusive(async () => {
      const staged = new Map((await this.status()).groups.staged.map(file => [file.path, file]));
      const all = paths.flatMap(path => {
        const file = staged.get(path);
        if (!file) throw new GitError("gone", path);
        return file.status === "renamed" ? [file.from!, path] : [path];
      });
      // 不带 --hard，只改暂存区，工作区的内容不动。还没有提交的仓库也能用。
      await this.fromFile(["reset", "-q"], all);
    });
  }

  /** stamp 是用户确认时看到的内容，之后又变了就不丢弃。 */
  discard(group: "unstaged" | "untracked", path: string, stamp: string) {
    return this.exclusive(async () => {
      const file = await this.entry([group], path);
      if (file.stamp !== stamp) throw new GitError("changed", path);
      if (!file.canDiscard) throw new GitError("gone", path);
      if (group === "unstaged") {
        await this.git(["restore", "--worktree", "--", path]);
        return;
      }
      const target = join(this.root, path);
      if (!inside(this.root, await realpath(dirname(target)))) throw new GitError("outside", path);
      await unlink(target);
    });
  }

  /** 较慢的操作在后台做完，过程和结果写在 op 里。 */
  private start(kind: OpKind, info: Pick<Op, "target" | "message">, changed: () => void, work: (git: (...args: string[]) => Promise<void>) => Promise<void>) {
    if (this.op?.state === "running") throw new GitError("busy");
    const { signal } = this.abort = new AbortController();
    const op: Op = { id: ++Repo.nextOp, kind, state: "running", output: "", ...info };
    const step = async (...args: string[]) => {
      const { code, output } = await run("git", args, { cwd: this.root, group: true, signal, env: await this.sshEnvironment() });
      op.output = [op.output, output].filter(Boolean).join("\n");
      if (signal.aborted) throw new GitError("cancelled");
      if (code !== 0) throw new GitError(reason(output) ?? "failed");
    };
    // 先占住位置，再等前面的快速操作做完。
    const done = this.exclusive(() => work(step));
    this.op = op;
    changed();
    const finish = (result: Partial<Op>) => {
      this.op = { ...op, ...result };
      changed();
    };
    void done.then(() => finish({ state: "done" }), (error: unknown) => {
      const code = error instanceof GitError ? error.code : "failed";
      const detail = error instanceof GitError ? error.detail : String(error);
      finish({ state: "failed", output: op.output || detail, ...(code !== "failed" && { code: code as Op["code"] }) });
    });
  }

  /** 禁止 ssh 等待输入密码或确认主机，保留用户自己配置的 ssh 命令。 */
  private async sshEnvironment(): Promise<NodeJS.ProcessEnv> {
    const command = await this.config("core.sshCommand") || "ssh";
    return /^(\S*\/)?ssh(\s|$)/.test(command) ? { GIT_SSH_COMMAND: command + " -o BatchMode=yes" } : {};
  }

  /** version 是用户点提交时界面显示的状态，之后分支或暂存区变了就不提交。 */
  async commit(message: string, version: string, changed: () => void) {
    const check = async () => {
      const index = (await this.readIndex()).stdout;
      if (this.version(await this.status(), index) !== version) throw new GitError("changed");
    };
    await this.exclusive(check);
    this.start("commit", { message }, changed, async () => {
      // 第一次核对期间排进来的暂存会先做完，要再核对一次。
      await check();
      const { signal } = this.abort!;
      const { code, output } = await run("git", ["commit", "-F", "-"], { cwd: this.root, group: true, signal, input: message });
      if (signal.aborted) throw new GitError("cancelled", output);
      if (code !== 0) throw new GitError(reason(output) ?? "failed", output);
    });
  }

  async push(plan: PushPlan, confirmed: boolean, changed: () => void) {
    const status = await this.status();
    const current = await this.pushPlan(status, lines((await this.git(["remote"])).stdout));
    if (JSON.stringify(current) !== JSON.stringify(plan)) throw new GitError("changed");
    if (plan.isDefault && !confirmed) throw new GitError("confirm");
    // 推送确认过的提交，之后的新提交不会带上。写明目标分支，不受 push.default 影响；没有 + 前缀，不会强制覆盖。
    this.start("push", { target: `${plan.remote}/${plan.branch}` }, changed, async git => {
      await git("push", "--", plan.remote, `${plan.head}:refs/heads/${plan.branch}`);
      if (!plan.setUpstream) return;
      // 按提交推送时 -u 不起作用，自己写入同样的设置。
      await git("config", `branch.${plan.source}.remote`, plan.remote);
      await git("config", `branch.${plan.source}.merge`, `refs/heads/${plan.branch}`);
    });
  }

  /** 只更新用户点拉取时看到的分支。联网期间切换了分支就停下。 */
  async pull(branch: string, changed: () => void) {
    const { branch: current, upstream } = await this.status();
    if (current !== branch) throw new GitError("changed");
    if (!upstream) throw new GitError("gone");
    const ref = (await this.git(["rev-parse", "--symbolic-full-name", branch + "@{upstream}"])).stdout.trim();
    const remote = await this.config(`branch.${branch}.remote`);
    this.start("pull", { target: upstream }, changed, async git => {
      if (remote !== ".") await git("fetch", "--", remote);
      const head = await run("git", ["symbolic-ref", "-q", "HEAD"], { cwd: this.root });
      if (head.stdout.trim() !== "refs/heads/" + branch) throw new GitError("switched");
      await git("-c", "merge.autoStash=false", "merge", "--ff-only", ref);
    });
  }

  async fetch(changed: () => void) {
    this.start("fetch", {}, changed, git => git("fetch", "--all"));
  }

  async branches(): Promise<Branches> {
    const read = async (ref: string, format: string) =>
      lines((await this.git(["for-each-ref", "--sort=-committerdate", "--count=1000", "--format=" + format, ref])).stdout).map(line => line.split("\0"));
    const [local, remote, remotes] = await Promise.all([
      read("refs/heads", "%(refname:lstrip=2)%00%(HEAD)%00%(worktreepath)"),
      read("refs/remotes", "%(refname:lstrip=2)%00%(symref)"), this.git(["remote"]),
    ]);
    const names = new Set(local.map(([name]) => name));
    const known = lines(remotes.stdout);
    return {
      local: local.map(([name, head, worktree]) => ({ name: name!, current: head === "*", elsewhere: head !== "*" && !!worktree })),
      remote: remote.flatMap(([name, symref]) => {
        const owner = known.find(item => name!.startsWith(item + "/"));
        if (symref || !owner) return [];
        const branch = name!.slice(owner.length + 1);
        return names.has(branch) ? [] : [{ name: name!, remote: owner, branch }];
      }),
    };
  }

  async switch(branch: string, remote: string | undefined, changed: () => void) {
    const { local, remote: remotes } = await this.branches();
    if (!(remote ? remotes.some(item => item.remote === remote && item.branch === branch) : local.some(item => item.name === branch))) throw new GitError("gone", branch);
    this.start("switch", { target: branch }, changed, git =>
      git("switch", ...remote ? ["-c", branch, "--track", `${remote}/${branch}`] : ["--no-guess", branch]));
  }

  async create(branch: string, changed: () => void) {
    const check = await run("git", ["check-ref-format", "--branch", branch], { cwd: this.root });
    if (check.code !== 0 || check.stdout.trim() !== branch) throw new GitError("badBranch", check.stderr);
    this.start("create", { target: branch }, changed, git => git("switch", "--no-track", "-c", branch));
  }

  cancel(op = this.op?.id) {
    if (this.op?.id === op && this.op?.state === "running") this.abort!.abort();
  }

  dismiss(op: number) {
    if (this.op?.id === op && this.op.state !== "running") this.op = null;
  }

  /** 最近一次改到这个文件的提交。 */
  async lastCommit(path: string): Promise<Commit | undefined> {
    const { stdout } = await run("git", ["--literal-pathspecs", "log", "-1", "--no-show-signature", COMMIT_FORMAT, "HEAD", "--", path], { cwd: this.root });
    return stdout ? parseCommit(stdout.trimEnd()).commit : undefined;
  }
}
