---
name: sph-post-qa
description: "万象 Link「视频号行业词作者集」专用回归。行业词和目标作者数。仅在明确测试该业务时使用。"
---

# 视频号行业词作者集回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/sph/sph-post/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

直接调用本目录 scripts/run.mjs --sph local dev post --run，可指定 --keyword 关键词 --limit 数量 --dedup on。设备和环境按用户要求替换，多个词用竖线分隔并整体加引号。仅预检使用 --check 替换 --run。只报告结果，阻塞不重发，不搜索仓库。
