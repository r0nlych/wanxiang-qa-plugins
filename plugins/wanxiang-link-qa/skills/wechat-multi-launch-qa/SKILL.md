---
name: wechat-multi-launch-qa
description: "万象 Link「微信多开助手」专用回归。指定启动数量与本机微信安装目录。仅在明确测试该业务时使用。"
---

# 微信多开助手回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wechat-multi-launch/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wechat-multi-launch，启动场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。采样用 wechat-launch.ps1，对照用 wechat_data.py check-launch，详见素材指南。

- 准备指定启动数量与本机微信安装目录。相关资源为本机程序及进程授权。资源可用性由 MCP 和客户端判断。
- 核对请求数、不同进程号和稳定观察后仍存活的主进程，另验窗口与登录。可对照 results.pid，留意启动后短时退出、已有进程被误计。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
