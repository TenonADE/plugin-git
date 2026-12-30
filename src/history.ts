import { randomUUID } from "node:crypto";
import { git, GitError, redact, run } from "./git.ts";
import type { Commit, GraphPage, HistoryFilters } from "./messages.ts";
import type { Repo } from "./repo.ts";

const PAGE = 50;
export const validHash = (hash: string) => typeof hash === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash);
const refFormat = "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(symref)";

// 只读本地引用。排除符号引用（例如 origin/HEAD）、非提交标签和 stash。
async function references(root: string) {
  const [head, names] = await Promise.all([
    run("git", ["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: root }),
    git(root, ["for-each-ref", refFormat, "refs/heads", "refs/remotes", "refs/tags"]),
  ]);
  const refs = new Map<string, string>();
  const labels = new Map<string, string[]>();
  const tips = new Set<string>();
  const current = head.stdout.trim();
  if (validHash(current)) tips.add(current);
  for (const row of names.stdout.split("\n")) {
    const [name, type, id, peeledType, peeled, symbolic] = row.split("\0");
    const hash = type === "commit" ? id : peeledType === "commit" ? peeled : undefined;
    if (symbolic || !hash || !validHash(hash)) continue;
    tips.add(hash);
    if (!name.startsWith("refs/tags/")) refs.set(name, hash);
    const list = labels.get(hash) ?? [];
    list.push(name);
    labels.set(hash, list);
  }
  return { refs, labels, tips: [...tips] };
}

function argumentsFor({ query, author, since, until, path }: HistoryFilters) {
  const args = ["--fixed-strings", "--regexp-ignore-case"];
  for (const text of [query, author, path]) {
    if (text !== undefined && (typeof text !== "string" || /[\0\r\n]/.test(text))) throw new GitError("gone");
  }
  if (path && (/[\\:]/.test(path) || path.startsWith("~") || path.split("/").some(part => !part || part === ".." || part === "."))) {
    throw new GitError("outside");
  }
  for (const time of [since, until]) {
    if (time !== undefined && (!Number.isSafeInteger(time) || time < 0 || time > 253402300799)) throw new GitError("gone");
  }
  if (since !== undefined) args.push("--since-as-filter=" + new Date(since * 1000).toISOString());
  if (until !== undefined) args.push("--until=" + new Date(until * 1000).toISOString());
  if (author) args.push("--author=" + author);
  if (query && !isId(query)) args.push("--grep=" + query);
  return args;
}

const isId = (text: string) => /^[0-9a-f]{4,64}$/i.test(text);
type Selection = Awaited<ReturnType<typeof references>> & { args: string[]; scope: string[]; matches?: string[] };

async function select(repo: Repo, filters: HistoryFilters): Promise<Selection> {
  const args = argumentsFor(filters);
  const path = repo.prefix + (filters.path || "");
  const scope = path ? ["--", path] : ["--"];
  const refs = await references(repo.root);
  const tip = filters.branch && refs.refs.get(filters.branch);
  const tips = filters.branch ? tip ? [tip] : [] : refs.tips;
  const selection: Selection = { ...refs, args, scope, tips };
  if (tips.length && filters.query && isId(filters.query)) {
    // 在同一组起点和筛选范围内匹配提交号，不把用户输入交给 Git 解析成修订表达式。
    const query = filters.query.toLowerCase();
    const ids = (...extra: string[]) => git(repo.root, ["rev-list", "--topo-order", ...args, ...extra, "--stdin", ...scope],
      { input: tips.join("\n") });
    const [ordered, messages] = await Promise.all([ids(), ids("--grep=" + query)]);
    if (ordered.truncated || messages.truncated) throw new GitError("failed");
    const mentioned = new Set(messages.stdout.split("\n"));
    selection.matches = ordered.stdout.split("\n").filter(id => id && (id.startsWith(query) || mentioned.has(id)));
  }
  return selection;
}

async function page(root: string, { labels, tips, matches, args, scope }: Selection, skip: number) {
  const commits: Commit[] = [];
  if (!tips.length || matches && !matches.length) return commits;
  // log --stdin 会重新开启历史遍历。按提交号命中时直接给出本页的完整 ID。
  const revisions = matches ? ["--no-walk=unsorted", ...matches.slice(skip, skip + PAGE + 1), "--"]
    : ["--topo-order", "--parents", ...args, "--max-count=" + (PAGE + 1), "--skip=" + skip, "--stdin", ...scope];
  const { stdout, truncated } = await git(root, ["log", "-z", "--no-show-signature", "--no-notes",
    "--format=%H%x00%P%x00%an%x00%cI%x00%s", ...revisions], matches ? {} : { input: tips.join("\n") });
  if (truncated) throw new GitError("failed");
  const parts = stdout.split("\0");
  for (let i = 0; i + 4 < parts.length; i += 5) {
    const hash = parts[i];
    commits.push({ hash, parents: parts[i + 1].split(" ").filter(Boolean), author: redact(parts[i + 2]),
      date: parts[i + 3], subject: redact(parts[i + 4]), refs: labels.get(hash) ?? [] });
  }
  return commits;
}

/** 每个面板只保留当前分页的起点。新提交、切换分支和移动标签都不会把后页挤乱。 */
export class History {
  private next?: { repo: Repo; selection: Selection; skip: number; cursor: string };
  private generation = 0;

  async read(repo: Repo, filters: HistoryFilters, cursor?: string): Promise<GraphPage> {
    const next = cursor ? this.next : undefined;
    if (cursor !== undefined && (!next || next.cursor !== cursor || next.repo !== repo)) throw new GitError("changed");
    const generation = ++this.generation;
    const selection = next?.selection ?? await select(repo, filters);
    const skip = next?.skip ?? 0;
    const commits = await page(repo.root, selection, skip);
    const more = commits.length > PAGE;
    const token = randomUUID();
    if (generation === this.generation) {
      this.next = more ? { repo, selection, skip: skip + PAGE, cursor: token } : undefined;
    }
    return { commits: commits.slice(0, PAGE), more, cursor: token, ...(!next && { branches: [...selection.refs.keys()] }) };
  }
}

/** 详情展示实际父子关系，不使用按路径简化过的图。只遍历目标提交之后的后代。 */
export async function relations(root: string, hash: string) {
  const [names, descendants] = await Promise.all([
    git(root, ["for-each-ref", "--contains=" + hash, "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes"]),
    references(root).then(({ tips }) => git(root, ["rev-list", "--parents", "--ancestry-path", "^" + hash, "--stdin"],
      { input: tips.join("\n") })),
  ]);
  const branches = names.stdout.split("\n").filter(row => row.endsWith("\0")).map(row => row.slice(0, -1));
  const children = descendants.stdout.split("\n").filter(row => row.includes(" " + hash)).map(row => row.split(" ")[0]);
  return { children, branches };
}
