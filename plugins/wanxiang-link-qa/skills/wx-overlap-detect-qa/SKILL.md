---
name: wx-overlap-detect-qa
description: "万象 Link「多账号客资去重检测」专用回归。两个合成账号，包含一个共同好友和两个独有好友。仅在明确测试该业务时使用。"
---

# 多账号客资去重检测回归

市场技能 com.wanfan.wx-overlap-detect，分析场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。按当前表单与指南选择素材，账号和现场数据只在目标环境核实。

- 准备两个合成账号，包含一个共同好友和两个独有好友。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 按稳定标识核对交集，重名不同人不合并。可对照 overlap.overlap_count，留意独有好友误入、共同好友漏计。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
