// 网页和插件进程之间的消息。

export interface RepoInfo {
  /** 相对任务目录的路径，任务目录所在的仓库是 "."。 */
  id: string;
  name: string;
  kind: "root" | "nested" | "submodule" | "worktree";
  changes: number;
  /** 读不出来的仓库，保留 git 的原话。 */
  error?: string;
}

export type Group = "conflicts" | "staged" | "unstaged" | "untracked";
export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "copied" | "type" | "untracked" | "conflict";

export interface FileEntry {
  path: string;
  /** 改名或复制之前的路径。 */
  from?: string;
  status: FileStatus;
  /** 内容变化时跟着变，用来决定是否重新读取 diff，也用来核对丢弃的是不是用户看到的内容。 */
  stamp: string;
  additions?: number;
  deletions?: number;
  /** commits：指向的提交变了；dirty：子模块里面有没提交的改动。 */
  submodule?: { commits: boolean; dirty: boolean };
  /** 未跟踪的目录本身是另一个仓库。 */
  repository?: boolean;
  canDiscard: boolean;
}

export interface WorktreeInfo {
  /** 由 Git 返回的目录生成，页面不指定工作目录。 */
  id: string;
  path: string;
  main: boolean;
  current: boolean;
  branch?: string;
  head?: string;
  locked: boolean;
  prunable: boolean;
  bare: boolean;
  /** 读不到时省略，不能当成干净。 */
  changes?: number;
  saved?: boolean;
  compared?: { branch: string; included: boolean };
  sessions: { id: string; title?: string; active: boolean; current: boolean }[];
}

export interface FileList {
  files: FileEntry[];
  total: number;
}

/** 用户确认的是这一份，执行前有任何一项变了就不推送。 */
export interface PushPlan {
  /** 本地分支和要推送的提交。 */
  source: string;
  head: string;
  remote: string;
  branch: string;
  isDefault: boolean;
  setUpstream: boolean;
}

export type OpKind = "commit" | "push" | "pull" | "fetch" | "switch" | "create";
export type FailureCode = "auth" | "hostKey" | "network" | "rejected" | "diverged" | "locked" | "overwrite" | "identity" | "switched" | "changed" | "cancelled";

/** 一次较慢的操作。界面断开后仍会做完，结果留到用户看过。 */
export interface Op {
  id: number;
  kind: OpKind;
  state: "running" | "done" | "failed";
  /** 分支名或推送目标。 */
  target?: string;
  /** 提交时用的说明，用来判断草稿是否已经提交。 */
  message?: string;
  output: string;
  code?: FailureCode;
}

export interface Operation {
  kind: "merge" | "rebase" | "cherry-pick" | "revert" | "am" | "bisect";
  branch?: string;
  step?: number;
  total?: number;
  /** git 准备好的提交说明。 */
  message?: string;
}

export interface Snapshot {
  repo: string;
  /** 任务目录是仓库的子目录时，只显示这个子目录。 */
  prefix: string;
  branch: string | null;
  /** 还没有提交时为 null。 */
  head: string | null;
  /** 分支、HEAD 和整个暂存区的指纹，提交时核对用户看到的是不是最新内容。 */
  version: string;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  operation: Operation | null;
  groups: Record<Group, FileList>;
  /** 子目录以外已经暂存、会一起提交的文件数。 */
  outsideStaged: number;
  hasRemote: boolean;
  push: PushPlan | null;
  op: Op | null;
}

export interface Commit {
  hash: string;
  /** 旧版 log 响应仍提供。 */
  short?: string;
  author: string;
  date: string;
  refs: string[];
  subject: string;
  parents?: string[];
}

export interface HistoryFilters {
  query?: string;
  branch?: string;
  author?: string;
  since?: number;
  until?: number;
  path?: string;
}

export interface GraphPage {
  commits: Commit[];
  more: boolean;
  cursor: string;
  branches?: string[];
}

export interface CommitDetail extends Commit {
  email?: string;
  children?: string[];
  branches?: string[];
  additions?: number;
  deletions?: number;
  body: string;
  merge: boolean;
  files: FileList;
}

export interface Diff {
  patch: string;
  /** 这份 diff 对应的 FileEntry.stamp，历史提交为空。 */
  stamp: string;
  /** 太大，只读了前面一部分。 */
  truncated: boolean;
}

export interface Branches {
  local: { name: string; current: boolean; elsewhere: boolean }[];
  remote: { name: string; remote: string; branch: string }[];
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  review: "approved" | "changes" | "required" | null;
  conflicting: boolean;
  checks: { name: string; state: "passed" | "failed" | "pending" | "skipped"; url?: string }[];
}

export type Located = { repo: string; path: string; group?: Group; commit?: Commit };

/** 网页发起的请求：参数和结果。 */
export interface Requests {
  start: [{ repo?: string }, null];
  select: [{ repo: string }, null];
  refresh: [Record<string, never>, null];
  scan: [Record<string, never>, null];
  visible: [{ visible: boolean }, null];
  diff: [{ repo: string; group: Group; path: string } | { repo: string; commit: string; path: string; from?: string }, Diff];
  stage: [{ repo: string; paths: string[] }, null];
  unstage: [{ repo: string; paths: string[] }, null];
  discard: [{ repo: string; path: string; group: "unstaged" | "untracked"; stamp: string }, null];
  commit: [{ repo: string; message: string; version: string }, null];
  push: [{ repo: string; plan: PushPlan; confirmed: boolean }, null];
  pull: [{ repo: string; branch: string }, null];
  fetch: [{ repo: string }, null];
  switch: [{ repo: string; branch: string; remote?: string }, null];
  create: [{ repo: string; branch: string }, null];
  cancel: [{ repo: string; op: number }, null];
  dismiss: [{ repo: string; op: number }, null];
  log: [{ repo: string; skip: number }, { commits: Commit[]; more: boolean }];
  worktrees: [{ repo: string }, WorktreeInfo[]];
  worktreeChanges: [{ repo: string; tree: string }, Snapshot["groups"]];
  worktreeDiff: [{ repo: string; tree: string; group: Group; path: string }, Diff];
  graph: [{ repo: string; filters: HistoryFilters; cursor?: string }, GraphPage];
  commitDetail: [{ repo: string; hash: string }, CommitDetail];
  branches: [{ repo: string }, Branches];
  locate: [{ path: string }, Located];
}
export type Method = keyof Requests;

/** 界面按代码给出说法，detail 是 git 的原话。 */
export type ErrorCode = FailureCode | "failed" | "noGit" | "gone" | "busy" | "markers" | "outside" | "badBranch" | "confirm";
export interface Failure {
  code: ErrorCode;
  detail: string;
}

export type ToPlugin = { [M in Method]: { id: number; method: M; params: Requests[M][0] } }[Method];
export type ToPage =
  | { type: "reply"; id: number; result: unknown }
  | { type: "reply"; id: number; error: Failure }
  | { type: "repos"; repos: RepoInfo[]; limited: boolean; graph?: boolean; worktrees?: boolean }
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "broken"; repo: string; error: Failure }
  | { type: "pullRequest"; repo: string; branch: string | null; pullRequest: PullRequest | null };
/** 单帧有 1 MiB 上限，较长的消息分段发送，由网页拼回。 */
export type Frame = { data: string; last: boolean };
