import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileList, Group } from "../src/messages.ts";
import { parsePullRequest } from "../src/pull-request.ts";
import { ago, texts } from "../ui/i18n.ts";
import { highlight, languageOf } from "../ui/highlight.ts";
import { firstLines, followOpen, parsePatch } from "../ui/parse.ts";

const patch = `diff --git a/a.sql b/a.sql
--- a/a.sql
+++ b/a.sql
@@ -1,3 +1,3 @@ select
 keep
--- old comment
+++ new
 end
\\ No newline at end of file
@@ -10 +10,2 @@
-x
+y
+@@ -1 +1 @@
`;

test("按行数解析 diff，内容像文件头也不认错", () => {
  const { hunks, lines, binary } = parsePatch(patch);
  assert.deepEqual([lines, binary, hunks.length], [7, false, 2]);
  assert.deepEqual(hunks[0]!.lines, [
    { kind: "context", text: "keep", number: 1 }, { kind: "delete", text: "-- old comment", number: 2 },
    { kind: "add", text: "++ new", number: 2 }, { kind: "context", text: "end", number: 3 },
  ]);
  assert.equal(hunks[1]!.lines[2]!.text, "@@ -1 +1 @@");
  assert.deepEqual(firstLines(hunks, 5).map(hunk => hunk.lines.length), [4, 1]);
  assert.equal(parsePatch("diff --git a/x b/x\nBinary files a/x and b/x differ\n").binary, true);
  assert.deepEqual(parsePatch("diff --git a/x b/x\nold mode 100644\nnew mode 100755\n").mode, ["100644", "100755"]);
});

test("高亮结果和行一一对应", async () => {
  const { hunks } = parsePatch("@@ -1,2 +1,2 @@\n const a = 1;\n-/* old\n+let b = `x`;\n");
  const [tokens] = await highlight(hunks, languageOf("x/a.mts")!);
  assert.deepEqual(tokens!.map(line => line.map(token => token.content).join("")), hunks[0]!.lines.map(line => line.text));
  assert.equal(languageOf("Makefile"), undefined);
  assert.equal(languageOf("constructor"), undefined);
});

test("暂存后展开的文件跟到新分组，处理完的收起", () => {
  const list = (...names: string[]): FileList => ({ total: names.length, files: names.map(path => ({ path, status: "modified", stamp: "", canDiscard: true })) });
  const groups: Record<Group, FileList> = { conflicts: list(), staged: list("a:b"), unstaged: list("c"), untracked: list() };
  assert.deepEqual([...followOpen(new Set(["unstaged:a:b", "unstaged:c", "untracked:gone"]), groups)], ["staged:a:b", "unstaged:c"]);
});

test("合并请求的状态和检查结果", () => {
  const view = parsePullRequest({
    number: 7, title: "t", url: "https://github.com/a/b/pull/7", state: "OPEN", isDraft: false, reviewDecision: "CHANGES_REQUESTED", mergeable: "CONFLICTING",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://x/1" },
      { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: "" },
      { __typename: "StatusContext", context: "deploy", state: "SUCCESS", targetUrl: "javascript:1" },
    ],
  });
  assert.deepEqual([view.state, view.review, view.conflicting], ["open", "changes", true]);
  assert.deepEqual(view.checks, [{ name: "test", state: "failed", url: "https://x/1" }, { name: "lint", state: "pending" }, { name: "deploy", state: "passed" }]);
});

test("英文界面没有中文，两种语言都有相对时间", () => {
  const collect = (value: unknown): string => typeof value === "function" ? value({ kind: "rebase", step: 1, total: 2 }, 2) ?? "" :
    typeof value === "object" && value ? Object.values(value).map(collect).join("\n") : String(value);
  const { ahead, behind, diverged, operation, ...plain } = texts.en;
  assert.doesNotMatch(collect({ ahead, behind, diverged, operation, ...plain }), /\p{Script=Han}/u);
  const now = Date.parse("2026-01-10T12:00:00Z");
  assert.deepEqual([ago("2026-01-10T11:58:00Z", "zh", now), ago("2026-01-09T10:00:00Z", "en", now)], ["2分钟前", "yesterday"]);
});
