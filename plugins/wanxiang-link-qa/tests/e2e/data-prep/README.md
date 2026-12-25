# 自动备数模块

万象 Link 自动化测试体系的自动备数模块：根据测试场景的数据契约、目标设备与运行环境，用确定性代码获取、筛选、组合和生成测试数据，输出结构化数据、文件引用、数据来源、原始快照与缺失原因，不依赖大模型临场推理。

- 源码位置：`worker3-tests/tests/e2e/data-prep/`（随 QA 插件打包分发到 `tests/e2e/data-prep/`）
- 共享素材：`wanxiang-qa-assets/`（唯一只读素材源，含四平台真实资产、`media/`、`templates/`、`common/` 与根目录 `catalog.json`）
- 运行时私有数据：调用方提供的 `runtime.privateRoot`（快照与生成文件唯一允许写入的位置）

## 1. 目录结构

| 文件 | 职责 |
| :--- | :--- |
| `index.ts` | 公共导出入口，供其他模块直接 import |
| `types.ts` | 输入/输出契约、绑定、文件引用、快照、缺失原因与数据源接口 |
| `catalog.ts` | 42 个业务技能的备数配方与 8 份业务工作簿模板定义 |
| `materials.ts` | 共享素材根定位、AsciiDoc 标签解析、素材引用/caseKey/文案/媒体匹配与校验 |
| `files.ts` | 路径安全、私有输出约束、文件魔数/摘要/有效性校验与敏感标识检查 |
| `workbooks.ts` + `workbook_tool.py` | 按实际业务模板生成 XLSX（独占创建、文本列保护、回读校验）与 CSV 生成/解析 |
| `wechat.ts` | 微信当前账号、好友/群聊快照、规则解析、条件与组合筛选、多账号去重、快照持久化与业务表生成 |
| `social.ts` | 抖音/小红书/视频号词表、过滤词、目标池、导入文件、评论文案、收件邮箱与任务结果复用 |
| `task-results.ts` | 已有业务任务结果标准化、完成态校验与来源任务/目标实体选择 |
| `prepare.ts` | 统一入口 `prepareData(request)` 与覆盖统计 |
| `cli.ts` | 命令行：coverage / validate-materials / prepare / example |
| `fixtures.ts` | 离线合成夹具（账号、好友、群聊、目标链接、任务结果） |
| `COVERAGE.md` | 42 技能数据获取方式/无需备数说明清单（自动生成） |
| `INTERFACE-NEEDS.md` | 现有 MCP/客户端能力不足时的具体接口需求记录 |
| `examples/` | 可直接参考的输入/输出 JSON 示例 |
| `tests/` | 自动化测试（38 个用例，全部使用合成/脱敏数据） |
| `tools/` | 共享素材清单/模板与示例/覆盖清单维护脚本 |

## 2. 模块边界

- 只做「备数」：查素材、选对象、组数据、生成文件、留快照、报缺失；**不实现参数生成、执行调度和结果验收**。
- 不修改产品业务源码与受控 MCP；能力不足时在 `INTERFACE-NEEDS.md` 记录接口需求。
- 不执行发送、发布、删除、修改真实好友资料等业务操作；生成文件只写入运行时私有目录。
- 与场景模块、参数生成模块的接口只依赖结构类型，不导入对方实现：场景模块 `getDataPrepSpec()` 输出可直接作为 `request.contract`。

## 3. 统一程序接口

### 3.1 输入

```ts
import { prepareData, type DataPrepRequest } from './tests/e2e/data-prep/index.ts';
const request: DataPrepRequest = {
  contract,   // data-prep 契约：scenarioId/skillId/slug/platform/driver/kind/offlineOnly/authScopes/prerequisites/assetRefs/dynamicBindings
  target,     // 目标设备：device/host/environment/wechatInstallDir/browserProfiles/wechatHotkeys/emailRecipient/outputDir/draftDir
  runtime,    // 运行环境：privateRoot（必填）、workspaceRoot/assetsRoot/outputDir/pythonBin/now/dryRun
  providers,  // 可选：wechat（WechatDataSource）与 taskResults（TaskResultSource）注入，便于各 Agent/测试替换实现
  provided,   // 可选：调用方显式提供的授权目标池、approvedRefs、快照、任务结果、文案、文件与字段
  options,    // 可选：mode（offline/live）、refresh、runId、dryRun、templatePath、forbidOfflineAssetsInLive
};
const result = await prepareData(request);
```

- 离线验证：使用 `provided.wechat / provided.targets / 共享离线素材 / 合成任务结果`，不连受控通道、不发网络请求。
- 真实环境：微信账号/好友/群聊通过现有统一入口的受控 MCP 只读工具（`wechat_accounts / wechat_contacts / wechat_chatrooms`，复用 `_support/link-qa/dispatch.ts` 的 `inspectWechat`）自动获取；其他平台真实目标可来自调用方目标池、已有业务任务结果或共享资产仓真实目标清单，不用占位链接替代。

### 3.2 输出

`prepareData` 始终返回 `DataPrepResult`（数据不足或请求非法时返回 `status: 'BLOCKED'` 与明确缺失原因，不抛异常）：

| 字段 | 说明 |
| :--- | :--- |
| `status` | 仅当无阻塞缺失时为 `READY`，否则 `BLOCKED` |
| `mode / verification` | 区分 `offline-verification`（离线验证）与 `real-environment-preparation`（真实环境备数）；均标记 `businessExecutionVerified: false` |
| `data` | 结构化测试数据：账号/选中好友/群聊/重合统计/朋友圈内容/关键词/过滤词/目标/任务结果/文案等 |
| `bindings` | 按 `slot` 返回 `value / status / source / selection / baseline`，供参数生成替换占位符；原值基线供验收与恢复 |
| `files` | 文件引用：`kind/path/scope/format/sha256/rows/columns/template/verified/offlineOnly/source` |
| `sources` | 来源：共享素材（路径+tag/caseKey）、原始快照、任务结果、提供输入、生成文件、设备配置、受控通道 |
| `snapshots` | 原始快照：`path/sha256/owner/observedAt/itemCount/scope=runtime-private`；JSON 与现有微信盘点输出同形，可被 `wechat_data.py` 读取 |
| `missing` | 缺失原因：`code/message/required/blocking/slot/detail` |
| `warnings / coverage` | 非阻塞提醒；本技能数据获取方式与是否无需备数说明 |

### 3.3 支持的动态绑定 kind

- 微信：`wechat-account`、`wechat-contact`、`wechat-group`、`wechat-install-dir`、`hotkey`
- 其他平台：`social-author-url`、`social-work-url`、`source-task`、`email-address`
- 通用：`browser-profile`、`output-dir`、`draft-dir`、`knowledge-base`、`time-window`、`workbook-file`、`media-file`
- 契约声明但无法解析的必填槽位返回 `BINDING_UNRESOLVED`，不会静默留空。

### 3.4 调用方式

```bash
node tests/e2e/data-prep/cli.ts coverage --json                 # 42 技能覆盖
node tests/e2e/data-prep/cli.ts validate-materials --json       # 素材清单/摘要/模板表头校验
node tests/e2e/data-prep/cli.ts prepare --request <request.json> --json   # READY 退出 0，BLOCKED 退出 2
node tests/e2e/data-prep/cli.ts example wx-batch-remark-edit --out <私有目录> --json
node --test tests/e2e/data-prep/tests/*.test.ts                  # 自动化测试
```

示例文件位于 `examples/`：`wechat-remark-edit.*`（好友筛选+导入表/恢复表+快照+基线）、`wechat-overlap.*`（多账号交集/并集/独有）、`social-dy-video.*`（目标池+链接导入表）、`task-reuse-dy-action.*`（复用任务结果）、`blocked-missing.*`（缺授权原件明确阻塞）。示例 `runtime.privateRoot` 为 `data/private/data-prep-example`（相对 `worker3-tests` 执行目录的私有忽略目录），可替换为任意私有绝对路径。

## 4. 各平台备数说明

### 4.1 微信现场备数

1. **自动获取当前登录账号**：调用 `wechat_accounts`；唯一账号直接选用；多个账号且规则未允许任意时返回 `WECHAT_ACCOUNT_AMBIGUOUS` 要求显式指定，不随机挑账号。
2. **好友/群聊/备注/标签**：`wechat_contacts --all` 与 `wechat_chatrooms --all` 全量分页读取，校验 `complete=true / total=items.length / next=null / 账号一致 / 非筛选结果`；不完整返回 `WECHAT_CONTACTS_INCOMPLETE` 等，不推断剩余名单。
3. **筛选规则**：支持中文与键值写法。中文如 `有备注的已授权好友`、`有备注/无备注、有标签/无标签对照`；键值如 `type=好友;hasRemark=true;hasLabels=true;label=叶;count=3;requiresApproval`。状态组合按状态分组各取候选并尽量选不同联系人；任一状态无候选返回 `CONTACT_STATE_UNAVAILABLE`。可选提供 `approvedRefs`（好友 `inventoryRef` 列表）缩小筛选范围；不传时默认从全部好友中按规则筛选，显式传入重复或不存在的标识时仍会报错（`APPROVED_DUPLICATE / APPROVED_OBJECT_NOT_FOUND`）；选中好友微信号缺失/带空白/不唯一返回 `CONTACT_MISSING_WECHAT_ID / CONTACT_WECHAT_ID_WHITESPACE / CONTACT_WECHAT_ID_AMBIGUOUS` 且不生成导入表；目标名单去重并告警；未识别规则返回 `UNSUPPORTED_SELECTION_RULE`。
4. **多账号与重合**：`wx-overlap-detect` 支持 2–20 个互异账号，逐账号校验 `inventoryRef` 唯一；输出并集、至少两簿重叠、共同交集、各账号独有与样本；共同好友不足返回 `OVERLAP_INSUFFICIENT`，空交集边界需规则显式声明。
5. **原始快照**：账号、好友、群聊快照原样写入 `<privateRoot>/snapshots/<slug>/<runId>/`，返回 sha256 与归属（host/environment/accountId/wxid/taskUid/inventoryScope/observedAt）；好友快照保留原始备注与标签供验收和恢复；`bindings[].baseline` 同时给出选中对象原值。
6. **工作簿**：按 8 份业务模板生成 XLSX（独占创建、文本列按字符串写入，前导零与 `=` 开头文本不变公式或数字），生成后 Python/openpyxl 回读逐格校验；备注修改同时生成恢复表与恢复计划。

### 4.2 抖音 / 小红书 / 视频号

- **关键词类技能**：从 `common/keywords.adoc` 行业/特征标签与 `common/filters.adoc` 意向/屏蔽/地区标签确定性取词，支持 `fields.industry / feature / intentKeywords / blockKeywords / region` 覆盖，并输出参数边界样例。
- **目标类技能**：目标可来自调用方 `provided.targets.<platform>`、已有业务任务结果（`TaskResultPool`），或默认读取共享资产仓中的真实目标清单（`douyin/targets.adoc`、`xiaohongshu/targets.adoc`、`shipinhao/targets.adoc`）。按规则筛选有评论/无评论、置顶/无置顶、视频/图文混合、失效、重复、多个作者等；不足返回 `TARGET_POOL_INSUFFICIENT / TARGET_ATTRIBUTE_UNAVAILABLE / TARGET_DIVERSITY_INSUFFICIENT`。
- **任务结果复用**：支持 `source-task` 绑定（`dy-action / xhs-action / sph-action`）与目标池复用；只接受已完成任务（其他状态返回 `TASK_RESULT_INCOMPLETE`）；支持标准化 JSON、批次/报告文档与自定义 `TaskResultSource`。
- **导入文件**：导入分支按实际 `链接` 模板生成 `link-import.xlsx`，可切换/同时生成 `link-import.csv`；也可直接引用 `douyin/tables/`、`xiaohongshu/tables/`、`shipinhao/tables/` 下的真实导入表。
- **评论文案与通知邮箱**：未显式传入 `provided.copy / fields.copyText` 时默认复用 `common/comment-corpus.txt`、`common/msg-corpus.txt` 或 `common/copywriting.json` 中的自然文案；通知邮箱 `provided.email / target.emailRecipient` 在真实环境须显式配置，否则返回 `EMAIL_RECIPIENT_REQUIRED / EMAIL_INVALID`。

### 4.3 共享素材匹配与文件校验

- 统一解析 `wanxiang-qa-assets/` 只读素材；根目录 `catalog.json` 记录路径、摘要、标签、模板表头与 `intentionalInvalid` 标记。
- 校验项：路径穿越/绝对路径/符号链接逃逸、文件存在且非空、扩展名与魔数（png/jpeg/gif/webp/mp4/zip/pdf/文本）、SHA-256 摘要、AsciiDoc 标签存在、cases.json/manifest.json 的 caseKey、模板表头与空白模板约束。
- 无效素材返回 `ASSET_NOT_FOUND / ASSET_TAG_MISSING / ASSET_CASE_MISSING / ASSET_INVALID / MATERIAL_NOT_FOUND / MATERIAL_INSUFFICIENT / TEMPLATE_*`，不会默默替换成其他对象。
- 共享真实资产：`templates/`（8 份空白模板）、`common/copywriting.json`（全量真实文案）、`media/videos/qa-video-01.mp4`（3 秒 720×720 H.264/AAC 可播视频）、`media/images/`（9 张编号图）、`media/moments-daily/`（20 张朋友圈图）、`catalog.json`。维护脚本：`tools/build_shared_materials.py --assets-root <素材仓>`。

### 4.4 共享素材与运行时私有数据隔离

- 共享素材仓直接存放真实测试账号、四平台真实目标、真实表格、真实文案与可播媒体，负向报错样本通过 `edge-cases` / `intentionalInvalid` 标注；密码/Token 等凭据与自动备数运行时快照不提交到资产仓。
- 运行时快照与生成文件只允许写入 `runtime.privateRoot`；路径逃逸、符号链接逃逸或 `privateRoot` 位于共享素材目录内时阻塞（`PRIVATE_OUTPUT_REQUIRED / PRIVATE_ROOT_INSIDE_SHARED`）。
- 生成文件引用带 `scope: runtime-private` 与 `sha256`；共享素材引用为 `scope: shared-asset`，离线素材额外标记 `offlineOnly: true`。

## 5. 42 技能覆盖

完整清单见 [COVERAGE.md](./COVERAGE.md)：微信 18、抖音 9、小红书 8、视频号 7，共 42 个技能，每项均列出数据获取方式；`wechat-multi-launch` 明确标记无需业务素材及原因。

实际对接验证：`tests/e2e/data-prep/tests/scenario-contract.test.ts` 直接读取测试场景模块的 `DataPrepContract`，在离线合成数据下对全部 163 个场景（正常/负向/边界）完成备数并全部返回 `READY`；其中 `wechat-account` 槽位返回含 `wechatId` 的对象，标签名/备注词/好友标识/筛选词等 `wechat-contact` 标量槽位返回可直接填入表单的字符串。

## 6. 缺失原因与异常处理

- 微信：`WECHAT_NOT_LOGGED_IN / WECHAT_ACCOUNT_AMBIGUOUS / WECHAT_ACCOUNT_NOT_LOGGED_IN / WECHAT_ACCOUNT_INSUFFICIENT / WECHAT_ACCOUNT_DUPLICATE / WECHAT_SNAPSHOT_MISSING / WECHAT_CONTACTS_INCOMPLETE / WECHAT_CONTACTS_FILTERED / WECHAT_ACCOUNT_MISMATCH / WECHAT_TOOL_UNAVAILABLE / WECHAT_PROVIDER_UNAVAILABLE`
- 筛选：`UNSUPPORTED_SELECTION_RULE / APPROVED_OBJECT_NOT_FOUND / APPROVED_DUPLICATE / NO_ELIGIBLE_CONTACT / CONTACT_INSUFFICIENT / CONTACT_STATE_UNAVAILABLE / CONTACT_WECHAT_ID_AMBIGUOUS / CONTACT_MISSING_WECHAT_ID / DUPLICATE_TARGET / OVERLAP_INSUFFICIENT / CONTACT_IDENTITY_MISSING / CONTACT_IDENTITY_DUPLICATE`
- 业务约束：`GROUP_NOT_FOUND / GROUP_AMBIGUOUS / GROUP_SELECTION_REQUIRED / BATCH_SIZE_INVALID / REMARK_MODE_INVALID / REMARK_VALUE_REQUIRED / TAG_VALUE_REQUIRED / KEFU_REMARK_REQUIRED / KEFU_REMARK_AMBIGUOUS / CUSTOMER_NOT_FOUND / CUSTOMER_AMBIGUOUS / AUTHORIZED_SOURCE_MATERIAL_REQUIRED / PRIOR_RESULT_REQUIRED / DATE_RANGE_REQUIRED / DATE_RANGE_INVALID / CALENDAR_MONTH_INVALID / TIME_WINDOW_REQUIRED / TIME_WINDOW_INVALID / FILTER_NO_MATCH / DEVICE_BINDING_MISSING`
- 平台与素材：`KEYWORD_TAG_MISSING / FILTER_TAG_MISSING / COPY_KEY_NOT_FOUND / COPY_REQUIRED / AUTHORIZED_TARGET_POOL_REQUIRED / TARGET_POOL_INSUFFICIENT / TARGET_ATTRIBUTE_UNAVAILABLE / TARGET_DIVERSITY_INSUFFICIENT / TASK_RESULT_UNAVAILABLE / TASK_RESULT_NOT_FOUND / TASK_RESULT_INCOMPLETE / TASK_RESULT_INSUFFICIENT_ITEMS / EMAIL_RECIPIENT_REQUIRED / EMAIL_INVALID / IMPORT_TARGETS_REQUIRED / ASSET_NOT_FOUND / ASSET_TAG_MISSING / ASSET_CASE_MISSING / ASSET_INVALID / MATERIAL_NOT_FOUND / MATERIAL_INSUFFICIENT / TEMPLATE_NOT_FOUND / TEMPLATE_HEADER_MISMATCH / TEMPLATE_NOT_BLANK / TEMPLATE_INVALID / PYTHON_OPENPYXL_UNAVAILABLE / FILE_EXISTS / BINDING_UNRESOLVED / PRIVATE_ROOT_INSIDE_SHARED`
- 请求级：`INVALID_REQUEST / INVALID_TARGET / INVALID_RUNTIME / SKILL_NOT_REGISTERED`

## 7. 离线验证与真实环境验证

| 维度 | 离线验证（offline） | 真实环境备数（live） |
| :--- | :--- | :--- |
| 数据来源 | 共享离线素材 + 调用方提供的合成快照/目标池/任务结果 | 受控通道只读接口（账号/好友/群聊）+ 授权私有目标池/任务结果/提供文件 |
| 结果标记 | `verification.scope='offline-verification'`、`realEnvironment=false` | `verification.scope='real-environment-preparation'`、`realEnvironment=true` |
| 已验证范围 | 本仓库自动化测试 38 项全部通过（含与场景模块 163 个真实契约的离线对接、选材、快照、业务表、模板、缺失原因、隔离） | 本次仅代码路径与可注入接口验证；未连接真实微信/客户端/SSO，不代表真实环境通过 |
| 业务结果 | 不执行真实业务；`businessExecutionVerified=false` | 备数完成不代表业务执行通过；仍需执行与验收模块核对 |

## 8. 与场景模块 / 参数生成模块的接口约定

1. 场景模块输出 `DataPrepContract`（`contractType: 'data-prep'`、`schemaVersion: '1.0'`）原样传入 `request.contract`；本模块不导入场景模块代码，字段新增向后兼容。
2. 契约 `dynamicBindings[].slot` 是参数生成替换占位符的唯一键；本模块在 `result.bindings[slot]` 返回 `value / status / source / selection / baseline`。参数生成只需按键取 `value`，缺失时读取 `result.missing` 阻断或标注。
3. 契约 `assetRefs` 由本模块统一校验并回填 `sources/files`；离线素材带 `offlineOnly: true`，执行/参数模块不得将其作为真实目标。
4. 结果 `snapshots` 与 `bindings[].baseline` 供结果验收模块前后对照与恢复计划；本模块不执行恢复。
5. 其他模块不得依赖本模块内部文件布局，只通过 `index.ts` 公共导出与本 README 契约交互。

## 9. 现有能力复用与接口需求

- 已复用：插件统一入口 `_support/link-qa/dispatch.ts` 的 `inspectWechat / readWechatPages`、共享素材仓标签化素材、`wechat_data.py` 兼容快照格式、`wanxiang-qa-assets/media/images/` 与 `common/copywriting.json`、`datasets.mjs` 的 openpyxl 生成思路、`market-v2` 离线样本组织方式、`tests/e2e/wechat-auto-add/datasets.py` 的离线安全约束。
- 能力不足：见 [INTERFACE-NEEDS.md](./INTERFACE-NEEDS.md)（朋友圈只读快照、会话消息统计、任务结果标准化读取、设备绑定描述、进程/窗口采样）。

## 10. 自动化验证记录

- 离线测试：`node --test tests/e2e/data-prep/tests/*.test.ts` → 38/38 通过。
- 场景契约对接：`tests/e2e/data-prep/tests/scenario-contract.test.ts` 使用测试场景模块真实 `DataPrepContract` 对 163 个场景执行离线备数，全部 `READY`，并校验关键槽位值类型可直接供参数生成模块消费。
- 共享素材：`node tests/e2e/data-prep/cli.ts validate-materials --json` → 91 项素材、8 份模板校验通过。
- 覆盖：`node tests/e2e/data-prep/cli.ts coverage --json` → 42 技能，平台计数 18/9/8/7。
- 真实环境：未在本机连接真实微信/客户端/SSO；真实环境准备路径通过可注入 `WechatDataSource / TaskResultSource` 与 live 模式标记验证，真实联调待授权环境补充。

## 精准客资自动添加

从测试仓运行 `node tests/e2e/data-prep/cli.ts wxauto-add` 查看库存并刷新私有索引。加 `--json` 可读取样本编号、路径、哈希和默认映射。此命令不提交申请。

默认表为 data/private/link-qa/wxauto-add/targets.xlsx，支持直接指定文件、微信号或手机号。历史 used/ 仅留档，不再占用。
- 离线模式复用 datasets.py --ensure 校验的最新完整批次。单目标取 05，前缀批量取 40，重复负例取 07，边界参数沿用场景定义。工作簿场景可用 provided.fields.addCase 指定其他编号。历史批次原位保留。
- 真实模式从私有表读取，或显式指定 provided.files.addList 或 provided.fields.addTargets。默认私有表取一行，批量通过 provided.fields.contactCount 指定数量。库存不足阻塞。合成样本不补入真实表。
