import type { ErrorCode, FileStatus, Group, OpKind, Operation, PullRequest } from "../src/messages.ts";

const zh = {
  loading: "正在读取…",
  retry: "重试",
  close: "关闭",
  cancel: "取消",
  stop: "停止",
  refresh: "刷新，并检查远端有没有新提交",
  changes: "改动",
  history: "历史",
  worktrees: "工作树", refreshTrees: "刷新本机工作树", readOnly: "只读",
  treeCurrent: "当前", treeMain: "主目录", treeLocked: "已锁定", treeDetached: "游离 HEAD",
  treeMissing: "登记已失效", treeBare: "裸仓库", treeUnavailable: "目录不可用", treeClean: "无改动",
  treeSaved: "已有分支包含此提交", treeUnsaved: "没有分支包含此提交",
  treeIncluded: (branch: string) => `${branch} 已包含此提交`,
  treeAhead: (branch: string) => `${branch} 尚未包含此提交`,
  treeRelated: "关联对话", treeThisChat: "当前对话", treeTask: "委派任务", treeActive: "进行中",
  treeScope: "仅显示当前对话和它在本机委派的任务。其他对话或终端也可能在使用工作树。",
  treeChanges: (count: number) => `${count} 个文件有改动`,
  searchCommits: "按说明或提交号筛选",
  commitCount: (count: number, more: boolean) => `${count}${more ? "+" : ""} 个提交`,
  graphBranch: "分支", graphAuthor: "作者", graphDate: "日期", graphPath: "路径",
  all: "全部", apply: "应用", resetFilters: "清除筛选", noMatch: "没有符合条件的提交",
  authorHint: "作者名或邮箱", pathHint: "相对当前目录的文件或目录",
  dateFrom: "开始日期", dateTo: "结束日期", today: "今天", yesterday: "昨天",
  commitId: "提交", parents: "父提交", children: "子提交", contains: "所在分支",
  copyId: "复制完整提交号", copiedId: "已复制", selectId: "已选中提交号，请复制",
  asTree: "显示目录树", asList: "平铺文件", collapse: "全部折叠", expand: "全部展开",
  noRepo: "这个文件夹里没有 git 仓库",
  noRepoHint: "在仓库里打开对话后，这里会显示代码改动。",
  repoFailed: "读不出这个仓库",
  repos: "仓库",
  repoLimited: "文件夹较多，只列出了一部分仓库。",
  repoKind: { root: "当前目录", nested: "", submodule: "子模块", worktree: "工作树" },
  changedFiles: (n: number) => `${n} 处改动`,
  prefix: (path: string) => `只显示 ${path} 里的内容`,

  branches: "分支",
  detached: (short: string) => `无分支（${short}）`,
  detachedNote: "现在停在一个提交上，不在任何分支上。在这里提交的内容不属于任何分支，切走后很难找回。要保留改动，请先新建分支。",
  emptyRepo: "这个仓库还没有提交",
  emptyRepoHint: "暂存文件并提交，就有了第一条历史。",
  findBranch: "查找分支",
  localBranches: "本地分支",
  remoteBranches: "远端分支",
  noBranch: "没有找到分支",
  elsewhere: "正在另一个工作树中使用",
  newBranch: "新建分支",
  newBranchFrom: "从当前位置新建，并切换过去",
  branchName: "分支名称",
  create: "新建",

  pull: "拉取",
  push: "推送",
  publish: "发布分支",
  ahead: (n: number) => `${n} 个提交还没推送`,
  behind: (n: number) => `远端有 ${n} 个新提交`,
  synced: (upstream: string) => `和 ${upstream} 一致（以上次检查为准）`,
  pushTo: (target: string) => `推送到 ${target}`,
  pullFrom: (target: string) => `从 ${target} 拉取，只在能直接接上时更新`,
  noRemote: "这个仓库没有设置远端",
  upstreamGone: (upstream: string) => `远端分支 ${upstream} 已不存在`,
  noUpstream: "这个分支还没推送过",
  diverged: (ahead: number, behind: number) => `本地有 ${ahead} 个新提交，远端也有 ${behind} 个，无法直接推送或拉取。请让 Agent 或在终端里合并或变基。`,
  confirmPush: (target: string) => `推送到 ${target}？`,
  confirmPushBody: (n: number) => n ? `这是默认分支。推送后，这 ${n} 个提交会直接进入主线，其他人会立即看到。` : "这是默认分支。推送后，内容会直接进入主线，其他人会立即看到。",

  groups: { conflicts: "有冲突", staged: "已暂存", unstaged: "未暂存", untracked: "未跟踪" } satisfies Record<Group, string>,
  groupHints: {
    conflicts: "两边都改了同一处，需要先解决", staged: "会进入下一次提交", unstaged: "改了，但还不会进入提交", untracked: "新文件，git 还没开始记录",
  } satisfies Record<Group, string>,
  status: {
    modified: "", added: "新增", deleted: "删除", renamed: "改名", copied: "复制", type: "类型变化", untracked: "", conflict: "冲突",
  } satisfies Record<FileStatus, string>,
  submodule: "子模块",
  submoduleDirty: "子模块里面有没提交的改动。要提交它们，请先切换到这个子模块。",
  otherRepo: "这是另一个独立的仓库，请在上方切换过去查看。",
  stage: "暂存",
  stageAll: "全部暂存",
  resolved: "标为已解决",
  unstage: "取消暂存",
  unstageAll: "全部取消暂存",
  discard: "丢弃改动",
  deleteFile: "删除文件",
  moreFiles: (n: number) => `还有 ${n} 个文件没有列出`,
  clean: "没有未提交的改动",
  cleanHint: "Agent 或你修改文件后，会自动显示在这里。",

  confirmDiscard: (name: string) => `丢弃 ${name} 的改动？`,
  confirmDelete: (name: string) => `删除 ${name}？`,
  confirmRestore: (name: string) => `恢复 ${name}？`,
  loseEdits: (additions: number, deletions: number) => `会丢掉这个文件里还没暂存的改动：${[additions && `新增的 ${additions} 行消失`, deletions && `删掉的 ${deletions} 行恢复`].filter(Boolean).join("，")}。`,
  loseBinary: "会丢掉这个文件里还没暂存的改动。",
  loseNew: "这是新文件，git 里没有备份，会从磁盘上永久删除。",
  loseDelete: "这个文件已被删除，会恢复成上次暂存或提交的内容。",
  keepStaged: "已暂存的部分会保留。",
  noUndo: "无法撤销。",
  restore: "恢复文件",

  message: "提交说明",
  messagePlaceholder: "写一句话说明改了什么",
  commit: (n: number) => n ? `提交 ${n} 个文件` : "提交",
  commitMerge: "完成合并",
  needStage: "先暂存要提交的文件",
  needResolve: "先解决冲突",
  outsideStaged: (n: number) => `当前目录之外还有 ${n} 个已暂存的文件，会一起提交。`,

  operation: ({ kind, branch, step, total }: Operation, conflicts: number) => {
    const progress = step && total ? `，第 ${step} 步，共 ${total} 步` : "";
    const next = conflicts ? `有 ${conflicts} 个文件冲突。改好后标为已解决，` : "";
    switch (kind) {
      case "merge": return `正在合并。${next}${conflicts ? "再提交即可完成。" : "提交后完成合并。"}`;
      case "cherry-pick": return `正在拣选提交。${next}${conflicts ? "再提交即可。" : "提交后完成。"}`;
      case "revert": return `正在撤销一个提交。${next}${conflicts ? "再提交即可。" : "提交后完成。"}`;
      case "rebase": return `正在变基${branch ? ` ${branch}` : ""}${progress}。${next}${conflicts ? "再" : "请"}让 Agent 或在终端里继续（git rebase --continue）或放弃（git rebase --abort）。`;
      case "am": return `正在应用补丁${progress}。${next}${conflicts ? "再" : "请"}让 Agent 或在终端里继续（git am --continue）或放弃（git am --abort）。`;
      case "bisect": return "正在二分查找问题提交，请让 Agent 或在终端里继续。结束用 git bisect reset。";
    }
  },
  finishFirst: "先完成或放弃正在进行的操作",

  running: {
    commit: "正在提交…", push: "正在推送…", pull: "正在拉取…", fetch: "正在检查远端…", switch: "正在切换分支…", create: "正在新建分支…",
  } satisfies Record<OpKind, string>,
  done: (kind: OpKind, target = "") => ({
    commit: "已提交", push: `已推送到 ${target}`, pull: `已从 ${target} 拉取`, fetch: "已检查远端", switch: `已切换到 ${target}`, create: `已新建并切换到 ${target}`,
  })[kind],
  failed: { commit: "提交失败", push: "推送失败", pull: "拉取失败", fetch: "检查远端失败", switch: "切换分支失败", create: "新建分支失败" } satisfies Record<OpKind, string>,
  error: "操作失败",
  errors: {
    auth: "需要登录，但这里不能输入密码。请先在这台电脑的终端里运行一次 git fetch，完成登录后再试。如果 SSH 密钥有密码，需要先存进系统钥匙串。",
    hostKey: "这台电脑还没有确认过远端的身份。请先在终端里运行一次 git fetch，核对并确认后再试。",
    network: "连不上远端，请检查网络后重试。",
    rejected: "远端有你本地没有的提交。请先拉取，再推送。",
    diverged: "本地和远端都有新提交，不能直接接上。没有改动任何文件，请让 Agent 或在终端里合并或变基。",
    locked: "另一个 git 操作正在进行，稍后再试。如果一直这样，可能是上次操作中断留下了锁文件。",
    overwrite: "有未提交的改动会被覆盖，git 已停止。请先提交这些改动。",
    identity: "还没有设置提交者。请在终端里运行 git config --global user.name 和 user.email 设置姓名和邮箱。",
    switched: "拉取期间切换了分支，已停下，没有改动任何文件。请确认当前分支后再拉取。",
    cancelled: "已停止。",
    noGit: "这台电脑上没有安装 git。",
    gone: "这项内容已经不在了，列表已刷新。",
    changed: "内容刚刚又变了，没有执行。请看过最新内容后再试。",
    busy: "正在进行另一项操作，请稍后再试。",
    markers: "文件里还有冲突标记（<<<<<<<），解决后再试。",
    outside: "这个文件不在当前对话的目录里。",
    badBranch: "分支名称不可用。不能包含空格和 ~ ^ : ? * [ 等符号。",
    confirm: "推送到默认分支前需要确认。",
  } satisfies Partial<Record<ErrorCode, string>> as Partial<Record<ErrorCode, string>>,

  back: "返回",
  loadMore: "显示更早的提交",
  merge: "合并提交，显示相对第一个上级的改动",
  noFiles: "这个提交没有改动文件",
  files: (n: number) => `${n} 个文件`,
  notChanged: (path: string) => `${path} 现在没有未提交的改动。`,
  lastCommit: "查看最近一次修改它的提交",

  binary: "二进制文件，无法显示内容。",
  noDiff: "内容没有变化。",
  mode: (from: string, to: string) => `文件权限从 ${from} 改为 ${to}。`,
  showMore: (n: number) => `再显示 ${n} 行`,
  tooLarge: "文件太大，只显示了前面一部分。",
  add: "新增", remove: "删除",

  pr: { open: "等待合并", draft: "草稿", merged: "已合并", closed: "已关闭" } satisfies Record<PullRequest["state"], string>,
  review: { approved: "已通过审查", changes: "要求修改", required: "等待审查" },
  prConflict: "和目标分支有冲突",
  checks: (passed: number, total: number) => `检查 ${passed}/${total} 通过`,
  checksFailed: (n: number) => `${n} 项检查没通过`,
  checksPending: (n: number) => `${n} 项检查进行中`,
  check: { passed: "通过", failed: "没通过", pending: "进行中", skipped: "已跳过" },
  openPr: "在浏览器中打开合并请求",
};

const en: typeof zh = {
  loading: "Loading…",
  retry: "Retry",
  close: "Close",
  cancel: "Cancel",
  stop: "Stop",
  refresh: "Refresh and check the remote for new commits",
  changes: "Changes",
  history: "History",
  worktrees: "Worktrees", refreshTrees: "Refresh local worktrees", readOnly: "Read only",
  treeCurrent: "Current", treeMain: "Main folder", treeLocked: "Locked", treeDetached: "Detached HEAD",
  treeMissing: "Stale registration", treeBare: "Bare repository", treeUnavailable: "Folder unavailable", treeClean: "Clean",
  treeSaved: "Commit saved on a branch", treeUnsaved: "No branch contains this commit",
  treeIncluded: branch => `Already in ${branch}`, treeAhead: branch => `Not yet in ${branch}`,
  treeRelated: "Related chats", treeThisChat: "Current chat", treeTask: "Delegated task", treeActive: "Running",
  treeScope: "Only this chat and its local delegations are shown. Other chats or terminals may also use these worktrees.",
  treeChanges: count => `${count} ${count === 1 ? "file" : "files"} changed`,
  searchCommits: "Filter by message or commit ID",
  commitCount: (count, more) => `${count}${more ? "+" : ""} commit${count === 1 && !more ? "" : "s"}`,
  graphBranch: "Branch", graphAuthor: "Author", graphDate: "Date", graphPath: "Path",
  all: "All", apply: "Apply", resetFilters: "Clear filters", noMatch: "No matching commits",
  authorHint: "Author name or email", pathHint: "Relative file or folder",
  dateFrom: "From", dateTo: "Through", today: "Today", yesterday: "Yesterday",
  commitId: "Commit", parents: "Parents", children: "Children", contains: "Branches",
  copyId: "Copy full commit ID", copiedId: "Copied", selectId: "Commit ID selected. Copy it to continue.",
  asTree: "Show file tree", asList: "Flat file list", collapse: "Collapse all", expand: "Expand all",
  noRepo: "No git repository in this folder",
  noRepoHint: "Open a chat inside a repository to see its changes here.",
  repoFailed: "Can't read this repository",
  repos: "Repositories",
  repoLimited: "There are many folders here, so only some repositories are listed.",
  repoKind: { root: "Current folder", nested: "", submodule: "Submodule", worktree: "Worktree" },
  changedFiles: n => `${n} ${n === 1 ? "change" : "changes"}`,
  prefix: path => `Showing only ${path}`,

  branches: "Branches",
  detached: short => `No branch (${short})`,
  detachedNote: "You are on a single commit, not on a branch. Commits made here belong to no branch and are hard to find after you switch away. Create a branch first to keep your work.",
  emptyRepo: "This repository has no commits yet",
  emptyRepoHint: "Stage some files and commit to start its history.",
  findBranch: "Find a branch",
  localBranches: "Local branches",
  remoteBranches: "Remote branches",
  noBranch: "No matching branches",
  elsewhere: "In use by another worktree",
  newBranch: "New branch",
  newBranchFrom: "Starts here and switches to it",
  branchName: "Branch name",
  create: "Create",

  pull: "Pull",
  push: "Push",
  publish: "Publish branch",
  ahead: n => `${n} ${n === 1 ? "commit" : "commits"} to push`,
  behind: n => `${n} new ${n === 1 ? "commit" : "commits"} on the remote`,
  synced: upstream => `Matches ${upstream} as of the last check`,
  pushTo: target => `Push to ${target}`,
  pullFrom: target => `Pull from ${target}. Only updates when no merge is needed`,
  noRemote: "This repository has no remote",
  upstreamGone: upstream => `The remote branch ${upstream} no longer exists`,
  noUpstream: "This branch hasn't been pushed yet",
  diverged: (ahead, behind) => `You have ${ahead} new and the remote has ${behind} new commits, so a direct push or pull won't work. Merge or rebase in a terminal, or ask the agent.`,
  confirmPush: target => `Push to ${target}?`,
  confirmPushBody: n => `This is the default branch. ${n ? `${n === 1 ? "This commit goes" : `These ${n} commits go`}` : "Your work goes"} straight to the main line and others will see it right away.`,

  groups: { conflicts: "Conflicts", staged: "Staged", unstaged: "Not staged", untracked: "Untracked" },
  groupHints: { conflicts: "Both sides changed the same lines", staged: "Included in the next commit", unstaged: "Changed, but not in the next commit yet", untracked: "New files git doesn't record yet" },
  status: { modified: "", added: "New", deleted: "Deleted", renamed: "Renamed", copied: "Copied", type: "Type changed", untracked: "", conflict: "Conflict" },
  submodule: "Submodule",
  submoduleDirty: "This submodule has uncommitted changes inside. Switch to it to commit them.",
  otherRepo: "This is a separate repository. Switch to it above.",
  stage: "Stage",
  stageAll: "Stage all",
  resolved: "Mark resolved",
  unstage: "Unstage",
  unstageAll: "Unstage all",
  discard: "Discard changes",
  deleteFile: "Delete file",
  moreFiles: n => `${n} more files not listed`,
  clean: "No uncommitted changes",
  cleanHint: "Edits by you or the agent show up here automatically.",

  confirmDiscard: name => `Discard changes in ${name}?`,
  confirmDelete: name => `Delete ${name}?`,
  confirmRestore: name => `Restore ${name}?`,
  loseEdits: (additions, deletions) => `You will lose the changes in this file that aren't staged: ${[additions && `${additions} added ${additions === 1 ? "line goes" : "lines go"} away`, deletions && `${deletions} removed ${deletions === 1 ? "line comes" : "lines come"} back`].filter(Boolean).join(" and ")}.`,
  loseBinary: "You will lose the changes in this file that aren't staged.",
  loseNew: "This is a new file with no copy in git. It will be permanently deleted from disk.",
  loseDelete: "This file was deleted. It will come back as last staged or committed.",
  keepStaged: "Staged changes are kept.",
  noUndo: "This can't be undone.",
  restore: "Restore file",

  message: "Commit message",
  messagePlaceholder: "Describe what changed",
  commit: n => n ? `Commit ${n} ${n === 1 ? "file" : "files"}` : "Commit",
  commitMerge: "Finish merge",
  needStage: "Stage the files to commit first",
  needResolve: "Resolve the conflicts first",
  outsideStaged: n => `${n} staged ${n === 1 ? "file" : "files"} outside this folder will also be committed.`,

  operation: ({ kind, branch, step, total }, conflicts) => {
    const progress = step && total ? `, step ${step} of ${total}` : "";
    const next = conflicts ? `${conflicts} ${conflicts === 1 ? "file has" : "files have"} conflicts. Fix and mark them resolved, then ` : "";
    const say = (rest: string) => next ? next + rest : rest[0]!.toUpperCase() + rest.slice(1);
    switch (kind) {
      case "merge": return `Merge in progress. ${say("commit to finish it.")}`;
      case "cherry-pick": return `Cherry-pick in progress. ${say("commit to finish it.")}`;
      case "revert": return `Revert in progress. ${say("commit to finish it.")}`;
      case "rebase": return `Rebase in progress${branch ? ` on ${branch}` : ""}${progress}. ${say("continue (git rebase --continue) or stop (git rebase --abort) in a terminal, or ask the agent.")}`;
      case "am": return `Applying patches${progress}. ${say("continue (git am --continue) or stop (git am --abort) in a terminal, or ask the agent.")}`;
      case "bisect": return "Bisect in progress. Continue in a terminal or ask the agent. End it with git bisect reset.";
    }
  },
  finishFirst: "Finish or stop the operation in progress first",

  running: { commit: "Committing…", push: "Pushing…", pull: "Pulling…", fetch: "Checking the remote…", switch: "Switching branch…", create: "Creating branch…" },
  done: (kind, target = "") => ({
    commit: "Committed", push: `Pushed to ${target}`, pull: `Pulled from ${target}`, fetch: "Checked the remote", switch: `Switched to ${target}`, create: `Created and switched to ${target}`,
  })[kind],
  failed: { commit: "Commit failed", push: "Push failed", pull: "Pull failed", fetch: "Couldn't check the remote", switch: "Couldn't switch branch", create: "Couldn't create branch" },
  error: "That didn't work",
  errors: {
    auth: "Sign-in is needed, but you can't type a password here. Run git fetch once in a terminal on this computer to sign in, then try again. If your SSH key has a passphrase, save it to the system keychain first.",
    hostKey: "This computer hasn't confirmed the remote's identity. Run git fetch once in a terminal, check and accept it, then try again.",
    network: "Can't reach the remote. Check the network and try again.",
    rejected: "The remote has commits you don't have. Pull first, then push.",
    diverged: "Both sides have new commits, so this needs a merge or rebase. No files were changed. Use a terminal or ask the agent.",
    locked: "Another git operation is running. Try again shortly. If this keeps happening, an interrupted operation may have left a lock file.",
    overwrite: "Uncommitted changes would be overwritten, so git stopped. Commit them first.",
    identity: "No author is set. Run git config --global user.name and user.email in a terminal to set your name and email.",
    switched: "The branch was switched during the pull, so it stopped without changing any files. Check the current branch and pull again.",
    cancelled: "Stopped.",
    noGit: "Git isn't installed on this computer.",
    gone: "This item is no longer there. The list has been refreshed.",
    changed: "This just changed again, so nothing was done. Review the latest version and try again.",
    busy: "Another operation is running. Try again shortly.",
    markers: "The file still has conflict markers (<<<<<<<). Resolve them and try again.",
    outside: "This file is outside the current chat's folder.",
    badBranch: "This branch name can't be used. Avoid spaces and characters such as ~ ^ : ? * [.",
    confirm: "Pushing to the default branch needs confirmation.",
  },

  back: "Back",
  loadMore: "Show older commits",
  merge: "Merge commit, compared with its first parent",
  noFiles: "This commit changed no files",
  files: n => `${n} ${n === 1 ? "file" : "files"}`,
  notChanged: path => `${path} has no uncommitted changes.`,
  lastCommit: "Show the last commit that changed it",

  binary: "Binary file, nothing to preview.",
  noDiff: "No content changes.",
  mode: (from, to) => `File mode changed from ${from} to ${to}.`,
  showMore: n => `Show ${n} more lines`,
  tooLarge: "This file is too large. Only the first part is shown.",
  add: "Added", remove: "Removed",

  pr: { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" },
  review: { approved: "Approved", changes: "Changes requested", required: "Review needed" },
  prConflict: "Conflicts with the target branch",
  checks: (passed, total) => `${passed}/${total} checks passed`,
  checksFailed: n => `${n} ${n === 1 ? "check" : "checks"} failed`,
  checksPending: n => `${n} ${n === 1 ? "check" : "checks"} running`,
  check: { passed: "Passed", failed: "Failed", pending: "Running", skipped: "Skipped" },
  openPr: "Open the pull request in the browser",
};

export type Texts = typeof zh;
export const texts = { zh, en };

/** 相对时间，超过一个月显示日期。 */
export function ago(date: string, locale: "zh" | "en", now = Date.now()): string {
  const seconds = Math.min(0, (Date.parse(date) - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (seconds > -60) return format.format(0, "second");
  if (seconds > -3600) return format.format(Math.ceil(seconds / 60), "minute");
  if (seconds > -86400) return format.format(Math.ceil(seconds / 3600), "hour");
  if (seconds > -86400 * 30) return format.format(Math.ceil(seconds / 86400), "day");
  return new Date(date).toLocaleDateString(locale);
}
