import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

// 保留底下的文件列表，关闭后原来的焦点和滚动位置都还在。
export function MobileDiff({ path, status, onBack, children }: {
  path: string; status: string; onBack(): void; children: ComponentChildren;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog class="mobile-diff" aria-label={path} ref={dialog} onClose={onBack}>
      <header><bdi>{path}</bdi>{status && <span class="tag">{status}</span>}</header>
      {children}
    </dialog>
  );
}
