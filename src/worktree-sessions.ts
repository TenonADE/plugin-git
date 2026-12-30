import { resolve } from "node:path";
import type { PluginContext, Session } from "@tenonade/protocol";
import { redact } from "./git.ts";
import { readSession } from "./rpc.ts";
import type { Repo } from "./repo.ts";
import type { Related } from "./worktrees.ts";

// 仅查打开面板的会话和它在本机的委派。网页不能提供要查的会话 ID。
export async function relatedSessions(context: PluginContext, repoId: string, { root, prefix }: Pick<Repo, "root" | "prefix">, paths: Set<string>,
  read = readSession): Promise<Related[]> {
  const { sessionId } = context;
  if (!sessionId) return [];
  // 项目可能是仓库的子目录，也可能包含多个仓库。两端都换算到当前面板的目录范围再比较。
  const scopes = new Map([...paths].map(path => [resolve(path, prefix), path]));
  const candidates = new Map([[sessionId, root]]);
  const tree = await read({ type: "GetDelegationTree", sessionId }).catch(() => undefined);
  for (const edge of tree?.delegations ?? []) {
    if (!edge.childSessionId || edge.targetPeerId || edge.deviceId !== tree!.rootDeviceId) continue;
    const base = edge.workspace?.path ?? (edge.projectId === context.projectId ? context.projectRoot : undefined);
    if (!base) continue;
    const path = scopes.get(resolve(base, repoId));
    if (path) candidates.set(edge.childSessionId, path);
  }
  const result: Related[] = [];
  for (const [id, path] of candidates) {
    const snapshot = await read({ type: "GetSnapshot", sessionId: id, limit: 1 }).catch(() => undefined);
    const chat = snapshot?.entities.find((entity): entity is Session => entity.type === "Session" && entity.id === id);
    if (!chat || chat.archived) continue;
    if (id !== sessionId && chat.workspace && scopes.get(resolve(chat.workspace.path, repoId)) !== path) continue;
    const active = !!chat.background || snapshot!.entities.some(item => item.type === "Turn" && item.status === "running");
    result.push({ path, session: { id, title: chat.title && redact(chat.title), active, current: id === sessionId } });
  }
  return result;
}
