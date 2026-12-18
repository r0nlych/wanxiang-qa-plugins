---
name: wechat-auto-add-qa
description: 万象 Link 微信精准客资自动添加回归，准备手机号与微信号表格、离线核对 V2 清单、复核指定申请结果。仅负责执行与报告。
---

# 精准客资自动添加回归

Agent 负责选场景、分析证据、判断业务是否通过和生成最终报告。插件只提供预期与执行事实，预期报错不作强制匹配。

市场技能 com.wanfan.wxauto-add。先读 [公共执行规范](../../tests/e2e/_support/link-qa/execution.md)，用本技能 scripts/run.mjs 只运行所选模式。遇到异常收证即停，不排查、不重发、不切换机器。

- data 使用本机测试仓的 Python、openpyxl 生成或校验复用 48 份离线文件，输出批次和统计。位置为 data/private/wechat-auto-add-offline/批次。合成号码也可能对应真人，绝不能用于发送。
- offline 校验上述数据及同级技能仓 4.6.1 的 V2 清单，范围仅限数据完整性、字段和声明。未执行导入、客户端校验或微信动作。
- verify 仅复核指定的申请提交证据。字段口径见 [微信判定](references/controls.md)。
- selftest 只核对插件判据。live 与 negative 按用户指定范围使用公共入口。微信是否在线及能否受理以 MCP 和客户端回执为准，不自行打开微信、切换账号或改用其他通道发送。
