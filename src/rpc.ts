import { checkPluginRpcResult, type PluginRpcId, type PluginRpcMessage, type PluginRpcRequest } from "@tenonade/protocol/plugin-rpc";
import type { Frame, ToPage } from "./messages.ts";

type PanelMessage = Extract<PluginRpcRequest, { method: "host.panelMessage" }>;

export function send(message: PluginRpcMessage) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

const pending = new Map<PluginRpcId, PromiseWithResolvers<void> & { request: PanelMessage }>();
let nextId = 0;

export function receive(reply: Exclude<PluginRpcMessage, { method: string }>) {
  const waiter = reply.id !== null && pending.get(reply.id);
  if (!waiter) return;
  pending.delete(reply.id!);
  if ("error" in reply) return waiter.reject(new Error(reply.error.message));
  try {
    checkPluginRpcResult(waiter.request, reply.result);
    waiter.resolve();
  } catch (error) {
    waiter.reject(error);
  }
}

function panelMessage(streamId: string, frame: Frame): Promise<void> {
  const request: PanelMessage = { jsonrpc: "2.0", method: "host.panelMessage", id: ++nextId, params: { streamId, payload: { ...frame } } };
  const waiter = Promise.withResolvers<void>();
  pending.set(nextId, { request, ...waiter });
  send(request);
  return waiter.promise;
}

/** 一个字符转义后最多 6 字节，这样分段后一帧不会超过 1 MiB。 */
const PART = 128 * 1024;

/** 逐段发送，等网页收下一段再发下一段。上一条发完才发下一条，两条的分段不会混在一起。 */
export function panelSender(streamId: string) {
  let sending: Promise<unknown> = Promise.resolve();
  return (message: ToPage): Promise<void> => {
    const sent = sending.then(async () => {
      const text = JSON.stringify(message);
      for (let at = 0; at < text.length; at += PART) {
        await panelMessage(streamId, { data: text.slice(at, at + PART), last: at + PART >= text.length });
      }
    });
    sending = sent.catch(() => {});
    return sent;
  };
}

export const keepAlive = (active: boolean) => send({ jsonrpc: "2.0", method: "keepAlive", params: { active } });
