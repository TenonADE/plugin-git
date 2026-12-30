// 真实 daemon 从 ./package 安装插件，在真实 Electron 桌面端里操作。仓库和远端都是临时目录里的。
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { freePort, openAddComputer, startDaemon, stop, tenon, withDesktop } from "../../../../desktop/e2e/desktop.ts";
import { gitEnv, init, sh, withRemote, write } from "../helpers.ts";

type Page = Awaited<ReturnType<Parameters<Parameters<typeof withDesktop>[1]>[0]>>;

const plugin = resolve(import.meta.dirname, "../../package");
const shots = join(tmpdir(), "tn-w2-git");
mkdirSync(shots, { recursive: true });
const key = process.platform === "darwin" ? "Meta" : "Control";

const sidebar = (page: Page) => page.getByRole("complementary", { name: /右侧边栏|Right sidebar/ });
const web = (page: Page) => sidebar(page).getByRole("tabpanel").filter({ visible: true }).frameLocator("iframe");
const shot = (page: Page, name: string) => page.screenshot({ path: join(shots, name + ".png"), scale: "css", animations: "disabled" });

// 假的 gh：按仓库里的 pr.json 回答，没有时像没登录一样失败。插件从 daemon 的 PATH 里找到它。
function environment(home: string) {
  write(home, "bin/gh", "#!/bin/sh\ncat \"$(git rev-parse --git-dir)/pr.json\" 2>/dev/null\n");
  chmodSync(join(home, "bin/gh"), 0o755);
  write(home, ".gitconfig", "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
  if (!process.env.PATH!.startsWith(join(home, "bin"))) process.env.PATH = `${join(home, "bin")}:${process.env.PATH}`;
}

/** 只列出几个改动链接的小插件，代替任务概览里的文件列表。 */
function linkPlugin(home: string, paths: string[]) {
  const root = join(home, "links");
  write(root, "tenon-plugin.json", JSON.stringify({
    id: "links", name: "Links", description: "x", version: "0.1.0", api: 1, entry: "main.mjs", activation: "onDemand",
    contributes: { panels: [{ id: "links", title: "Links", icon: "link", kind: "native" }] },
  }));
  const content = { type: "list", items: paths.map(path => ({ id: path, title: path, link: { type: "diff", path } })) };
  write(root, "main.mjs", `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "view.get" ? { content: ${JSON.stringify(content)} } : null }));
}
`);
  tenon(home, "plugin", "install", root, "--yes");
  tenon(home, "plugin", "enable", "links");
}

async function run(name: string, prepare: (home: string) => string, body: (page: Page, project: string, home: string, resize: (width: number) => Promise<void>) => Promise<void>) {
  Object.assign(process.env, gitEnv);
  await withDesktop(name, async (start, home, electron) => {
    environment(home);
    const project = prepare(home);
    tenon(home, "project", "add", project);
    const daemon = await startDaemon(home);
    try {
      tenon(home, "plugin", "install", plugin, "--yes");
      tenon(home, "plugin", "enable", "git");
      const page = await start();
      await expect(page.getByRole("navigation").getByText(project.split("/").at(-1)!)).toBeVisible();
      await page.keyboard.press(`${key}+Backslash`);
      await sidebar(page).getByRole("button", { name: "Git" }).click();
      const resize = async (width: number) => { await electron().evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 820), width); };
      try {
        await body(page, project, home, resize);
      } catch (error) {
        await shot(page, name + "-failure");
        throw error;
      }
    } finally {
      await stop(daemon, "SIGTERM");
    }
  });
}

const CODE = Array.from({ length: 80 }, (_, n) => `export const value${n} = (input: number) => input + ${n};`).join("\n") + "\n";

test("改动 · 分组、diff、暂存、丢弃、提交，自动刷新时保留展开和滚动", async () => {
  await run("git-changes", home => {
    const root = init(join(home, "shop"), { "src/cart/price.ts": CODE, "README.md": "# Shop\n", "docs/guide.md": "old\n", "big.json": "[]\n" });
    write(root, "src/cart/price.ts", CODE.replace("input + 3;", "input * 3; // 按数量计算").replace(/input \+ (20|40|60);/g, "input - $1;"));
    write(root, "README.md", "# Shop\n\n开店指南\n");
    write(root, "src/cart/discount.ts", "export type Discount = { rate: number };\n");
    write(root, "big.json", "[\n" + Array.from({ length: 1000 }, (_, n) => `  ${n}`).join(",\n") + "\n]\n");
    return root;
  }, async (page, root) => {
    const ui = web(page);
    const group = (name: string) => ui.getByRole("region", { name, exact: true });
    await expect(group("未暂存").getByRole("listitem")).toHaveCount(3);
    await expect(group("未跟踪")).toContainText("discount.ts");
    await expect(sidebar(page).getByRole("tab", { name: /Git/ })).toContainText("4");
    await expect(ui.getByRole("button", { name: /^仓库/ })).toHaveCount(0);

    // 大 diff 先折叠，点开再显示。
    await group("未暂存").getByRole("button", { name: /^big.json/ }).click();
    await expect(ui.locator(".line")).toHaveCount(300);
    await ui.getByRole("button", { name: /再显示 \d+ 行/ }).click();
    await expect.poll(() => ui.locator(".line").count()).toBeGreaterThan(1000);
    await group("未暂存").getByRole("button", { name: /^big.json/ }).click();

    await group("未暂存").getByRole("button", { name: /^price.ts/ }).click();
    await expect(ui.locator(".line.add")).toHaveCount(4);
    await expect(ui.locator(".line.add .token").first()).toBeVisible();
    await shot(page, "changes-light");

    // Agent 继续改文件：不用手动刷新，展开的 diff 跟着更新，滚动位置不跳。
    const scroll = ui.locator("[data-scroll=changes]");
    await scroll.evaluate(node => { node.scrollTop = 120; });
    expect(await scroll.evaluate(node => node.scrollTop)).toBe(120);
    const line = ui.locator(".line.add").last();
    const before = (await line.boundingBox())!.y;
    write(root, "AAA.md", "top\n");
    sh(root, "add", "AAA.md");
    await expect(group("已暂存")).toContainText("AAA.md");
    expect(Math.abs((await line.boundingBox())!.y - before)).toBeLessThan(2);
    write(root, "src/cart/price.ts", CODE.replace("input + 3;", "input * 3; // 第二版"));
    await expect(ui.locator(".line.add")).toHaveText([/第二版/]);

    // 暂存后展开的文件跟过去。
    await ui.getByRole("button", { name: "暂存 src/cart/price.ts" }).click();
    await expect(group("已暂存").locator(".line.add")).toHaveCount(1);
    await ui.getByRole("button", { name: "取消暂存 AAA.md" }).click();
    await expect(group("未跟踪")).toContainText("AAA.md");

    // 丢弃必须确认，写明会丢什么。
    await ui.getByRole("button", { name: "丢弃改动 README.md" }).click();
    const dialog = ui.getByRole("dialog", { name: "丢弃 README.md 的改动？" });
    await expect(dialog).toContainText("新增的 2 行消失");
    await expect(dialog).toContainText("无法撤销");
    await shot(page, "discard");
    await dialog.getByRole("button", { name: "取消" }).click();
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain("开店指南");
    await ui.getByRole("button", { name: "丢弃改动 README.md" }).click();
    await dialog.getByRole("button", { name: "丢弃改动" }).click();
    await expect(ui.locator("[data-path='README.md']")).toHaveCount(0);
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe("# Shop\n");
    await ui.getByRole("button", { name: "删除文件 AAA.md" }).click();
    await ui.getByRole("dialog").getByRole("button", { name: "删除文件" }).click();
    await expect.poll(() => existsSync(join(root, "AAA.md"))).toBe(false);

    // 确认框打开后文件又变了，不丢弃，让用户再看一眼。
    const changedAgain = ui.getByRole("alert").filter({ hasText: "内容刚刚又变了" });
    const discardNew = async () => {
      await ui.getByRole("dialog").getByRole("button", { name: "删除文件" }).click();
      await expect(changedAgain).toBeVisible();
      await ui.getByRole("button", { name: "关闭" }).click();
    };
    write(root, "note.md", "第一版\n");
    await ui.getByRole("button", { name: "删除文件 note.md" }).click();
    write(root, "note.md", "第二版\n");
    await discardNew();
    // 列表已经更新、展开的 diff 还是旧的，不能丢弃，收起后可以。扣住 diff 请求，让旧内容一直显示。
    await group("未跟踪").getByRole("button", { name: /^note.md/ }).click();
    await expect(ui.locator("[data-path='note.md'] .line")).toHaveText([/第二版/]);
    await ui.locator("body").evaluate(() => {
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, message: any, ...rest: []) {
        if (message.payload?.method !== "diff") post.call(this, message, ...rest);
      };
    });
    write(root, "note.md", "第三版\n");
    write(root, "sign.md", "列表已更新\n");
    await expect(group("未跟踪")).toContainText("sign.md");
    await expect(ui.locator("[data-path='note.md'] .line")).toHaveText([/第二版/]);
    const drop = ui.getByRole("button", { name: "删除文件 note.md" });
    await expect(drop).toBeDisabled();
    // 展开的暂存 diff 还没读到时不能提交。
    const staged = group("已暂存").getByRole("button", { name: /^price.ts/ });
    if (await staged.getAttribute("aria-expanded") === "true") await staged.click();
    const commit = ui.getByRole("button", { name: "提交 1 个文件" });
    await ui.getByRole("textbox", { name: "提交说明" }).fill("还没看完");
    await expect(commit).toBeEnabled();
    await staged.click();
    await expect(commit).toBeDisabled();
    await staged.click();
    await expect(commit).toBeEnabled();
    await group("未跟踪").getByRole("button", { name: /^note.md/ }).click();
    await expect(drop).toBeEnabled();
    await group("未跟踪").getByRole("button", { name: /^note.md/ }).click();
    await page.waitForTimeout(800);
    await page.reload();
    await expect(ui.locator("[data-path='note.md'] .line")).toHaveText([/第三版/]);
    for (const name of ["note.md", "sign.md"]) {
      await ui.getByRole("button", { name: "删除文件 " + name }).click();
      await ui.getByRole("dialog").getByRole("button", { name: "删除文件" }).click();
      await expect.poll(() => existsSync(join(root, name))).toBe(false);
    }

    // hook 拦下时原样显示输出，说明保留；放行后提交成功。
    write(root, ".git/hooks/pre-commit", "#!/bin/sh\necho 'lint: price.ts 第 4 行不符合规范'\ntest -f .git/pass\n");
    chmodSync(join(root, ".git/hooks/pre-commit"), 0o755);
    const message = ui.getByRole("textbox", { name: "提交说明" });
    await message.fill("按数量计算价格");
    await ui.getByRole("button", { name: "提交 1 个文件" }).click();
    await expect(ui.getByRole("alert")).toContainText("lint: price.ts 第 4 行不符合规范");
    await expect(message).toHaveValue("按数量计算价格");
    await shot(page, "commit-failed");
    write(root, ".git/pass", "");
    await ui.getByRole("button", { name: "提交 1 个文件" }).click();
    await expect(ui.getByRole("status").filter({ hasText: "已提交" })).toBeVisible();
    await expect(message).toHaveValue("");
    expect(sh(root, "log", "-1", "--format=%s")).toBe("按数量计算价格");

    // 切到别的任务或重新加载后，草稿和展开的文件还在。
    await message.fill("下一次提交");
    await group("未暂存").getByRole("button", { name: /^big.json/ }).click();
    await page.waitForTimeout(800);
    await page.reload();
    await expect(web(page).getByRole("textbox", { name: "提交说明" })).toHaveValue("下一次提交");
    await expect(web(page).locator(".line").first()).toBeVisible();
  });
});

test("分支、历史、推送与拉取、合并请求", async () => {
  await run("git-remote", home => {
    const { repo } = withRemote(home);
    for (let n = 1; n <= 60; n++) sh(repo, "commit", "-q", "--allow-empty", "-m", `改进第 ${n} 处`);
    write(repo, "a.txt", "one\n2\nthree\n");
    sh(repo, "commit", "-qam", "改写第二行");
    return repo;
  }, async (page, root, home) => {
    const ui = web(page);
    const remote = join(home, "remote.git");
    await expect(ui.getByText("没有未提交的改动")).toBeVisible();

    // 推送默认分支要确认，取消就不推。
    await ui.getByRole("button", { name: "推送, 61 个提交还没推送" }).click();
    const dialog = ui.getByRole("dialog", { name: "推送到 origin/main？" });
    await expect(dialog).toContainText("这是默认分支");
    await shot(page, "push-confirm");
    await dialog.getByRole("button", { name: "取消" }).click();
    expect(sh(remote, "log", "--oneline", "main").split("\n")).toHaveLength(1);
    // 确认框打开后又有新提交，不推送，刷新后重新确认。
    await ui.getByRole("button", { name: /^推送/ }).click();
    sh(root, "commit", "-q", "--allow-empty", "-m", "确认之后的提交");
    await dialog.getByRole("button", { name: "推送" }).click();
    await expect(ui.getByRole("alert")).toContainText("内容刚刚又变了");
    expect(sh(remote, "log", "--oneline", "main").split("\n")).toHaveLength(1);
    sh(root, "reset", "-q", "--soft", "HEAD^");
    await expect(ui.getByRole("button", { name: "推送, 61 个提交还没推送" })).toBeVisible();
    await ui.getByRole("button", { name: /^推送/ }).click();
    await dialog.getByRole("button", { name: "推送" }).click();
    await expect(ui.getByText("已推送到 origin/main")).toBeVisible();
    expect(sh(remote, "log", "-1", "--format=%s", "main")).toBe("改写第二行");

    // 历史：分页、查看提交、返回后位置不变；Agent 提交后自动出现。
    await ui.getByRole("tab", { name: "历史" }).click();
    const list = ui.getByRole("list", { name: "历史" });
    await expect(list.getByRole("listitem")).toHaveCount(50);
    await ui.getByRole("button", { name: "显示更早的提交" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(62);
    await ui.locator("[data-scroll=history]").evaluate(node => { node.scrollTop = 0; });
    await shot(page, "history");
    await list.getByRole("button", { name: /改写第二行/ }).click();
    await expect(ui.getByRole("article")).toContainText("1 个文件");
    await expect(ui.locator(".line.add")).toHaveText(/2/);
    await shot(page, "commit-detail");
    await ui.getByRole("button", { name: "返回" }).click();
    await ui.locator("[data-scroll=history]").evaluate(node => { node.scrollTop = 900; });
    const row = list.getByRole("button", { name: /改进第 40 处/ });
    const before = (await row.boundingBox())!.y;
    sh(root, "commit", "-q", "--allow-empty", "-m", "Agent 的提交");
    await expect(list).toContainText("Agent 的提交");
    expect(Math.abs((await row.boundingBox())!.y - before)).toBeLessThan(2);

    // 新建分支并发布，不需要确认；gh 有结果时显示合并请求。
    write(root, ".git/pr.json", JSON.stringify({
      number: 12, title: "结算页支持优惠码", url: "https://github.com/acme/shop/pull/12", state: "OPEN", isDraft: false, reviewDecision: "REVIEW_REQUIRED", mergeable: "MERGEABLE",
      statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/acme/shop/runs/1" },
        { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/acme/shop/runs/2" }],
    }));
    await ui.getByRole("button", { name: "分支: main" }).click();
    await ui.getByRole("button", { name: "新建分支" }).click();
    await ui.getByRole("textbox", { name: "分支名称" }).fill("feature/coupon");
    await shot(page, "branches");
    await ui.getByRole("button", { name: "新建", exact: true }).click();
    await expect(ui.getByRole("button", { name: "分支: feature/coupon" })).toBeVisible();
    await ui.getByRole("button", { name: "发布分支" }).click();
    await expect(ui.getByText("已推送到 origin/feature/coupon")).toBeVisible();
    expect(sh(root, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feature/coupon");
    const pull = ui.getByRole("region", { name: "#12" });
    await expect(pull).toContainText("结算页支持优惠码");
    await pull.getByText("1 项检查没通过").click();
    await expect(pull.getByRole("listitem")).toHaveCount(2);
    await shot(page, "pull-request");

    // 切回 main，远端有新提交时拉取；两边都有新提交时说明原因。
    await ui.getByRole("button", { name: "分支: feature/coupon" }).click();
    await ui.getByRole("dialog", { name: "分支" }).getByRole("button", { name: "main", exact: true }).click();
    await expect(ui.getByRole("button", { name: "分支: main" })).toBeVisible();
    const other = join(home, "other");
    sh(root, "push", "-q");
    sh(other, "pull", "-q");
    sh(other, "commit", "-q", "--allow-empty", "-m", "同事的提交");
    sh(other, "push", "-q");
    await ui.getByRole("button", { name: /^刷新/ }).click();
    await ui.getByRole("button", { name: "拉取, 远端有 1 个新提交" }).click();
    await expect(ui.getByText("已从 origin/main 拉取")).toBeVisible();
    expect(sh(root, "log", "-1", "--format=%s")).toBe("同事的提交");
    sh(other, "commit", "-q", "--allow-empty", "-m", "同事又提交");
    sh(other, "push", "-q");
    sh(root, "commit", "-q", "--allow-empty", "-m", "本地又提交");
    await ui.getByRole("button", { name: /^刷新/ }).click();
    await expect(ui.getByText("无法直接推送或拉取")).toBeVisible();
    await expect(ui.getByRole("button", { name: /^推送/ })).toBeDisabled();
    await shot(page, "diverged");
  });
});

test("多仓库切换、冲突、变基、游离、空仓库，英文深色窄面板", async () => {
  await run("git-repos", home => {
    const root = init(join(home, "tenon"), { ".gitignore": "/daemon/\n/desktop/\n/empty/\n", "README.md": "# Tenon\n" });
    init(join(root, "daemon"));
    const desktop = init(join(root, "desktop"), { "src/app.ts": "const mode = 'base';\n" });
    init(join(root, "empty"), {});
    sh(desktop, "switch", "-qc", "side");
    write(desktop, "src/app.ts", "const mode = 'side';\n");
    sh(desktop, "commit", "-qam", "side");
    sh(desktop, "switch", "-q", "main");
    write(desktop, "src/app.ts", "const mode = 'main';\n");
    sh(desktop, "commit", "-qam", "main");
    try { sh(desktop, "merge", "side"); } catch { /* 预期冲突 */ }
    return root;
  }, async (page, root, home, resize) => {
    const ui = web(page);
    linkPlugin(home, ["daemon/a.txt", join(root, "desktop/src/app.ts")]);
    const desktop = join(root, "desktop");
    const choose = async (from: string, name: string) => {
      await ui.getByRole("button", { name: "仓库: " + from }).click();
      await ui.getByRole("dialog", { name: "仓库" }).getByRole("button", { name: new RegExp("^" + name) }).click();
      await expect(ui.getByRole("button", { name: "仓库: " + name })).toBeVisible();
    };
    // 有改动的排在最前并默认选中。
    await expect(ui.getByRole("button", { name: "仓库: desktop" })).toBeVisible();
    await expect(ui.getByText("正在合并。有 1 个文件冲突")).toBeVisible();
    await ui.getByRole("button", { name: "仓库: desktop" }).click();
    await expect(ui.getByRole("dialog", { name: "仓库" }).getByRole("listitem")).toHaveText([/^desktop/, /^tenon/, /^daemon/, /^empty/]);
    await shot(page, "repos");
    await page.keyboard.press("Escape");
    await ui.getByRole("button", { name: "标为已解决 src/app.ts" }).click();
    await expect(ui.getByRole("alert")).toContainText("文件里还有冲突标记");
    await ui.getByRole("button", { name: /^app.ts/ }).click();
    await expect(ui.locator(".line").first()).toBeVisible();
    await shot(page, "conflict");
    write(desktop, "src/app.ts", "const mode = 'both';\n");
    await ui.getByRole("button", { name: "标为已解决 src/app.ts" }).click();
    await expect(ui.getByRole("textbox", { name: "提交说明" })).toHaveValue("Merge branch 'side'");
    await ui.getByRole("button", { name: "完成合并" }).click();
    await expect(ui.getByText("没有未提交的改动")).toBeVisible();

    await choose("desktop", "empty");
    await expect(ui.getByText("这个仓库还没有提交").first()).toBeVisible();
    await shot(page, "empty");
    await choose("empty", "daemon");
    sh(join(root, "daemon"), "switch", "-q", "--detach");
    await expect(ui.getByText("现在停在一个提交上")).toBeVisible();

    // 变基停下时不能提交，也不能切分支。
    sh(desktop, "switch", "-qc", "topic", "HEAD^1");
    write(desktop, "src/app.ts", "const mode = 'topic';\n");
    sh(desktop, "commit", "-qam", "topic");
    try { sh(desktop, "rebase", "main"); } catch { /* 预期冲突 */ }
    await choose("daemon", "desktop");
    await expect(ui.getByText("正在变基 topic，第 1 步，共 1 步")).toBeVisible();
    await expect(ui.getByRole("textbox", { name: "提交说明" })).toHaveCount(0);
    await shot(page, "rebase");

    // 从只读工作树页接收外部链接，已经提交的文件仍能指到最近的提交。
    await ui.getByRole("tab", { name: "工作树" }).click();
    await expect(ui.getByRole("list", { name: "工作树" })).toBeVisible();
    await sidebar(page).getByRole("button", { name: "打开面板" }).click();
    await page.getByRole("menuitem", { name: "Links" }).click();
    await sidebar(page).getByRole("button", { name: "daemon/a.txt" }).click();
    await expect(ui.getByRole("button", { name: "仓库: daemon" })).toBeVisible();
    await expect(ui.getByText("a.txt 现在没有未提交的改动。")).toBeVisible();
    await ui.getByRole("button", { name: "查看最近一次修改它的提交" }).click();
    await expect(ui.getByRole("article", { name: "first" })).toBeVisible();
    await sidebar(page).getByRole("tab", { name: "Links" }).click();
    await sidebar(page).getByRole("button", { name: /desktop\/src\/app.ts$/ }).click();
    await expect(ui.getByRole("button", { name: "仓库: desktop" })).toBeVisible();
    await expect(ui.locator(".line.add").first()).toBeVisible();

    // 英文、深色、最窄。
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("combobox", { name: "语言" }).click();
    await page.locator('[data-open] [role="listbox"]').getByRole("option", { name: "English", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.evaluate(() => (window as any).tenon.setTheme({ appearance: "dark" }));
    await expect(ui.getByText("Rebase in progress on topic, step 1 of 1")).toBeVisible();
    await resize(900);
    const handle = sidebar(page).getByRole("separator");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 700, box.y + 300, { steps: 4 });
    await page.mouse.up();
    await shot(page, "narrow-dark");
    const overflow = await ui.locator("body").evaluate(node => node.scrollWidth - node.clientWidth);
    expect(overflow).toBe(0);
  });
});

test("面板收起后暂停检查，再打开时立即刷新", async () => {
  await run("git-hidden", home => {
    // 记下插件每次运行 git status，再交给真正的 git。
    write(home, "bin/git", `#!/bin/sh\ncase "$*" in *porcelain=v2*) echo x >> "${home}/polls";; esac\nexec /usr/bin/env PATH="\${PATH#*:}" git "$@"\n`);
    chmodSync(join(home, "bin/git"), 0o755);
    return init(join(home, "shop"));
  }, async (page, root, home) => {
    const polls = () => readFileSync(join(home, "polls"), "utf8").length;
    await expect(web(page).getByText("没有未提交的改动")).toBeVisible();
    const early = polls();
    await expect.poll(polls).toBeGreaterThan(early);
    await page.keyboard.press(`${key}+Backslash`);
    await page.waitForTimeout(7000);
    const paused = polls();
    write(root, "a.txt", "changed\n");
    await page.waitForTimeout(4000);
    expect(polls()).toBe(paused);
    await page.keyboard.press(`${key}+Backslash`);
    await expect(web(page).getByRole("button", { name: "暂存 a.txt" })).toBeVisible({ timeout: 2000 });
  });
});

test("远端电脑上的任务同样可用，不在仓库里时说明", async () => {
  Object.assign(process.env, gitEnv);
  await withDesktop("git-host", async (start, home) => {
    environment(home);
    const local = join(home, "plain");
    mkdirSync(local);
    tenon(home, "project", "add", local);
    const host = join(home, "host");
    const project = init(join(host, "remote-app"));
    write(project, "a.txt", "changed\n");
    tenon(host, "project", "add", project);
    const port = await freePort();
    tenon(host, "lan", "enable", "--port", String(port));
    const [own, daemon] = await Promise.all([startDaemon(home), startDaemon(host)]);
    try {
      for (const target of [home, host]) {
        tenon(target, "plugin", "install", plugin, "--yes");
        tenon(target, "plugin", "enable", "git");
      }
      const page = await start();
      const nav = page.getByRole("navigation");
      await expect(nav.getByText("plain")).toBeVisible();
      await page.keyboard.press(`${key}+Backslash`);
      await sidebar(page).getByRole("button", { name: "Git" }).click();
      await expect(web(page).getByText("这个文件夹里没有 git 仓库")).toBeVisible();
      await shot(page, "no-repo");

      const { name, link } = tenon(host, "pair");
      const url = new URL(link);
      url.searchParams.delete("addr");
      url.searchParams.set("addr", `127.0.0.1:${port}`);
      await openAddComputer(page);
      await page.getByLabel("配对链接", { exact: true }).fill(url.toString());
      await page.getByRole("button", { name: "配对并连接" }).click();
      // 两台同名，刚配对的排在后面。
      await expect(nav.getByRole("group", { name }).last()).toContainText("remote-app");
      await page.getByRole("button", { name: `${name} 的更多操作` }).last().click();
      await page.getByRole("menuitem", { name: "在这台电脑上新建对话" }).click();
      const open = sidebar(page).getByRole("button", { name: "Git", exact: true });
      if (!await open.isVisible()) await page.keyboard.press(`${key}+Backslash`);
      await open.click();
      const ui = web(page);
      await ui.getByRole("button", { name: "暂存 a.txt" }).click();
      await ui.getByRole("textbox", { name: "提交说明" }).fill("远端提交");
      await ui.getByRole("button", { name: "提交 1 个文件" }).click();
      await expect(ui.getByText("没有未提交的改动")).toBeVisible();
      expect(sh(project, "log", "-1", "--format=%s")).toBe("远端提交");
      await shot(page, "remote");
    } finally {
      await Promise.all([stop(own, "SIGTERM"), stop(daemon, "SIGTERM")]);
    }
  });
});
