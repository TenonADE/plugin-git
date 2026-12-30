import type { GetDelegationTree, GetSnapshot, DelegationTree, Snapshot } from "@tenonade/protocol";
import { checkPluginRpcResult, type HostRequest, type PluginRpcId, type PluginRpcMessage, type PluginRpcRequest } from "@tenonade/protocol/plugin-rpc";
import type { Frame, ToPage } from "./messages.ts";

type PanelMessage = Extract<PluginRpcRequest, { method: "host.panelMessage" }>;

export function send(message: PluginRpcMessage) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

const pending = new Map<PluginRpcId, PromiseWithResolvers<unknown> & { request: PanelMessage | HostRequest }>();
let nextId = 0;

export function receive(reply: Exclude<PluginRpcMessage, { method: string }>) {
  const waiter = reply.id !== null && pending.get(reply.id);
  if (!waiter) return;
  pending.delete(reply.id!);
  if ("error" in reply) return waiter.reject(new Error(reply.error.message));
  try {
    checkPluginRpcResult(waiter.request, reply.result);
    waiter.resolve(reply.result);
  } catch (error) {
    waiter.reject(error);
  }
}

function call(request: PanelMessage | HostRequest) {
  const waiter = Promise.withResolvers<unknown>();
  pending.set(request.id, { request, ...waiter });
  send(request);
  return waiter.promise;
}

export function readSession<C extends GetSnapshot | GetDelegationTree>(command: C) {
  return call({ jsonrpc: "2.0", method: "host.request", id: ++nextId, params: { command } }) as Promise<C extends GetSnapshot ? Snapshot : DelegationTree>;
}

function panelMessage(streamId: string, frame: Frame) {
  return call({ jsonrpc: "2.0", method: "host.panelMessage", id: ++nextId, params: { streamId, payload: { ...frame } } });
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
