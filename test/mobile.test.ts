import assert from "node:assert/strict";
import { test } from "node:test";
import { highlight, languageOf } from "../ui/mobile-highlight.ts";
import { parsePatch } from "../ui/parse.ts";

test("手机高亮保留原文，删除的代码不影响新代码，长行和不支持的语言用纯文本", async () => {
  const { hunks } = parsePatch('@@ -1,2 +1,2 @@\n-/* old\n+const s = "<img src=x>";\n const x = 1;\n');
  const [lines] = await highlight(hunks, languageOf("a.ts")!);
  assert.deepEqual(lines!.map(row => row.map(token => token.content).join("")), hunks[0]!.lines.map(line => line.text));
  assert.ok(lines![2]!.some(token => token.content === "const" && token.htmlStyle?.color === "var(--tn-status-error)"));
  assert.equal(languageOf("a.unknown"), undefined);
  const long = parsePatch("@@ -0,0 +1 @@\n+" + "x".repeat(2001));
  assert.deepEqual(await highlight(long.hunks, "dart"), [[]]);
});
