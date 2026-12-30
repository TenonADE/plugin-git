import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { History } from "../src/history.ts";
import { scan } from "../src/scan.ts";
import { fileTree, graphRows } from "../ui/graph.ts";
import { gitEnv, init, sh, temp, write } from "./helpers.ts";

Object.assign(process.env, gitEnv);

async function open(path: string) {
  return (await scan(path)).repos.find(({ info }) => info.id === ".")!.repo!;
}

test("分支、远端跟踪分支、附注标签和游离 HEAD 按拓扑排序，详情包含真实父子和所在分支", async t => {
  const root = init(temp(t));
  const first = sh(root, "rev-parse", "HEAD");
  sh(root, "switch", "-qc", "topic");
  write(root, "topic", "feature\n");
  sh(root, "add", "topic");
  sh(root, "commit", "-qm", "feature", "--author=Alice <alice@example.com>");
  const topic = sh(root, "rev-parse", "HEAD");
  sh(root, "tag", "-a", "v1", "-m", "release");
  sh(root, "update-ref", "refs/remotes/origin/topic", topic);
  sh(root, "switch", "-q", "main");
  sh(root, "commit", "--allow-empty", "-qm", "other");
  const other = sh(root, "rev-parse", "HEAD");
  sh(root, "merge", "--no-ff", "topic", "-m", "merged");
  const merged = sh(root, "rev-parse", "HEAD");
  sh(root, "switch", "--detach", "-q", first);
  sh(root, "commit", "--allow-empty", "-qm", "draft");
  const repo = await open(root);
  const history = new History();
  const { commits, branches } = await history.read(repo, {});
  assert.equal(commits.length, 5);
  assert.equal(commits.at(-1)?.hash, first);
  assert.deepEqual(commits.find(c => c.hash === merged)?.parents, [other, topic]);
  assert.deepEqual(commits.find(c => c.hash === topic)?.refs, ["refs/heads/topic", "refs/remotes/origin/topic", "refs/tags/v1"]);
  assert.deepEqual(branches, ["refs/heads/main", "refs/heads/topic", "refs/remotes/origin/topic"]);
  const detail = await repo.commitDetail(topic);
  assert.equal(detail.email, "alice@example.com");
  assert.deepEqual(detail.branches, branches);
  assert.deepEqual(detail.children, [merged]);
  assert.deepEqual([detail.additions, detail.deletions], [1, 0]);
  assert.deepEqual(new Set((await repo.commitDetail(first)).children), new Set([topic, other, commits.find(c => c.subject === "draft")!.hash]));
  for (const filters of [{ query: "FEATURE" }, { author: "alice" }, { query: topic.slice(0, 8) }, { path: "topic" }]) {
    assert.deepEqual((await history.read(repo, filters)).commits.map(c => c.hash), [topic], JSON.stringify(filters));
  }
  assert.deepEqual((await history.read(repo, { branch: "refs/remotes/origin/topic" })).commits.map(c => c.hash), [topic, first]);
  assert.deepEqual((await history.read(repo, { branch: "--all" })).commits, []);
  assert.deepEqual((await history.read(repo, { since: Math.ceil(Date.now() / 1000) + 600 })).commits, []);
  assert.deepEqual((await history.read(repo, { until: 10000000 })).commits, []);
});

test("翻页使用首屏固定的起点，切筛选后旧游标失效，空仓库正常返回", async t => {
  const root = init(temp(t), {});
  const repo = await open(root);
  const history = new History();
  assert.deepEqual((await history.read(repo, {})).commits, []);
  for (let i = 0; i < 52; i++) sh(root, "commit", "-qm", "commit-" + i, "--allow-empty");
  const first = await history.read(repo, {});
  assert.equal(first.more, true);
  assert.equal(first.commits.length, 50);
  sh(root, "commit", "--allow-empty", "-qm", "new");
  const older = await history.read(repo, {}, first.cursor);
  assert.deepEqual(older.commits.map(c => c.subject), ["commit-1", "commit-0"]);
  assert.equal(older.more, false);
  await history.read(repo, { query: "new" });
  await assert.rejects(history.read(repo, {}, first.cursor), { code: "changed" });
});

test("十六进制说明和提交号同时命中，详情与列表都显示提交时间", async t => {
  const root = init(temp(t));
  const id = sh(root, "rev-parse", "HEAD");
  const query = id.slice(0, 6);
  sh(root, "commit", "--allow-empty", "--date=2015-03-01T00:00:00Z", "-qm", "revert " + query);
  const repo = await open(root);
  const { commits } = await new History().read(repo, { query });
  assert.deepEqual(commits.map(c => c.hash), [sh(root, "rev-parse", "HEAD"), id]);
  assert.equal((await repo.commitDetail(commits[0]!.hash)).date, commits[0]!.date);
});

test("字面路径和重命名都不能绕过会话子目录，树与平铺共用原路径", async t => {
  const root = init(temp(t), { "src/lib/a": "a\n", "private": "b\n" });
  sh(root, "mv", "src/lib/a", "src/lib/b");
  write(root, "private", "new\n");
  sh(root, "commit", "-qam", "rename");
  const repo = await open(join(root, "src"));
  const history = new History();
  const page = await history.read(repo, { path: "lib/b" });
  const id = page.commits[0]!.hash;
  const detail = await repo.commitDetail(id);
  const { root: tree, paths } = fileTree(detail.files.files, repo.prefix);
  assert.deepEqual(paths, ["src/lib/"]);
  assert.equal(tree.folders.get("lib")?.files[0]?.path, "src/lib/b");
  assert.match((await repo.commitDiff(id, "src/lib/b", "src/lib/a")).patch, /rename from src\/lib\/a/);
  await assert.rejects(repo.commitDiff(id, "private"), { code: "gone" });
  await assert.rejects(repo.commitDiff(id, "src/lib/b", "private"), { code: "gone" });
  for (const path of ["../private", "/private", ":(top)private", "lib/../a"]) {
    await assert.rejects(history.read(repo, { path }), { code: "outside" });
  }
  assert.deepEqual((await history.read(repo, { path: "*" })).commits, []);
});

test("分叉线延续首父，在共同祖先合回同一条线，筛选不会虚构连线", () => {
  const commits = [["M", "A", "B"], ["B", "P"], ["A", "P"], ["P"]].map(([hash, ...parents]) =>
    ({ hash, parents, refs: [], date: "", subject: hash, author: "" }));
  const { width, rows } = graphRows(commits, false);
  assert.equal(width, 2);
  assert.deepEqual(rows.map(r => r.column), [0, 1, 0, 0]);
  assert.deepEqual(rows[2]!.through, [{ from: 1, to: 0, color: 1 }]);
  assert.deepEqual(rows[0]!.parents.map(p => p.color), [0, 1]);
  assert.equal(rows[1]!.through[0]?.color, 0);
  assert.equal(rows[2]!.parents[0]?.to, rows[3]!.column);
  assert.equal(rows[3]!.parents.length, 0);
  assert.deepEqual(graphRows([commits[0]!, commits[3]!], false).rows[0]!.parents, []);
});
