import type { ComponentChildren, JSX } from "preact";
import { createContext } from "preact";
import { useContext, useEffect, useRef } from "preact/hooks";
import { texts, type Texts } from "./i18n.ts";

export const Locale = createContext<"zh" | "en">("zh");
export const useT = (): Texts => texts[useContext(Locale)];

type ButtonProps = Omit<JSX.IntrinsicElements["button"], "icon"> & { variant?: "primary" | "ghost" | "danger"; icon?: boolean };

export function Button({ variant, icon, class: name, ...props }: ButtonProps) {
  return <button type="button" class={["button", variant, icon && "icon", name].filter(Boolean).join(" ")} {...props} />;
}

export const Spinner = () => <span class="spinner" aria-hidden="true" />;

/** 占满空白处的说明。 */
export function Note({ title, detail, children }: { title: string; detail?: string; children?: ComponentChildren }) {
  return (
    <div class="note" role="status">
      <p class="note-title">{title}</p>
      {detail && <p class="muted">{detail}</p>}
      {children}
    </div>
  );
}

export function Dialog({ title, confirm, danger, onConfirm, onClose, children }: {
  title: string; confirm: string; danger?: boolean; onConfirm(): void; onClose(): void; children: ComponentChildren;
}) {
  const t = useT();
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    element.current!.showModal();
    // 大字号下取消按钮可能在屏幕外，先让人看到标题和会丢失的内容。
    if (MOBILE) element.current!.scrollTop = 0;
  }, []);
  return (
    <dialog ref={element} aria-label={title} onClose={onClose}>
      <h2>{title}</h2>
      <div class="dialog-body">{children}</div>
      <div class="dialog-actions">
        {/* 默认焦点在取消上，误按回车不会执行。 */}
        <Button autofocus onClick={() => element.current!.close()}>{t.cancel}</Button>
        <Button variant={danger ? "danger" : "primary"} onClick={() => { element.current!.close(); onConfirm(); }}>{confirm}</Button>
      </div>
    </dialog>
  );
}

/** 点开的菜单。按 Esc 或点别处关闭，焦点回到按钮。 */
export function Popover({ label, onClose, children }: { label: string; onClose(): void; children: ComponentChildren }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    element.current!.querySelector<HTMLElement>("input,button")?.focus();
    const outside = (event: PointerEvent) => {
      if (!element.current!.contains(event.target as Node) && !(opener?.contains(event.target as Node))) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const blur = () => onClose();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("blur", blur);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  const move = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const items = [...element.current!.querySelectorAll<HTMLElement>("input,button:not(:disabled)")];
    items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus();
  };
  return <div ref={element} class="popover" role="dialog" aria-label={label} onKeyDown={move}>{children}</div>;
}
