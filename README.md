# 万象 Link 自动化测试

## 一键交给 Agent 安装（直接复制）

新同事什么都没有时，直接复制下面这段话发给自己的 Agent（Codex / Claude Code / CodeBuddy / Orca）：

```text
请帮我安装并初始化万象 Link 自动化测试插件：
https://github.com/r0nlych/wanxiang-qa-plugins

按仓库 README 说明完成：
1. 按当前客户端安装插件（不要克隆 worker3-tests，不要启动真实业务任务）；
2. 运行 --setup 配置本机 MCP 启动器；
3. 运行 --assets 确认我的工作目录 workspace 和共享素材目录 dir；
4. 用离线预览列出抖音所有技能。

如缺少 Node.js 24+、Git 或私有仓 wanxiang-qa-assets 读取权限，先完成可做的步骤并明确告诉我缺什么。最后简要汇报：插件版本、MCP 状态、workspace/dir 路径和预览结果。
```

---

当用户要求安装时，请按当前客户端选择下方一种方法。安装或更新后，在插件安装目录执行 `node skills/wanxiang-link-qa/scripts/run.mjs --setup`，然后做离线预览。分别报告插件版本和启动器配置结果，无需启动业务任务或克隆 worker3-tests。

需要 Git 和 Node.js 24+。插件市场公开可读。自动获取 MCP 启动器或共享素材时，使用本机 Git 已登录账号的[私有仓读取权限](https://github.com/r0nlych/wanxiang-qa-assets)。没有权限仍可安装插件和离线预览。

## 安装

选择你使用的客户端，重复安装本地开发版与在线版会产生重名技能。已经使用本地市场的维护者继续使用原来来源即可。Orca 内按实际运行的 Agent 选择以下方法。

**CodeBuddy Code 或 Claude Code** 在会话中逐行输入下列两条命令，添加 Git 市场后安装插件。已打开的会话可用 `/reload-plugins` 刷新。

```text
/plugin marketplace add https://github.com/r0nlych/wanxiang-qa-plugins.git
/plugin install wanxiang-link-qa@wanxiang-qa-plugins
```

**Codex** 可在终端注册 Git 市场并安装。重新打开会话加载新插件。

```powershell
# 添加当前账号有权读取的远程插件市场
codex plugin marketplace add https://github.com/r0nlych/wanxiang-qa-plugins.git
# 安装万象 Link
codex plugin add wanxiang-link-qa@wanxiang-qa-plugins
```

## 首次检查

运行需要 Node.js 24+ 和 Git。动态表格备数还需要 Python 与 openpyxl。先向 Agent 说「使用万象 Link 自动化测试插件，列出测试机抖音所有技能，只做离线预览，禁止提交」。应看到 9 个技能。预览不连接客户端。需要素材时说「查看测试资产目录」，插件首次调用 `--assets` 会把资产单独克隆到用户目录。安装插件不会自动启动业务。

在 CodeBuddy 用 `/wanxiang-link-qa`，在 Claude Code 用 `/wanxiang-link-qa:wanxiang-link-qa`，在 Codex 用 `$wanxiang-link-qa:wanxiang-link-qa`。若客户端使用不同的显示名，以技能菜单中的「万象 Link 自动化测试」为准。

如需命令行验证，在已安装插件的根目录运行以下命令，看到 skills 列表即表示入口可用。新版包含 --auto 和[测试卡片](plugins/wanxiang-link-qa/docs/qa-kb/cards/)。

    node skills/wanxiang-link-qa/scripts/run.mjs "列出测试机抖音所有技能" --preview

## 数据与执行

首次连接前，让 Agent「只查看测试资产，告诉我工作目录和素材目录」。返回的 `workspace` 是配置和报告所在的数据目录，`dir` 是素材仓。把文件放在这两个位置，避免升级时随插件缓存一起被替换。

- 默认将配置、请求与报告保存在用户主目录的 `.wanxiang-link-qa` 下。可以用进程变量 `WANXIANG_QA_ROOT` 指定其他绝对路径。升级插件不会覆盖数据。维护者在原测试仓运行时仍使用原目录。
- 已有资产仓可把 `WANXIANG_QA_ASSETS` 指向该仓绝对路径。默认目录为数据目录下的 `data/private/wanxiang-qa-assets`。已有缓存按需手动快进，未提交内容请先自行保存。个人真实目标单独准备，合成链接不能实跑。
- `--setup` 只从私有仓 qa-runtime 的配套版本获取 qa-host.mjs 和 qa-channel，保存到数据目录的 bin 下。跳过安装配置时首次连接会自动获取，后续复用。当前配套开发环境 dev，使用兼容客户端的登录会话。已有 WANXIANG_QA_HOST 或 bin/qa-host.mjs 优先，保留手动部署的其他环境。
- 默认目标为测试机。需要在本机执行时明确说「主力机」。远程执行需已授权的 SSH 别名 `test-pc`、已配套部署的目标端启动器和数据目录中的 `config/local/test-pc.local.json`。该文件填写 `sshHost` 为 `test-pc`，`expectedHostname` 为实际测试机名。配置不符时停止，不切机。

远程测试机配置样例。把占位文字换成 SSH 登录后核对到的实际计算机名，不填地址或凭据。

```json
{
  "sshHost": "test-pc",
  "expectedHostname": "REPLACE-WITH-TEST-HOSTNAME"
}
```

## 适用范围
- 如需测试源码差异或使用研发构建器，仍需要维护仓及相应依赖。独立安装的离线检查只验证分发样本，不代表客户端业务通过。
- 插件自带 [42 项业务知识索引](plugins/wanxiang-link-qa/docs/qa-kb/index.md)（从插件目录打开），无需下载产品源码。现场选材和受控执行仍需对应权限；微信快照工具见插件内 tests/e2e/_support/link-qa/materials.md。目标机独立部署 qa-host.mjs 时由管理员在其同目录放置 qa-channel，内容仅 dev 或 test，必须匹配实际环境。仍需兼容的开发客户端及扫描组件，不承诺正式版可用。
- 更多用法见插件中的 `技能清单.md` 和 `tests/e2e/_support/link-qa/execution.md`。用户可直接使用自然语言。默认只下发，需要完整结果请明确说「等待执行完成」。

## 更新

CodeBuddy 和 Claude Code 在插件市场面板开启自动更新，或手动更新市场和插件后刷新会话。Codex 可执行如下两步刷新来源和安装副本。资产更新独立于插件，已有缓存不会自动覆盖。

```powershell
# 刷新市场快照并安装刚发布的版本
codex plugin marketplace upgrade wanxiang-qa-plugins
codex plugin add wanxiang-link-qa@wanxiang-qa-plugins
# 仅当本地素材工作区干净时，使用 --assets 输出的实际目录更新
git -C $assetDir pull --ff-only
```
