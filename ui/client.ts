import type {} from "@tenonade/protocol/panel";
import type { Failure, Frame, Method, Requests, ToPage } from "../src/messages.ts";

const panel = window.tenonPanel;
const waiting = new Map<number, PromiseWithResolvers<unknown>>();
let nextId = 0;

export class RequestError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.detail || failure.code);
    this.failure = failure;
  }
}

export const failureOf = (error: unknown): Failure =>
  error instanceof RequestError ? error.failure : { code: "failed", detail: error instanceof Error ? error.message : String(error) };

export function request<M extends Method>(method: M, params: Requests[M][0]): Promise<Requests[M][1]> {
  const id = ++nextId;
  const waiter = Promise.withResolvers<unknown>();
  waiting.set(id, waiter);
  // 电脑收下了消息也可能没有回最后一帧。交给 App 换通道，不能在原通道重发写请求。
  if (MOBILE) {
    const timer = setTimeout(window.gitFailed, 60_000);
    const clear = () => clearTimeout(timer);
    waiter.promise.then(clear, clear);
  }
  panel.send({ id, method, params: params as never }).catch(error => {
    waiting.delete(id);
    waiter.reject(error);
  });
  return waiter.promise as Promise<Requests[M][1]>;
}

export function listen(handle: (message: Exclude<ToPage, { type: "reply" }>) => void) {
  let text = "";
  panel.onMessage(payload => {
    const { data, last } = payload as unknown as Frame;
    text += data;
    if (!last) return;
    const message: ToPage = JSON.parse(text);
    text = "";
    if (message.type !== "reply") return handle(message);
    const waiter = waiting.get(message.id);
    waiting.delete(message.id);
    if ("error" in message) waiter?.reject(new RequestError(message.error));
    else waiter?.resolve(message.result);
  });
}

/** 面板被切走或窗口最小化时浏览器停止绘制，据此让插件暂停检查，回来时立即刷新。 */
export function reportVisibility() {
  let shown = true;
  let painted = true;
  let requested = false;
  const report = (visible: boolean) => {
    if (visible === shown) return;
    shown = visible;
    request("visible", { visible }).catch(() => {});
  };
  setInterval(() => {
    report(painted);
    painted = false;
    if (requested) return;
    requested = true;
    requestAnimationFrame(() => {
      requested = false;
      painted = true;
      report(true);
    });
  }, 3000);
}
