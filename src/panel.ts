import { realpath } from "node:fs/promises";
import type { PluginContext } from "@tenonade/protocol";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GitError } from "./git.ts";
import { History } from "./history.ts";
import type { Group, Located, Method, Requests, Snapshot, ToPage, ToPlugin } from "./messages.ts";
import { readPullRequest } from "./pull-request.ts";
import { inside, type Repo } from "./repo.ts";
import { scan, type Found } from "./scan.ts";
import { openWorktree, worktrees } from "./worktrees.ts";
import { relatedSessions } from "./worktree-sessions.ts";

/** 检查改动的间隔。仓库大、检查慢时按耗时拉长，最多占一成时间。 */
const POLL = 2000;
const SCAN = 20_000;
const CHECKS = 60_000;

const GROUPS: Group[] = ["conflicts", "unstaged", "untracked", "staged"];

type Handlers = { [M in Method]: (params: Requests[M][0]) => Promise<Requests[M][1]> };

/** 一个打开的面板。只跟踪正在看的仓库，网页隐藏时暂停。 */
export class Panel {
  private readonly cwd: string;
  private readonly context: PluginContext;
  private readonly post: (message: ToPage) => Promise<void>;
  /** 某个仓库的操作开始或结束，通知所有面板。 */
  private readonly changed: (repo: Repo) => void;
  private found: Found[] = [];
  private readonly history = new History();
  private current?: string;
  private visible = true;
  private closed = false;
  private timer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  private again = false;
  private sent = "";
  private sentRepos = "";
  private scanned = 0;
  private pull = { key: "", at: 0, pending: false };

  constructor(cwd: string, post: (message: ToPage) => Promise<void>, changed: (repo: Repo) => void, context: PluginContext = {}) {
    this.cwd = cwd;
    this.context = context;
    this.post = post;
    this.changed = changed;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }

  async receive({ id, method, params }: ToPlugin) {
    let reply: ToPage;
    try {
      const handler = this.handlers[method] as (params: unknown) => Promise<unknown>;
      reply = { type: "reply", id, result: await handler(params) };
    } catch (error) {
      reply = { type: "reply", id, error: this.failure(error) };
    }
    await this.post(reply);
  }

  private failure(error: unknown) {
    return error instanceof GitError ? { code: error.code, detail: error.detail } : { code: "failed" as const, detail: (error as Error).message };
  }

  private repo(id: string): Repo {
    const repo = this.found.find(({ info }) => info.id === id)?.repo;
    if (!repo) throw new GitError("gone", id);
    return repo;
  }

  private async scan() {
    const { repos, limited } = await scan(this.cwd);
    this.found = repos;
    this.scanned = Date.now();
    if (!repos.some(({ info }) => info.id === this.current)) this.current = repos[0]?.info.id;
    const text = JSON.stringify([repos.map(({ info }) => info), limited]);
    if (text === this.sentRepos) return;
    this.sentRepos = text;
    await this.post({ type: "repos", repos: repos.map(({ info }) => info), limited, graph: true, worktrees: true });
  }

  /** 同时只读一次，期间又有变化就再读一次。 */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    clearTimeout(this.timer);
    const started = Date.now();
    this.refreshing = (async () => {
      do {
        this.again = false;
        await this.read();
      } while (this.again && !this.closed);
    })().finally(() => {
      this.refreshing = undefined;
      const spent = Date.now() - started;
      if (!this.closed && this.visible) this.timer = setTimeout(() => void this.refresh().catch(() => {}), Math.max(POLL, spent * 10));
    });
    return this.refreshing;
  }

  private async read() {
    if (Date.now() - this.scanned > SCAN) await this.scan();
    const id = this.current;
    if (id === undefined) return;
    let message: ToPage;
    try {
      const found = this.found.find(({ info }) => info.id === id)!;
      if (!found.repo) throw new GitError("failed", found.info.error);
      const snapshot = await found.repo.snapshot(id);
      message = { type: "snapshot", snapshot };
      this.readPull(found.repo, snapshot);
    } catch (error) {
      message = { type: "broken", repo: id, error: this.failure(error) };
    }
    const text = JSON.stringify(message);
    // 读取期间切换了仓库，结果已经没用。
    if (text === this.sent || id !== this.current) return;
    this.sent = text;
    await this.post(message);
  }

  /** 分支变化、推送之后重新读取合并请求，检查还没跑完时每分钟读一次。 */
  private readPull(repo: Repo, { repo: id, branch, hasRemote, op }: Snapshot) {
    const pushed = op?.kind === "push" && op.state === "done" ? op.id : 0;
    const key = JSON.stringify([id, branch, hasRemote, pushed]);
    if (key === this.pull.key && !(this.pull.pending && Date.now() - this.pull.at > CHECKS)) return;
    this.pull = { key, at: Date.now(), pending: false };
    void (branch && hasRemote ? readPullRequest(repo.root) : Promise.resolve(null)).then(pullRequest => {
      if (this.closed || key !== this.pull.key) return;
      this.pull.pending = pullRequest?.checks.some(check => check.state === "pending") ?? false;
      return this.post({ type: "pullRequest", repo: id, branch, pullRequest });
    }).catch(() => {});
  }

  private async locate(path: string): Promise<Located> {
    const cwd = await realpath(this.cwd);
    const wanted = resolve(cwd, path);
    // 文件可能已经删除，只核对还存在的上级目录。
    let folder = dirname(wanted);
    let real: string | undefined;
    while (!(real = await realpath(folder).catch(() => undefined))) folder = dirname(folder);
    const target = join(real, relative(folder, wanted));
    if (isAbsolute(path) ? !inside(cwd, target) : !inside(cwd, wanted) || !inside(cwd, target)) throw new GitError("outside", path);
    const owner = this.found.filter(({ repo }) => repo && inside(repo.root, target)).sort((a, b) => b.repo!.root.length - a.repo!.root.length)[0];
    if (!owner) throw new GitError("gone", path);
    const repo = owner.repo!;
    const file = relative(repo.root, target).split(sep).join("/");
    const { groups } = await repo.status();
    const group = GROUPS.find(name => groups[name].some(entry => entry.path === file));
    const commit = group ? undefined : await repo.lastCommit(file);
    return { repo: owner.info.id, path: file, ...(group && { group }), ...(commit && { commit }) };
  }

  /** 改完立即刷新，结果先于回复到达网页。 */
  private async mutate(work: Promise<void>): Promise<null> {
    try {
      await work;
    } finally {
      await this.refresh();
    }
    return null;
  }

  private async begin(id: string, work: (repo: Repo, changed: () => void) => Promise<void>): Promise<null> {
    const repo = this.repo(id);
    return this.mutate(work(repo, () => this.changed(repo)));
  }

  private async select(id: string): Promise<null> {
    if (!this.found.some(({ info }) => info.id === id)) throw new GitError("gone", id);
    this.current = id;
    this.sent = "";
    this.pull.key = "";
    await this.refresh();
    return null;
  }

  watches(repo: Repo) {
    return this.found.some(({ info, repo: item }) => info.id === this.current && item === repo);
  }

  private readonly handlers: Handlers = {
    start: async ({ repo }) => {
      this.current = repo;
      await this.scan();
      return this.current === undefined ? null : this.select(this.current);
    },
    select: ({ repo }) => this.select(repo),
    refresh: async () => {
      await this.scan();
      this.pull.key = "";
      await this.refresh();
      return null;
    },
    scan: async () => {
      await this.scan();
      return null;
    },
    visible: async ({ visible }) => {
      this.visible = visible;
      if (visible) await this.refresh();
      else clearTimeout(this.timer);
      return null;
    },
    diff: params => {
      const repo = this.repo(params.repo);
      return "commit" in params ? repo.commitDiff(params.commit, params.path, params.from) : repo.diff(params.group, params.path);
    },
    stage: ({ repo, paths }) => this.mutate(this.repo(repo).stage(paths)),
    unstage: ({ repo, paths }) => this.mutate(this.repo(repo).unstage(paths)),
    discard: ({ repo, path, group, stamp }) => this.mutate(this.repo(repo).discard(group, path, stamp)),
    commit: ({ repo, message, version }) => this.begin(repo, (item, changed) => item.commit(message, version, changed)),
    push: ({ repo, plan, confirmed }) => this.begin(repo, (item, changed) => item.push(plan, confirmed, changed)),
    pull: ({ repo, branch }) => this.begin(repo, (item, changed) => item.pull(branch, changed)),
    fetch: ({ repo }) => this.begin(repo, (item, changed) => item.fetch(changed)),
    switch: ({ repo, branch, remote }) => this.begin(repo, (item, changed) => item.switch(branch, remote, changed)),
    create: ({ repo, branch }) => this.begin(repo, (item, changed) => item.create(branch, changed)),
    cancel: async ({ repo, op }) => {
      this.repo(repo).cancel(op);
      return null;
    },
    dismiss: async ({ repo, op }) => {
      this.repo(repo).dismiss(op);
      await this.refresh();
      return null;
    },
    log: ({ repo, skip }) => this.repo(repo).log(skip),
    graph: ({ repo, filters, cursor }) => this.history.read(this.repo(repo), filters, cursor),
    worktrees: ({ repo }) => {
      const source = this.repo(repo);
      return worktrees(source, paths => relatedSessions(this.context, repo, source, paths));
    },
    worktreeChanges: async ({ repo, tree }) => (await openWorktree(this.repo(repo), tree)).changes(),
    worktreeDiff: async ({ repo, tree, group, path }) => {
      if (!GROUPS.includes(group)) throw new GitError("gone");
      return (await openWorktree(this.repo(repo), tree)).diff(group, path);
    },
    commitDetail: ({ repo, hash }) => this.repo(repo).commitDetail(hash),
    branches: ({ repo }) => this.repo(repo).branches(),
    locate: ({ path }) => this.locate(path),
  };
}
