# 极简测试卡片规范（编排与角色共用）

本目录是当前优先使用的技能测试要点入口，采用**按需披露**：未选中某技能前只看下方总索引，选中后再读对应卡片并结合实时 `--forms`。

## 写法要求

- 每个技能一卡，控制在 5~15 行，纯人话表述。
- 只写三类信息：**核心验什么** / **反直觉业务预期** / **历史真坑**。
- 不抄写表单字段名（参数定义以实时 `--forms` 为准）。
- 不写操作禁令、流程说教或授权免责声明。

## 平台 → 业务链 → 技能按需索引

| 平台 | 业务链 / 范围 | 对应卡片 |
| :--- | :--- | :--- |
| **微信** | 微信 5 条主链路总览（客户管理 / 存量激活 / 客服意向 / 朋友圈 / 多开协同） | [wechat.md](wechat.md) |
| 微信 | 精准客资自动添加（`wxauto-add`） | [wxauto-add.md](wxauto-add.md) |
| 微信 | 私域客资盘点（`wxcontacts-db`） | [wxcontacts-db.md](wxcontacts-db.md) |
| 微信 | 批量客资备注修改（`wx-batch-remark-edit`） | [wx-batch-remark-edit.md](wx-batch-remark-edit.md) |
| 微信 | 批量客资标签标记（`wx-batch-contact-tags`） | [wx-batch-contact-tags.md](wx-batch-contact-tags.md) |
| 微信 | 矩阵朋友圈分发（`wx-batch-timeline`） | [wx-batch-timeline.md](wx-batch-timeline.md) |
| **抖音** | 上游采集 → 定向/互动 → 监控（9 个技能合卡） | [douyin.md](douyin.md) |
| **小红书** | 上游采集 → 定向/互动 → 双速递监控（8 个技能合卡） | [xhs.md](xhs.md) |
| **视频号** | 上游采集 → 定向/互动 → 新评速递（7 个技能合卡） | [sph.md](sph.md) |
