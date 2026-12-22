import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** 不读这台电脑的 git 设置，提交者固定。只在临时目录里运行。 */
export const gitEnv = {
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
};

export const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...gitEnv }, stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

export function write(root: string, path: string, text: string | Buffer) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

export function temp(t: { after(done: () => void): void }) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "tn-git-")));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

export function init(path: string, files: Record<string, string> = { "a.txt": "one\ntwo\nthree\n" }) {
  mkdirSync(path, { recursive: true });
  sh(path, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) write(path, name, text);
  if (Object.keys(files).length) {
    sh(path, "add", ".");
    sh(path, "commit", "-q", "-m", "first");
  }
  return path;
}

/** 本地 bare 仓库当远端，另有一份克隆代表同事。 */
export function withRemote(base: string) {
  const repo = init(join(base, "work"));
  const remote = join(base, "remote.git");
  sh(base, "init", "-q", "--bare", "-b", "main", remote);
  sh(repo, "remote", "add", "origin", remote);
  sh(repo, "push", "-q", "-u", "origin", "main");
  const other = join(base, "other");
  sh(base, "clone", "-q", remote, other);
  return { repo, remote, other };
}
