import { spawn } from "node:child_process";
import type { ErrorCode, FailureCode } from "./messages.ts";

export class GitError extends Error {
  readonly code: ErrorCode;
  readonly detail: string;
  constructor(code: ErrorCode, detail = "") {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

export interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
  /** 两路输出按到达顺序合并，只留末尾。 */
  output: string;
  truncated: boolean;
}

interface Options {
  cwd: string;
  input?: string;
  signal?: AbortSignal;
  /** stdout 最多读这么多字节，超过后结束命令。 */
  limit?: number;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
  /** 会运行 hooks 或联网的命令单独成组，停止时连同它启动的进程一起结束。 */
  group?: boolean;
}

const OUTPUT_TAIL = 64 * 1024;

/** 远端地址里可能写着账号和令牌，显示前去掉。 */
export const redact = (text: string) => text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]+@/gi, "$1***@");

export function environment(source = process.env): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _, LC_ALL: locale, ...env } = source;
  return {
    ...env,
    // 只把提示语固定成英文，用来识别失败原因；字符编码不变。
    ...(locale ? { LANG: locale } : {}), LC_MESSAGES: "C", LANGUAGE: "C",
    // 没有终端可以输入。GIT_ASKPASS 为空时不弹出别处配置的密码窗口。
    GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", GCM_INTERACTIVE: "never",
    GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", GIT_EDITOR: "true",
    GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1",
  };
}

export function run(command: string, args: string[], { cwd, input, signal, limit = 64 * 1024 * 1024, timeout, env, group }: Options): Promise<Output> {
  const { promise, resolve, reject } = Promise.withResolvers<Output>();
  const child = spawn(command, args, {
    cwd, env: { ...environment(), ...env }, detached: group, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let tail = Buffer.alloc(0);
  let size = 0;
  let truncated = false;
  const kill = () => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    if (group) process.kill(-child.pid, "SIGTERM");
    else child.kill();
  };
  const collect = (chunk: Buffer) => {
    if (group) tail = Buffer.concat([tail, chunk]).subarray(-OUTPUT_TAIL);
  };
  child.stdout!.on("data", (chunk: Buffer) => {
    collect(chunk);
    if (truncated) return;
    size += chunk.length;
    stdout.push(size > limit ? chunk.subarray(0, chunk.length - (size - limit)) : chunk);
    if (size > limit) {
      truncated = true;
      kill();
    }
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    collect(chunk);
    stderr.push(chunk);
  });
  // 命令提前退出时写入会失败，以退出结果为准。
  child.stdin?.on("error", () => {});
  child.stdin?.end(input);
  const timer = timeout && setTimeout(kill, timeout);
  signal?.addEventListener("abort", kill, { once: true });
  const cleanup = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
  };
  const finish = () => {
    cleanup();
    resolve({
      code: child.exitCode, stdout: Buffer.concat(stdout).toString(), truncated,
      stderr: redact(Buffer.concat(stderr).toString().trim()), output: redact(tail.toString().trim()),
    });
  };
  child.once("error", error => {
    cleanup();
    reject((error as NodeJS.ErrnoException).code === "ENOENT" ? new GitError("noGit", error.message) : error);
  });
  child.once("close", finish);
  // hook 留下的后台进程可能一直占着输出，命令退出后不再等它。
  if (group) child.once("exit", () => setTimeout(finish, 500));
  if (signal?.aborted) kill();
  return promise;
}

const REASONS: [FailureCode, RegExp][] = [
  ["hostKey", /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/],
  ["auth", /terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(|Invalid username or (password|token)|HTTP Basic: Access denied/i],
  ["network", /Could not resolve host|Connection (refused|timed out|reset)|Operation timed out|Network is unreachable|Failed to connect/i],
  ["diverged", /Not possible to fast-forward|Diverging branches can't be fast-forwarded/i],
  ["rejected", /\[rejected\].*\((fetch first|non-fast-forward)\)/],
  ["locked", /\.lock': File exists|Another git process seems to be running/],
  ["overwrite", /would be overwritten by|Please commit your changes or stash them/],
  ["identity", /Please tell me who you are|unable to auto-detect email address|empty ident name/],
];

export const reason = (output: string): FailureCode | undefined => REASONS.find(([, pattern]) => pattern.test(output))?.[0];

/** 不运行 hooks 的 git 命令，路径一律按原样匹配。失败时抛出 git 的原话。 */
export async function git(cwd: string, args: string[], options: Omit<Options, "cwd"> = {}): Promise<Output> {
  const result = await run("git", ["--literal-pathspecs", ...args], { cwd, ...options });
  if (result.code !== 0 && !result.truncated) throw new GitError(reason(result.stderr) ?? "failed", result.stderr);
  return result;
}

// 查看工作树时不执行监视程序或钩子，不按需拉取缺失的对象。
export const localConfig = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false"];
export const localEnvironment = { GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1",
  GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: undefined };

export function localGit(cwd: string, args: string[], options?: Pick<Options, "limit" | "timeout">) {
  return git(cwd, [...localConfig, ...args], { ...options, env: localEnvironment });
}
