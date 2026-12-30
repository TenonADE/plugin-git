import assert from "node:assert/strict";
import { chmodSync, existsSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scan } from "../src/scan.ts";
import { gitPath, openWorktree, worktrees } from "../src/worktrees.ts";
import { relatedSessions } from "../src/worktree-sessions.ts";
import { gitEnv, init, sh, temp, write } from "./helpers.ts";
import type { readSession } from "../src/rpc.ts";

Object.assign(process.env, gitEnv);

test("Windows 的 Git 路径按本机分隔符比较，POSIX 路径原样保留", () => {
  assert.equal(gitPath("C:/Dev/my repo", "win32"), "C:\\Dev\\my repo");
  assert.equal(gitPath("/repo/one\\two", "darwin"), "/repo/one\\two");
});

async function open(root: string) {
  return (await scan(root)).repos.find(entry => entry.info.id === ".")!.repo!;
}

test("只读列出当前、主目录、锁定和游离，区分文件变化和提交是否保留", async t => {
  const base = temp(t);
  const root = init(join(base, "root"));
  const detached = join(base, "detached");
  const topic = join(base, "feature worktree");
  sh(root, "worktree", "add", "-q", "--detach", detached);
  sh(root, "worktree", "add", "-q", "-b", "feature", topic);
  sh(root, "worktree", "lock", topic);
  const repo = await open(topic);
  const initial = await worktrees(repo);
  assert.deepEqual(initial.map(t => [t.branch, t.current, t.main, t.locked, t.changes]), [
    ["feature", true, false, true, 0], ["main", false, true, false, 0], [undefined, false, false, false, 0],
  ]);
  assert.equal(initial[2]!.saved, true);
  sh(detached, "commit", "--allow-empty", "-qm", "only here");
  write(detached, "a.txt", "staged\n");
  sh(detached, "add", "a.txt");
  write(detached, "a.txt", "working\n");
  write(detached, "extra", "new\n");
  const before = sh(detached, "status", "--porcelain");
  write(root, ".git/watch.sh", "#!/bin/sh\ntouch '" + join(base, "watch-ran") + "'\n");
  chmodSync(join(root, ".git/watch.sh"), 0o755);
  sh(root, "config", "core.fsmonitor", join(root, ".git/watch.sh"));
  const tree = (await worktrees(repo)).find(t => t.path === detached)!;
  assert.equal(tree.changes, 2);
  assert.equal(tree.saved, false);
  assert.deepEqual(tree.compared, { branch: "main", included: false });
  const reader = await openWorktree(repo, tree.id);
  const groups = await reader.changes();
  assert.equal(groups.unstaged.files[0]?.canDiscard, false);
  assert.equal(groups.untracked.files[0]?.canDiscard, false);
  assert.match((await reader.diff("unstaged", "a.txt")).patch, /\+working/);
  assert.match((await reader.diff("staged", "a.txt")).patch, /\+staged/);
  assert.match((await reader.diff("untracked", "extra")).patch, /\+new/);
  assert.equal(existsSync(join(base, "watch-ran")), false);
  sh(root, "config", "--unset", "core.fsmonitor");
  assert.equal(sh(detached, "status", "--porcelain"), before);
  assert.equal(sh(root, "branch", "--show-current"), "main");
  assert.equal(sh(topic, "branch", "--show-current"), "feature");
});

test("兄弟工作树只读对应子目录，拒绝目录外、失效、移动替换和伪造的工作树", async t => {
  const base = temp(t);
  const root = init(join(base, "project"), { "src/file": "initial", private: "secret" });
  const side = join(base, "side");
  sh(root, "worktree", "add", "--detach", side);
  const repo = await open(join(root, "src"));
  write(side, "private", "updated");
  write(side, "src/file", "updated");
  symlinkSync(join(side, "private"), join(side, "src/link"));
  const tree = (await worktrees(repo)).find(t => t.path === side)!;
  assert.equal(tree.changes, 2);
  const reader = await openWorktree(repo, tree.id);
  assert.deepEqual((await reader.changes()).unstaged.files.map(f => f.path), ["src/file"]);
  assert.doesNotMatch((await reader.diff("untracked", "src/link")).patch, /updated/);
  await assert.rejects(reader.diff("unstaged", "private"), { code: "gone" });
  await assert.rejects(openWorktree(repo, side), { code: "gone" });
  await assert.rejects(openWorktree(repo, "a".repeat(64)), { code: "gone" });
  const saved = side + "-moved";
  renameSync(side, saved);
  assert.equal((await worktrees(repo)).find(t => t.id === tree.id)?.prunable, true);
  await assert.rejects(openWorktree(repo, tree.id), { code: "gone" });
  symlinkSync(saved, side);
  await assert.rejects(openWorktree(repo, tree.id), { code: "gone" });
  renameSync(side, side + "-link");
  init(side);
  await assert.rejects(openWorktree(repo, tree.id), { code: "gone" });
  assert.equal((await worktrees(repo)).find(t => t.id === tree.id)?.changes, undefined);
});

test("只关联本机可见的本对话和委派，不按同一个提交号跨工作树关联", async () => {
  const seen: string[] = [];
  const read = (async (command: { type: string; sessionId: string }) => {
    if (command.type === "GetDelegationTree") return { rootDeviceId: "local", delegations: [
      { deviceId: "local", childSessionId: "child", workspace: { path: "/side" } },
      { deviceId: "local", childSessionId: "archived", workspace: { path: "/side" } },
      { deviceId: "remote", childSessionId: "remote", workspace: { path: "/side" } },
      { deviceId: "local", childSessionId: "other", workspace: { path: "/other" } },
    ] };
    seen.push(command.sessionId);
    return { entities: [{ type: "Session", id: command.sessionId, title: command.sessionId, archived: command.sessionId === "archived" },
      { type: "Turn", status: "running" }] };
  }) as typeof readSession;
  const paths = new Set(["/root/repo", "/side/repo"]);
  const location = { root: "/root/repo", prefix: "" };
  const list = await relatedSessions({ sessionId: "parent" }, "repo", location, paths, read);
  assert.deepEqual(list.map(({ path, session }) => [path, session.id, session.current, session.active]),
    [["/root/repo", "parent", true, true], ["/side/repo", "child", false, true]]);
  assert.deepEqual(seen, ["parent", "child", "archived"]);
  assert.deepEqual(await relatedSessions({}, "repo", location, paths, read), []);
});

test("在仓库子目录开启普通对话时，共用该目录的本机委派也能关联", async () => {
  const read = (async (command: { type: string; sessionId: string }) => {
    if (command.type === "GetDelegationTree") return { rootDeviceId: "local", delegations: [
      { deviceId: "local", projectId: "p", childSessionId: "child" },
      { deviceId: "local", projectId: "p", childSessionId: "moved" },
    ] };
    return { entities: [{ type: "Session", id: command.sessionId,
      workspace: { path: command.sessionId === "moved" ? "/repo/other" : "/repo/src" } }] };
  }) as typeof readSession;
  const context = { sessionId: "parent", projectId: "p", projectRoot: "/repo/src" };
  const list = await relatedSessions(context, ".", { root: "/repo", prefix: "src/" }, new Set(["/repo"]), read);
  assert.deepEqual(list.map(item => item.session.id), ["parent", "child"]);
});
