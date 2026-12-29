import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { environment, GitError, reason, redact } from "../src/git.ts";
import type { ErrorCode, Group } from "../src/messages.ts";
import type { Repo } from "../src/repo.ts";
import { scan } from "../src/scan.ts";
import { gitEnv, init, sh, temp, withRemote, write } from "./helpers.ts";

Object.assign(process.env, gitEnv);

async function open(path: string): Promise<Repo> {
  return (await scan(path)).repos.find(({ info }) => info.id === ".")!.repo!;
}
const paths = async (repo: Repo, group: Group) => (await repo.status()).groups[group].map(file => file.path);
const fails = (code: ErrorCode) => (error: unknown) => error instanceof GitError && error.code === code;

const commit = async (repo: Repo, message: string, changed: () => void) => repo.commit(message, (await repo.snapshot(".")).version, changed);

/** 等后台操作结束。 */
async function finish(repo: Repo, begin: (changed: () => void) => Promise<void>) {
  const { promise, resolve } = Promise.withResolvers<void>();
  await begin(() => { if (repo.op?.state !== "running") resolve(); });
  await promise;
  return repo.op!;
}

test("分组列出改动，特殊文件名、改名和行数都正确", async t => {
  const root = init(temp(t), { "a.txt": "1\n2\n", "旧 名\"字.txt": "same\nsame\nsame\n", "b/c.txt": "x\n", "bin": "\0\0" });
  write(root, "a.txt", "1\n2\n3\n");
  sh(root, "add", "a.txt");
  write(root, "a.txt", "1\n");
  sh(root, "mv", "旧 名\"字.txt", "新\t名.txt");
  rmSync(join(root, "b/c.txt"));
  write(root, "new dir/*.txt", "n\n");
  write(root, "bin", Buffer.from([0, 1, 2]));
  const repo = await open(root);
  const { groups, branch } = await repo.snapshot(".");
  assert.equal(branch, "main");
  assert.deepEqual(groups.staged.files.map(({ path, from, status, additions }) => [path, from, status, additions]),
    [["a.txt", undefined, "modified", 1], ["新\t名.txt", "旧 名\"字.txt", "renamed", 0]]);
  assert.deepEqual(groups.unstaged.files.map(({ path, status, deletions }) => [path, status, deletions]),
    [["a.txt", "modified", 2], ["b/c.txt", "deleted", 1], ["bin", "modified", undefined]]);
  assert.deepEqual(groups.untracked.files.map(file => file.path), ["new dir/*.txt"]);
  assert.match((await repo.diff("untracked", "new dir/*.txt")).patch, /^\+n$/m);
  assert.match((await repo.diff("staged", "新\t名.txt")).patch, /similarity index 100%/);
  assert.match((await repo.diff("unstaged", "bin")).patch, /Binary files/);
});

test("按文件暂存和取消暂存，通配符只当普通字符，改名成对处理", async t => {
  const root = init(temp(t), { "old.txt": "same\nsame\n" });
  write(root, "*.txt", "star\n");
  write(root, "other.txt", "other\n");
  const repo = await open(root);
  await repo.stage(["*.txt"]);
  assert.deepEqual(await paths(repo, "staged"), ["*.txt"]);
  assert.deepEqual(await paths(repo, "untracked"), ["other.txt"]);
  await repo.unstage(["*.txt"]);
  assert.deepEqual(await paths(repo, "staged"), []);
  sh(root, "mv", "old.txt", "moved.txt");
  await repo.unstage(["moved.txt"]);
  assert.deepEqual(await paths(repo, "staged"), []);
  assert.deepEqual(await paths(repo, "unstaged"), ["old.txt"]);
  await repo.stage(["old.txt"]);
  assert.equal((await repo.status()).groups.staged[0]!.status, "deleted");
});

test("只接受 git 报告过的路径，读写都出不了工作目录", async t => {
  const base = temp(t);
  const root = init(join(base, "work"));
  write(base, "secret", "s\n");
  symlinkSync(base, join(root, "link"));
  const repo = await open(root);
  for (const path of ["../secret", join(base, "secret"), "link/secret", "a.txt", "--help"]) {
    await assert.rejects(repo.stage([path]), fails("gone"));
    await assert.rejects(repo.diff("untracked", path), fails("gone"));
    await assert.rejects(repo.discard("untracked", path, ""), fails("gone"));
  }
  // 链接只显示它指向哪里，删除时只删链接自己。
  assert.match((await repo.diff("untracked", "link")).patch, new RegExp("\\+" + base));
  const [link] = (await repo.status()).groups.untracked;
  await repo.discard("untracked", "link", link!.stamp);
  assert.ok(!existsSync(join(root, "link")) && existsSync(join(base, "secret")));
});

test("丢弃只影响这个文件未暂存的部分，确认后又改过就不执行", async t => {
  const root = init(temp(t), { "a.txt": "1\n", "b.txt": "1\n" });
  write(root, "a.txt", "2\n");
  sh(root, "add", "a.txt");
  write(root, "a.txt", "3\n");
  write(root, "b.txt", "2\n");
  write(root, "new.txt", "new\n");
  sh(root, "add", "-N", "new.txt");
  const repo = await open(root);
  const seen = (await repo.status()).groups.unstaged;
  const stamp = (path: string) => seen.find(file => file.path === path)!.stamp;
  write(root, "a.txt", "changed later\n");
  await assert.rejects(repo.discard("unstaged", "a.txt", stamp("a.txt")), fails("changed"));
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "changed later\n");
  await repo.discard("unstaged", "a.txt", (await repo.status()).groups.unstaged[0]!.stamp);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "2\n");
  assert.deepEqual(await paths(repo, "staged"), ["a.txt"]);
  assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "2\n");
  // git add -N 登记的文件如果恢复会被清空。
  await assert.rejects(repo.discard("unstaged", "new.txt", stamp("new.txt")), fails("gone"));
  assert.equal(readFileSync(join(root, "new.txt"), "utf8"), "new\n");
});

test("空仓库可以暂存、取消暂存、新建分支并完成第一次提交", async t => {
  const root = init(temp(t), {});
  write(root, "a.txt", "1\n");
  const repo = await open(root);
  const empty = await repo.snapshot(".");
  assert.deepEqual([empty.head, empty.branch, empty.upstreamGone], [null, "main", false]);
  assert.deepEqual(await repo.log(0), { commits: [], more: false });
  await repo.stage(["a.txt"]);
  await repo.unstage(["a.txt"]);
  assert.deepEqual(await paths(repo, "untracked"), ["a.txt"]);
  await repo.stage(["a.txt"]);
  assert.equal((await finish(repo, changed => repo.create("start", changed))).state, "done");
  assert.equal((await finish(repo, changed => commit(repo, "# 第一次\n\n说明", changed))).state, "done");
  const { commits } = await repo.log(0);
  assert.equal(commits[0]!.subject, "# 第一次");
  const detail = await repo.commitDetail(commits[0]!.hash);
  assert.deepEqual([detail.body, detail.files.files.map(file => [file.path, file.status, file.additions])], ["说明", [["a.txt", "added", 1]]]);
  assert.match((await repo.commitDiff(detail.hash, "a.txt")).patch, /^\+1$/m);
});

test("提交沿用 hooks，失败时保留输出和暂存内容", async t => {
  const root = init(temp(t));
  const hook = join(root, ".git/hooks/pre-commit");
  write(root, ".git/hooks/pre-commit", "#!/bin/sh\necho '检查没过: https://bob:tok3n@example.com/x' >&2\ntest -z \"$GIT_LITERAL_PATHSPECS\" && exit 1\n");
  chmodSync(hook, 0o755);
  write(root, "a.txt", "2\n");
  const repo = await open(root);
  await repo.stage(["a.txt"]);
  const failed = await finish(repo, changed => commit(repo, "x", changed));
  assert.deepEqual([failed.state, failed.output], ["failed", "检查没过: https://***@example.com/x"]);
  assert.deepEqual(await paths(repo, "staged"), ["a.txt"]);
  repo.dismiss(failed.id);
  assert.equal(repo.op, null);

  // 停不下来的 hook 可以手动停止，期间不接受别的操作。
  write(root, ".git/hooks/pre-commit", "#!/bin/sh\nsleep 60\n");
  const { version } = await repo.snapshot(".");
  const { promise: started, resolve: running } = Promise.withResolvers<void>();
  const stopped = finish(repo, changed => repo.commit("x", version, () => { running(); changed(); }));
  await started;
  const { id } = repo.op!;
  await assert.rejects(repo.unstage(["a.txt"]), fails("busy"));
  await assert.rejects(repo.commit("y", "", () => {}), fails("busy"));
  await new Promise(resolve => setTimeout(resolve, 200));
  repo.cancel(id);
  const { state, code } = await stopped;
  assert.deepEqual([state, code], ["failed", "cancelled"]);
  assert.equal(sh(root, "log", "--oneline").split("\n").length, 1);
});

test("推送默认分支要确认，不强制覆盖；拉取只快进", async t => {
  const { repo: root, remote, other } = withRemote(temp(t));
  const repo = await open(root);
  write(root, "a.txt", "mine\n");
  sh(root, "commit", "-qam", "mine");
  const { push, ahead } = await repo.snapshot(".");
  assert.deepEqual([push, ahead], [{ source: "main", head: sh(root, "rev-parse", "HEAD"), remote: "origin", branch: "main", isDefault: true, setUpstream: false }, 1]);
  await assert.rejects(repo.push(push!, false, () => {}), fails("confirm"));
  await assert.rejects(repo.push({ ...push!, branch: "other" }, true, () => {}), fails("changed"));
  assert.equal((await finish(repo, changed => repo.push(push!, true, changed))).state, "done");
  assert.equal(sh(remote, "log", "-1", "--format=%s", "main"), "mine");

  sh(other, "pull", "-q");
  write(other, "b.txt", "theirs\n");
  sh(other, "add", "b.txt");
  sh(other, "commit", "-qm", "theirs");
  sh(other, "push", "-q");
  // 未提交的改动不受快进影响。
  write(root, "a.txt", "dirty\n");
  sh(root, "config", "pull.rebase", "true");
  assert.equal((await finish(repo, changed => repo.pull("main", changed))).state, "done");
  assert.equal(sh(root, "log", "-1", "--format=%s"), "theirs");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "dirty\n");

  sh(root, "commit", "-qam", "mine 2");
  write(other, "b.txt", "theirs 2\n");
  sh(other, "commit", "-qam", "theirs 2");
  sh(other, "push", "-q");
  // 用户自己配置了强制推送也不生效。
  sh(root, "config", "remote.origin.push", "+refs/heads/*:refs/heads/*");
  const { push: later } = await repo.snapshot(".");
  assert.equal((await finish(repo, changed => repo.push(later!, true, changed))).code, "rejected");
  assert.equal(sh(remote, "log", "-1", "--format=%s", "main"), "theirs 2");
  assert.equal((await finish(repo, changed => repo.pull("main", changed))).code, "diverged");
  assert.equal(sh(root, "log", "-1", "--format=%s"), "mine 2");
  const after = await repo.snapshot(".");
  assert.deepEqual([after.ahead, after.behind, after.operation], [1, 1, null]);
});

test("从 origin/main 拉出的分支推到同名分支，不推到 main；可切到远端分支", async t => {
  const { repo: root, remote, other } = withRemote(temp(t));
  sh(root, "switch", "-qc", "feature", "--track", "origin/main");
  const repo = await open(root);
  const { push } = await repo.snapshot(".");
  assert.deepEqual(push, { source: "feature", head: sh(root, "rev-parse", "HEAD"), remote: "origin", branch: "feature", isDefault: false, setUpstream: true });
  assert.equal((await finish(repo, changed => repo.push(push!, false, changed))).state, "done");
  assert.equal((await repo.snapshot(".")).upstream, "origin/feature");
  sh(remote, "branch", "-D", "feature");
  sh(root, "fetch", "-q", "--prune");
  assert.equal((await repo.snapshot(".")).upstreamGone, true);

  sh(other, "switch", "-qc", "team/topic");
  sh(other, "push", "-q", "-u", "origin", "team/topic");
  assert.equal((await finish(repo, changed => repo.fetch(changed))).state, "done");
  assert.deepEqual((await repo.branches()).remote, [{ name: "origin/team/topic", remote: "origin", branch: "team/topic" }]);
  assert.equal((await finish(repo, changed => repo.switch("team/topic", "origin", changed))).state, "done");
  assert.equal((await repo.snapshot(".")).upstream, "origin/team/topic");
  await assert.rejects(repo.switch("missing", undefined, () => {}), fails("gone"));
  for (const name of ["a b", "-x", "x..y", "@{-1}"]) await assert.rejects(repo.create(name, () => {}), fails("badBranch"));

  // 切换会覆盖改动时 git 拒绝，文件不变。
  sh(root, "switch", "-q", "main");
  sh(root, "switch", "-qc", "edited");
  write(root, "a.txt", "edited\n");
  sh(root, "commit", "-qam", "edited");
  write(root, "a.txt", "dirty\n");
  assert.equal((await finish(repo, changed => repo.switch("main", undefined, changed))).code, "overwrite");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "dirty\n");
});

test("丢弃以显示的那一版 diff 为准，之后又改过就不执行", async t => {
  const root = init(temp(t));
  write(root, "a.txt", "seen\n");
  write(root, "new.txt", "seen\n");
  const repo = await open(root);
  for (const [group, path] of [["unstaged", "a.txt"], ["untracked", "new.txt"]] as const) {
    const shown = await repo.diff(group, path);
    assert.match(shown.patch, /^\+seen$/m);
    write(root, path, "not seen yet\n");
    await repo.snapshot(".");
    await assert.rejects(repo.discard(group, path, shown.stamp), fails("changed"));
    assert.equal(readFileSync(join(root, path), "utf8"), "not seen yet\n");
    await repo.discard(group, path, (await repo.diff(group, path)).stamp);
  }
  assert.equal(sh(root, "status", "--porcelain"), "");
});

test("提交前暂存区、HEAD 或分支变了就不提交", async t => {
  const root = init(temp(t), { "a.txt": "1\n", "app/b.txt": "1\n" });
  write(root, "a.txt", "2\n");
  sh(root, "add", "a.txt");
  const repo = await open(root);
  const refused = async (change: () => void, target = repo) => {
    const { version } = await target.snapshot(".");
    change();
    const before = sh(root, "rev-parse", "HEAD");
    await assert.rejects(target.commit("x", version, () => {}), fails("changed"));
    assert.deepEqual([sh(root, "rev-parse", "HEAD"), target.op], [before, null]);
  };
  await refused(() => { write(root, "new.txt", "1\n"); sh(root, "add", "new.txt"); });
  // 同一个文件又暂存了一版，文件数没变。
  await refused(() => { write(root, "a.txt", "3\n"); sh(root, "add", "a.txt"); });
  await refused(() => sh(root, "commit", "-q", "--allow-empty", "-m", "other"));
  await refused(() => sh(root, "switch", "-qc", "other"));
  // 只看子目录时，目录外新暂存的文件也算。
  await refused(() => { write(root, "a.txt", "4\n"); sh(root, "add", "a.txt"); }, await open(join(root, "app")));

  // 没暂存的改动不影响提交。
  const { version } = await repo.snapshot(".");
  write(root, "a.txt", "5\n");
  assert.equal((await finish(repo, changed => repo.commit("x", version, changed))).state, "done");
  assert.equal(sh(root, "show", "HEAD:a.txt"), "4");
});

test("点提交后紧接着暂存的文件不会一起提交", async t => {
  const root = init(temp(t), { "a.txt": "1\n", "b.txt": "1\n" });
  write(root, "a.txt", "2\n");
  write(root, "b.txt", "2\n");
  sh(root, "add", "a.txt");
  const repo = await open(root);
  const { version } = await repo.snapshot(".");
  const before = sh(root, "rev-parse", "HEAD");
  const op = await finish(repo, async changed => {
    const committing = repo.commit("x", version, changed);
    await repo.stage(["b.txt"]);
    await committing;
  });
  assert.deepEqual([op.state, op.code, sh(root, "rev-parse", "HEAD")], ["failed", "changed", before]);
});

test("只推送确认过的提交和分支", async t => {
  const { repo: root, remote } = withRemote(temp(t));
  const next = (message: string) => sh(root, "commit", "-q", "--allow-empty", "-m", message);
  const last = () => sh(remote, "log", "-1", "--format=%s", "main");
  const repo = await open(root);
  next("confirmed");
  const { push } = await repo.snapshot(".");
  // 另一个分支停在同一个提交，也跟踪 origin/main。
  sh(root, "switch", "-qc", "copy", "--track", "main");
  sh(root, "branch", "-q", "--set-upstream-to=origin/main");
  sh(root, "config", "remote.pushDefault", "origin");
  await assert.rejects(repo.push(push!, true, () => {}), fails("changed"));
  sh(root, "switch", "-q", "main");
  next("later");
  await assert.rejects(repo.push(push!, true, () => {}), fails("changed"));
  assert.equal(last(), "first");

  // 核对之后才出现的提交也不会带上。
  const { push: seen } = await repo.snapshot(".");
  write(root, ".git/hooks/pre-push", "#!/bin/sh\ngit commit -q --allow-empty -m 'during push'\n");
  chmodSync(join(root, ".git/hooks/pre-push"), 0o755);
  assert.equal((await finish(repo, changed => repo.push(seen!, true, changed))).state, "done");
  assert.deepEqual([last(), sh(root, "log", "-1", "--format=%s")], ["later", "during push"]);
});

test("拉取时切换了分支就停下，两个分支都不动", async t => {
  const { repo: root, other } = withRemote(temp(t));
  sh(root, "branch", "--track", "topic", "origin/main");
  sh(other, "commit", "-q", "--allow-empty", "-m", "theirs");
  sh(other, "push", "-q");
  const repo = await open(root);
  await assert.rejects(repo.pull("topic", () => {}), fails("changed"));
  // 用 fetch 启动的命令模拟联网期间 Agent 切换分支。
  write(root, ".git/upload-pack", `#!/bin/sh\n(unset GIT_DIR; git -C '${root}' switch -q topic)\nexec git-upload-pack "$@"\n`);
  chmodSync(join(root, ".git/upload-pack"), 0o755);
  sh(root, "config", "remote.origin.uploadpack", join(root, ".git/upload-pack"));
  assert.equal((await finish(repo, changed => repo.pull("main", changed))).code, "switched");
  assert.deepEqual(["main", "topic", "origin/main"].map(ref => sh(root, "log", "-1", "--format=%s", ref)), ["first", "first", "theirs"]);
  assert.equal(sh(root, "branch", "--show-current"), "topic");
});

function conflict(root: string) {
  sh(root, "switch", "-qc", "side");
  write(root, "a.txt", "side\n");
  sh(root, "commit", "-qam", "side");
  sh(root, "switch", "-q", "main");
  write(root, "a.txt", "main\n");
  sh(root, "commit", "-qam", "main");
}

test("合并冲突、变基、游离状态如实显示，留着冲突标记不能标为已解决", async t => {
  const root = init(temp(t));
  conflict(root);
  const repo = await open(root);
  assert.throws(() => sh(root, "merge", "side"));
  const merging = await repo.snapshot(".");
  assert.equal(merging.operation?.kind, "merge");
  assert.match(merging.operation!.message!, /^Merge branch 'side'/);
  assert.deepEqual([merging.groups.conflicts.files[0]!.path, merging.groups.staged.total, merging.groups.unstaged.total], ["a.txt", 0, 0]);
  assert.match((await repo.diff("conflicts", "a.txt")).patch, /^\+<{7} HEAD$/m);
  await assert.rejects(repo.stage(["a.txt"]), fails("markers"));
  write(root, "a.txt", "both\n");
  await repo.stage(["a.txt"]);
  assert.equal((await finish(repo, changed => commit(repo, "merged", changed))).state, "done");
  const [merge] = (await repo.log(0)).commits;
  const detail = await repo.commitDetail(merge!.hash);
  assert.deepEqual([detail.merge, detail.files.files.map(file => file.path)], [true, ["a.txt"]]);

  sh(root, "reset", "-q", "--hard", "HEAD^");
  sh(root, "switch", "-q", "side");
  assert.throws(() => sh(root, "rebase", "main"));
  const rebasing = await repo.snapshot(".");
  assert.deepEqual([rebasing.branch, rebasing.push, rebasing.operation], [null, null, { kind: "rebase", branch: "side", step: 1, total: 1 }]);
  sh(root, "rebase", "--abort");
  sh(root, "switch", "-q", "--detach");
  const detached = await repo.snapshot(".");
  assert.deepEqual([detached.branch, detached.operation, detached.head?.length], [null, null, 40]);
});

test("列出独立仓库，有改动的在前，跳过 node_modules 和太深的目录", async t => {
  const root = init(temp(t), { ".gitignore": "/daemon/\n/desktop/\nnode_modules/\n" });
  init(join(root, "daemon"));
  init(join(root, "desktop"));
  init(join(root, "plugins/memory"));
  init(join(root, "node_modules/x"));
  init(join(root, "1/2/3/4"));
  sh(root, "worktree", "add", "-q", join(root, "tree"));
  write(join(root, "desktop"), "a.txt", "changed\n");
  rmSync(join(root, "1/2/3/4/.git/HEAD"));
  const infos = async () => (await scan(root)).repos.map(({ info }) => [info.id, info.kind, info.changes > 0]);
  assert.deepEqual(await infos(), [[".", "root", true], ["desktop", "nested", true], ["daemon", "nested", false],
    ["tree", "worktree", false], ["plugins/memory", "nested", false]]);
  // 未跟踪的独立仓库只作说明，不能暂存进来。
  const repo = await open(root);
  const nested = (await repo.status()).groups.untracked.find(file => file.path === "plugins/memory/")!;
  assert.deepEqual([nested.repository, nested.canDiscard], [true, false]);
  await assert.rejects(repo.stage(["plugins/memory/"]), fails("gone"));

  const plain = temp(t);
  assert.deepEqual((await scan(plain)).repos, []);
});

test("坏掉的仓库显示原因，仓库的子目录只看自己", async t => {
  const root = init(temp(t), { "app/a.txt": "1\n", "lib/b.txt": "1\n" });
  write(root, "app/a.txt", "2\n");
  write(root, "lib/b.txt", "2\n");
  sh(root, "add", "lib/b.txt");
  const { repos: [found] } = await scan(join(root, "app"));
  assert.deepEqual([found!.repo!.prefix, found!.info.changes], ["app/", 1]);
  const snapshot = await found!.repo!.snapshot(".");
  assert.deepEqual([snapshot.groups.unstaged.files.map(file => file.path), snapshot.groups.staged.total, snapshot.outsideStaged], [["app/a.txt"], 0, 1]);
  await assert.rejects(found!.repo!.unstage(["lib/b.txt"]), fails("gone"));

  init(join(root, "app/broken"));
  renameSync(join(root, "app/broken/.git"), join(root, "app/broken/saved"));
  write(root, "app/broken/.git", "gitdir: /nowhere\n");
  const broken = (await scan(join(root, "app"))).repos.find(({ info }) => info.id === "broken")!;
  assert.match(broken.info.error!, /not a git repository/);
  // 任务目录自己的仓库坏了也要说明，不能当成没有仓库。
  assert.match((await scan(join(root, "app/broken"))).repos[0]!.info.error!, /not a git repository/);
});

test("子模块标明是提交变了还是里面有改动", async t => {
  const base = temp(t);
  const lib = init(join(base, "lib"));
  const root = init(join(base, "work"));
  sh(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
  sh(root, "commit", "-qm", "add lib");
  write(root, "lib/a.txt", "dirty\n");
  const repo = await open(root);
  const entry = async () => (await repo.status()).groups.unstaged[0]!;
  assert.deepEqual([(await entry()).submodule, (await entry()).canDiscard], [{ commits: false, dirty: true }, false]);
  sh(join(root, "lib"), "commit", "-qam", "next");
  assert.deepEqual((await entry()).submodule, { commits: true, dirty: false });
  assert.match((await repo.diff("unstaged", "lib")).patch, /^\+Subproject commit/m);
  assert.equal((await scan(root)).repos.find(({ info }) => info.id === "lib")!.info.kind, "submodule");
  await repo.stage(["lib"]);
  assert.deepEqual(await paths(repo, "staged"), ["lib"]);
});

test("凭据不外露，失败原因能识别，不等待输入", async t => {
  assert.equal(redact("fatal: 'https://user:ghp_x@github.com/a/b.git/' and ssh://git@host/x"), "fatal: 'https://***@github.com/a/b.git/' and ssh://***@host/x");
  assert.equal(reason("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), "auth");
  assert.equal(reason("git@github.com: Permission denied (publickey)."), "auth");
  assert.equal(reason("fatal: Unable to create '/x/.git/index.lock': File exists."), "locked");
  const env = environment({ LC_ALL: "zh_CN.UTF-8", ELECTRON_RUN_AS_NODE: "1", PATH: "/bin" });
  assert.deepEqual([env.LANG, env.LC_ALL, env.ELECTRON_RUN_AS_NODE, env.GIT_TERMINAL_PROMPT], ["zh_CN.UTF-8", undefined, undefined, "0"]);

  // 用户配置的 ssh 命令保留，只加上禁止询问。
  const root = init(temp(t));
  write(root, "bin/ssh", "#!/bin/sh\necho \"args: $@\" >&2\necho 'Permission denied (publickey).' >&2\nexit 255\n");
  chmodSync(join(root, "bin/ssh"), 0o755);
  sh(root, "config", "core.sshCommand", join(root, "bin/ssh") + " -v");
  sh(root, "remote", "add", "origin", "ssh://git@example.invalid/x.git");
  const repo = await open(root);
  const { code, output } = await finish(repo, changed => repo.fetch(changed));
  assert.equal(code, "auth");
  assert.match(output, /args: -v -o BatchMode=yes/);
});
