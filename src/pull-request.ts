import { run } from "./git.ts";
import type { PullRequest } from "./messages.ts";

type Check = { __typename: "CheckRun"; name: string; status: string; conclusion: string; detailsUrl?: string } |
  { __typename: "StatusContext"; context: string; state: string; targetUrl?: string };
interface View {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  reviewDecision: string;
  mergeable: string;
  statusCheckRollup: Check[] | null;
}

const RESULT: Record<string, PullRequest["checks"][number]["state"]> = {
  SUCCESS: "passed", NEUTRAL: "skipped", SKIPPED: "skipped", FAILURE: "failed", ERROR: "failed", CANCELLED: "failed",
  TIMED_OUT: "failed", ACTION_REQUIRED: "failed", STARTUP_FAILURE: "failed", STALE: "skipped",
};
const REVIEW: Record<string, PullRequest["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "required" };

export function parsePullRequest(view: View): PullRequest {
  return {
    number: view.number, title: view.title, url: view.url,
    state: view.state === "OPEN" ? view.isDraft ? "draft" : "open" : view.state === "MERGED" ? "merged" : "closed",
    review: REVIEW[view.reviewDecision] ?? null, conflicting: view.mergeable === "CONFLICTING",
    checks: (view.statusCheckRollup ?? []).map(check => {
      const [name, result, url] = check.__typename === "CheckRun" ? [check.name, check.conclusion, check.detailsUrl] : [check.context, check.state, check.targetUrl];
      return { name, state: RESULT[result] ?? "pending", ...(url && /^https?:/.test(url) && { url }) };
    }),
  };
}

/** 没装 gh、没登录、不是 GitHub 仓库或没有合并请求时都返回 null，界面不显示。 */
export async function readPullRequest(cwd: string): Promise<PullRequest | null> {
  try {
    const { code, stdout } = await run("gh", ["pr", "view", "--json", "number,title,url,state,isDraft,reviewDecision,mergeable,statusCheckRollup"], { cwd, timeout: 20_000 });
    return code === 0 ? parsePullRequest(JSON.parse(stdout)) : null;
  } catch {
    return null;
  }
}
