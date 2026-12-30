// 先装好宿主通道，再启动和桌面共用的面板。插件、对话、通道都由 App 选定。
import "./style.css";
import "./mobile.css";
import type { JsonValue, PanelEnvironment, PanelFromPage, PanelToPage, PluginLink, TenonPanel } from "@tenonade/protocol/panel";

type Init = { type: "init"; environment: PanelEnvironment; target?: PluginLink; state?: JsonValue };
type Incoming = Init | PanelToPage | { type: "back" };
declare global {
  interface Window {
    TenonPanel?: { postMessage(data: string): void };
    gitFailed(): void;
    panelReceive(message: Incoming): void;
  }
}

function post(message: PanelFromPage | { type: "loaded" | "ready" | "close" | "failed" }) {
  const text = JSON.stringify(message);
  if (window.TenonPanel) window.TenonPanel.postMessage(text);
  else window.parent.postMessage(text, "*");
}

let environment: PanelEnvironment;
let onMessage: Parameters<TenonPanel["onMessage"]>[0];
let onEnvironment: Parameters<TenonPanel["onEnvironment"]>[0];
const sending = new Map<number, PromiseWithResolvers<void>>();

function apply(env: PanelEnvironment) {
  environment = env;
  const root = document.documentElement;
  root.lang = env.locale;
  root.dataset.appearance = root.style.colorScheme = env.appearance;
  for (const [key, value] of Object.entries(env.theme)) root.style.setProperty(key, value);
  onEnvironment?.(env);
}

async function install({ environment: env, target, state }: Init) {
  if (window.tenonPanel) return;
  Promise.withResolvers ??= function<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  apply(env);
  window.tenonPanel = {
    ready: Promise.resolve({ context: {}, state }),
    get environment() { return environment; },
    send(payload) {
      const { id } = payload as { id: number };
      const pending = Promise.withResolvers<void>();
      sending.set(id, pending);
      post({ type: "send", id, payload });
      return pending.promise;
    },
    onMessage(listener) { onMessage = listener; post({ type: "ready" }); },
    onEnvironment(listener) { onEnvironment = listener; },
    onOpen(listener) {
      // 初次打开只带草稿。断线时已有完整页面状态，不再跳回最初点击的文件。
      if (target && !(state && typeof state === "object" && "tab" in state)) listener(target);
    },
    update({ state }) { if (state) post({ type: "update", change: { state } }); },
    open(link) { if (link.type === "url" || link.type === "session") post({ type: "open", link }); },
  };
  await import("./main.tsx");
}

function back() {
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (dialog) return dialog.close();
  if (document.querySelector(".popover")) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    return;
  }
  const history = document.querySelector<HTMLButtonElement>(".back button");
  if (history) return history.click();
  post({ type: "close" });
}

window.gitFailed = () => post({ type: "failed" });
window.panelReceive = message => {
  switch (message.type) {
    case "init": return void install(message).catch(() => post({ type: "failed" }));
    case "environment": return apply(message.environment);
    case "back": return back();
    case "sent": {
      const pending = sending.get(message.id);
      sending.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error));
      else pending?.resolve();
      break;
    }
    case "message":
      try {
        onMessage(message.payload);
        post({ type: "received" });
      } catch { post({ type: "failed" }); }
      break;
  }
};
if (window.parent !== window) window.addEventListener("message", event => {
  if (event.source === window.parent && typeof event.data === "string") window.panelReceive(JSON.parse(event.data));
});
post({ type: "loaded" });
