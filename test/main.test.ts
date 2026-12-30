import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { decodePluginManifest } from "@tenonade/protocol/plugin-manifest";
import { decodePluginRpc } from "@tenonade/protocol/plugin-rpc";
import type { Diff, Frame, Method, Requests, Snapshot, ToPage } from "../src/messages.ts";
import { gitEnv, init, sh, temp, withRemote, write } from "./helpers.ts";

test("清单按需启动，不注入工具或说明", () => {
  const { activation, contributes } = decodePluginManifest(JSON.parse(readFileSync("tenon-plugin.json", "utf8")));
  assert.equal(activation, "onDemand");
  assert.deepEqual(Object.keys(contributes).sort(), ["openers", "panels"]);
});

/** 启动真实入口进程，扮演宿主和网页。 */
function start(t: TestContext) {
  const child = spawn(process.execPath, ["src/main.ts"], { env: { ...process.env, ...gitEnv }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const messages: ToPage[] = [];
  const notes: unknown[] = [];
  const replies = new Map<unknown, (value: any) => void>();
  let wake = () => {};
  let largest = 0;
  let text = "";
  let nextId = 0;
  const send = (frame: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
  createInterface({ input: child.stdout }).on("line", line => {
    largest = Math.max(largest, Buffer.byteLength(line));
    const message = decodePluginRpc(JSON.parse(line));
    if (!("method" in message)) return replies.get(message.id)?.(message);
    if (message.method === "host.request") {
      const { command } = message.params;
      if (command.type === "GetDelegationTree") {
        return void send({ id: message.id, result: { type: "DelegationTree", rootSessionId: command.sessionId,
          rootRuntimeId: "rt", rootDeviceId: "local", delegations: [] } });
      }
      if (command.type === "GetSnapshot") {
        const session = { type: "Session", id: command.sessionId, title: "查看改动", projectId: "p", runtimeId: "rt",
          kind: "main", readOnly: false, canDelegate: true, config: {} };
        return void send({ id: message.id, result: { type: "Snapshot", sessionId: command.sessionId, cursor: 1, entities: [session], items: [] } });
      }
    }
    if (message.method !== "host.panelMessage") return void notes.push(message);
    const { data, last } = message.params.payload as unknown as Frame;
    send({ id: message.id, result: null });
    text += data;
    if (!last) return;
    const page: ToPage = JSON.parse(text);
    text = "";
    if (page.type === "reply") replies.get("page" + page.id)?.(page);
    messages.push(page);
    wake();
  });
  const wait = (id: unknown) => new Promise<any>(resolve => replies.set(id, resolve));
  return {
    notes, send, largest: () => largest,
    call(method: string, params: object) {
      const reply = wait("h" + ++nextId);
      send({ id: "h" + nextId, method, params });
      return reply;
    },
    async page<M extends Method>(method: M, params: Requests[M][0]): Promise<Requests[M][1]> {
      const reply = wait("page" + ++nextId);
      send({ method: "panel.message", params: { streamId: "s", payload: { id: nextId, method, params } } });
      const { result, error } = await reply;
      if (error) throw Object.assign(new Error(error.code), error);
      return result;
    },
    async snapshot(match: (snapshot: Snapshot) => boolean): Promise<Snapshot> {
      for (;;) {
        const found = messages.findLast(message => message.type === "snapshot");
        if (found?.type === "snapshot" && match(found.snapshot)) return found.snapshot;
        await new Promise<void>(resolve => { wake = resolve; });
      }
    },
  };
}

test("工作树通道只接收读请求，关联当前会话，兄弟工作树不能当成可写仓库", { timeout: 10_000 }, async t => {
  const base = temp(t);
  const root = init(join(base, "project"));
  const other = join(base, "other");
  sh(root, "worktree", "add", "--detach", other);
  write(other, "a.txt", "updated\n");
  const host = start(t);
  await host.call("initialize", { api: 1, dataDir: base });
  const context = { sessionId: "chat", cwd: root, projectRoot: root, projectId: "p" };
  await host.call("panel.open", { streamId: "s", viewId: "git", context });
  await host.page("start", {});
  const [current, side] = await host.page("worktrees", { repo: "." });
  assert.deepEqual(current!.sessions, [{ id: "chat", title: "查看改动", active: false, current: true }]);
  assert.equal(side!.changes, 1);
  const where = { repo: ".", tree: side!.id };
  assert.equal((await host.page("worktreeChanges", where)).unstaged.total, 1);
  assert.match((await host.page("worktreeDiff", { ...where, group: "unstaged", path: "a.txt" })).patch, /\+updated/);
  for (const repo of [other, side!.id]) {
    await assert.rejects(host.page("stage", { repo, paths: ["a.txt"] }), { code: "gone" });
  }
  assert.equal(sh(other, "diff", "--cached", "--name-only"), "");
});

test("自动刷新、长内容分段、提交和推送断开后仍能取回结果", { timeout: 15_000 }, async t => {
  const base = temp(t);
  const { repo } = withRemote(base);
  init(join(repo, "nested"), {});
  const host = start(t);
  const context = { cwd: repo, projectRoot: repo, projectId: "p", locale: "zh" };
  await host.call("initialize", { api: 1, dataDir: base });
  assert.equal((await host.call("panel.open", { streamId: "s", viewId: "git", context })).result, null);
  await host.page("start", {});
  const first = await host.snapshot(() => true);
  assert.equal(first.groups.unstaged.total, 0);

  // 没有请求也会发现变化，同一个文件再改一次也能发现。
  write(repo, "a.txt", "中\u0001\"\n".repeat(200_000));
  const changed = await host.snapshot(snapshot => snapshot.groups.unstaged.total === 1);
  // 两条长回复和其他消息同时发出，分段不能混在一起。
  const read = () => host.page("diff", { repo: ".", group: "unstaged", path: "a.txt" });
  const [diff, same]: [Diff, Diff, unknown, unknown] = await Promise.all([read(), read(), host.page("log", { repo: ".", skip: 0 }), host.page("refresh", {})]);
  assert.deepEqual(same, diff);
  assert.ok(diff.patch.length > 1_000_000);
  assert.ok(host.largest() < 1024 * 1024);
  write(repo, "a.txt", "small\n");
  await host.snapshot(({ groups }) => groups.unstaged.files[0]?.stamp !== changed.groups.unstaged.files[0]!.stamp);

  // 从任务里点开改动：相对和绝对路径都认，目录外的拒绝。
  assert.deepEqual(await host.page("locate", { path: join(repo, "a.txt") }), { repo: ".", path: "a.txt", group: "unstaged" });
  write(repo, "nested/x.txt", "x\n");
  assert.deepEqual(await host.page("locate", { path: "nested/x.txt" }), { repo: "nested", path: "x.txt", group: "untracked" });
  await assert.rejects(host.page("locate", { path: "../other/a.txt" }), { code: "outside" });
  await assert.rejects(host.page("diff", { repo: "../other", group: "unstaged", path: "a.txt" }), { code: "gone" });

  await host.page("stage", { repo: ".", paths: ["a.txt"] });
  const { version } = await host.snapshot(({ groups }) => groups.staged.total === 1);
  write(repo, ".git/hooks/pre-commit", "#!/bin/sh\nsleep 1\n");
  chmodSync(join(repo, ".git/hooks/pre-commit"), 0o755);
  await host.page("commit", { repo: ".", message: "small", version });
  await host.snapshot(({ op }) => op?.kind === "commit" && op.state === "running");
  host.send({ method: "panel.close", params: { streamId: "s", reason: "detached" } });
  await host.call("panel.open", { streamId: "s", viewId: "git", context });
  await host.page("start", { repo: "." });
  const committed = await host.snapshot(({ op }) => op?.state === "done");
  assert.equal(committed.ahead, 1);
  assert.equal(committed.op?.message, "small");
  const located = await host.page("locate", { path: "a.txt" });
  assert.deepEqual([located.group, located.commit?.subject], [undefined, "small"]);

  write(repo, ".git/hooks/pre-push", "#!/bin/sh\nsleep 1\n");
  chmodSync(join(repo, ".git/hooks/pre-push"), 0o755);
  await host.page("push", { repo: ".", plan: committed.push!, confirmed: true });
  host.send({ method: "panel.close", params: { streamId: "s", reason: "detached" } });
  await host.call("panel.open", { streamId: "s", viewId: "git", context });
  await host.page("start", { repo: "." });
  assert.equal((await host.snapshot(({ op }) => op?.kind === "push" && op.state === "done")).ahead, 0);
  assert.deepEqual(host.notes.map(note => (note as { params: unknown }).params), [{ active: true }, { active: false }, { active: true }, { active: false }]);
});
