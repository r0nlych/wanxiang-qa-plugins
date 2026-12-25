---
name: wx-moments-activate-qa
description: "万象 Link「朋友圈客资智能激活」专用回归。旧版客户端要求的账号及快捷键、已授权好友和时间范围。仅在明确测试该业务时使用。"
---

# 朋友圈客资智能激活回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wx-moments-activate/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wx-moments-activate，互动场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。按当前表单与指南选择素材，账号和现场数据只在目标环境核实。

- 准备旧版客户端要求的账号及快捷键、已授权好友和时间范围。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 按旧商品自身时间选项核对互动结果，不借用同名新版结果。可对照 results.friend_wechat，留意时间越界、好友错配。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
