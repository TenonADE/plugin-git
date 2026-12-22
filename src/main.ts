import { createInterface } from "node:readline";
import { decodePluginRpc, type PluginRpcRequest } from "@tenonade/protocol/plugin-rpc";
import type { ToPlugin } from "./messages.ts";
import { Panel } from "./panel.ts";
import type { Repo } from "./repo.ts";
import { keepAlive, receive, send, sendToPanel } from "./rpc.ts";
import { openRepos } from "./scan.ts";

const panels = new Map<string, Panel>();
let active = false;

function changed(repo: Repo) {
  for (const panel of panels.values()) {
    if (panel.watches(repo)) void panel.refresh().catch(() => {});
  }
  // 面板关掉后，提交和推送也要做完。
  const running = [...openRepos()].some(({ op }) => op?.state === "running");
  if (running !== active) keepAlive(active = running);
}

function open({ streamId, context }: Extract<PluginRpcRequest, { method: "panel.open" }>["params"]) {
  if (!context.cwd) throw new Error("This panel needs a project folder on this computer");
  panels.set(streamId, new Panel(context.cwd, message => sendToPanel(streamId, message), changed));
  return null;
}

function dispatch(request: PluginRpcRequest) {
  switch (request.method) {
    case "initialize":
      return null;
    case "panel.open":
      return open(request.params);
    case "shutdown":
      for (const repo of openRepos()) repo.cancel();
      return null;
    default:
      throw new Error("Unsupported method");
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = decodePluginRpc(JSON.parse(line));
  if (!("method" in message)) {
    receive(message);
  } else if (message.method === "panel.message") {
    // 面板关闭后回复送不到，不用处理。
    panels.get(message.params.streamId)?.receive(message.params.payload as unknown as ToPlugin).catch(() => {});
  } else if (message.method === "panel.close") {
    panels.get(message.params.streamId)?.close();
    panels.delete(message.params.streamId);
  } else if ("id" in message) {
    const { id } = message;
    try {
      send({ jsonrpc: "2.0", id, result: dispatch(message) });
    } catch (error) {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: (error as Error).message } });
    }
  }
}
