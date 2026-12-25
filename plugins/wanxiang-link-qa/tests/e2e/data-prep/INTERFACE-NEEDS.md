# 现有能力不足时的接口需求记录

本模块不修改产品业务源码与受控 MCP。以下为备数阶段发现的能力缺口，供后续 MCP/客户端接口排期；当前实现均以显式缺失原因或告警降级，不伪造真实数据。

| 编号 | 场景 / 技能 | 需要的只读能力 | 建议接口形态 | 当前处理 |
| :--- | :--- | :--- | :--- | :--- |
| NI-01 | 朋友圈周期清理、朋友圈智能跟发（wx-delete-moments / wx-follow-timeline） | 朋友圈动态只读快照：按账号与时间范围返回动态稳定标识、发布时间、文本/媒体指纹，用于删除/跟发前基线与验收对照 | 受控 MCP 只读工具（如 moments_list）：入参 accountId/startTime/endTime/limit/after；返回完整分页摘要、observedAt、taskUid | 仅返回账号、日期/时间窗并给出告警；不声称已有朋友圈基线 |
| NI-02 | 客户意向分级、回复状态、AI 客服（wx-customer-intent / wx-reply-status / wx-kefu） | 会话消息只读统计/时间窗接口：返回会话对象、最后发言方、最后消息时间、消息数量、自然月范围与唯一消息引用，不返回完整聊天正文 | 受控 MCP 只读工具（如 chat_summary）：入参 accountId/timeWindow/month/friendRef；返回计数与时间边界 | 账号/月份/规则可备数；会话数据由技能本地读取，备数结果标注未预检 |
| NI-03 | 所有复用已有任务结果的技能（dy-action / xhs-action / sph-action / 监控类） | 标准化任务结果读取：按 taskUid 导出已完成任务的结构化结果表（作者/作品/用户/评论/条目及稳定标识） | 受控 MCP 只读工具或插件会话接口，返回与 TaskResultRecord 兼容的 JSON | 支持调用方提供规范 JSON/文件/报告文档与自定义 TaskResultSource；未接真实任务库时返回 TASK_RESULT_UNAVAILABLE |
| NI-04 | 全平台真实目标池（dy/xhs/sph 目标类技能） | 授权私有目标池查询：按平台/类型/特征返回已授权目标（作者主页、作品链接、评论文案与失效状态） | 私有配置或只读服务，带授权范围与失效标记；备数阶段禁止触发采集/互动 | 只接受调用方 provided.targets、任务结果或授权文件；缺失时返回 AUTHORIZED_TARGET_POOL_REQUIRED |
| NI-05 | 浏览器/微信/邮箱等设备绑定（全平台） | 统一设备描述接口：返回目标机浏览器档案标识、微信安装目录、唤醒快捷键、测试收件邮箱、产物目录 | 执行环境描述对象或配置接口，字段与本模块 DataPrepTarget 对齐 | 调用方通过 target 字段注入；必填缺失返回 BINDING_UNRESOLVED / DEVICE_BINDING_MISSING |
| NI-06 | 微信多开助手（wechat-multi-launch） | 启动前进程/窗口基线采样与启动后存活观察 | 由执行/验收模块提供采样文件（兼容 wechat_data.py check_launch） | 备数仅绑定安装目录与数量，不执行启动或采样 |
| NI-07 | 异常好友修改备注（wx-friend-check remark） | 上一任务发送结果表的标准读取/导出引用 | 允许执行端提供私有结果文件引用或任务结果表 | 缺少提供文件时返回 PRIOR_RESULT_REQUIRED，不推断实时好友状态 |
| NI-08 | 聊天记录生成工单提交分支（wxsubmit submit） | 付款凭证、客户资质、销售合同等授权原件引用 | 调用方提供私有文件清单，不做自动生成 | 缺失时返回 AUTHORIZED_SOURCE_MATERIAL_REQUIRED，禁止伪造凭证 |

## 接口约定建议

- 新增只读工具应沿用现有受控 MCP 的权限、账号范围、分页完整性与归属字段（host/environment/accountId/observedAt/taskUid/inventoryScope），便于本模块直接校验后写入原始快照。
- 不要求备数阶段获得写权限；备数只需要只读查询与明确授权边界。
