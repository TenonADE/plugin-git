# Git 插件

先读 Tenon 根仓的 AGENTS.md、docs/decisions.md 和 protocol/docs/plugin-panels.md。功能、目录和命令见 README.md。

- 只在用户点击后改动仓库。不提供强制推送、整库重置和 clean。
- 参数一律用数组传给 git。网页传来的路径只有出现在 git 刚报告的列表里才接受，仓库用扫描得到的标识。
- Agent 会同时改同一个仓库。改动仓库的请求要带上界面显示的版本（丢弃的 `stamp`、提交的 `version`、推送的 `plan`、拉取的 `branch`），执行前核对，变了就报 `changed`。
- 会运行 hooks 的命令不加 `--literal-pathspecs`，它会通过环境变量影响 hook 里的 git。
- 输出给网页前用 `redact` 去掉地址里的凭据，不写日志。
- 测试只用临时目录里的仓库，不碰真实远端。
- 界面文案在 ui/i18n.ts，中英文都写。沙箱里不能用表单提交。
