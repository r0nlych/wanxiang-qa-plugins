# 42 技能备数覆盖清单

本文件由 `catalog.ts` 自动生成；覆盖微信 18、抖音 9、小红书 8、视频号 7，共 42 个技能。

| 平台 | 技能 slug | 名称 | 是否需要备数 | 数据获取方式 / 无需备数原因 |
| :--- | :--- | :--- | :--- | :--- |
| wechat | `wxauto-add` | 精准客资自动添加 | 需要 | 微信当前登录账号（wechat_accounts）；显式名单或默认表 wxauto-add/targets.xlsx，保留输入顺序与重复行；无需好友快照，关系仅按已有证据标记；生成 微信号/备注/备注前缀 导入表；共享文案 add_hello |
| wechat | `wx-batch-contact-tags` | 批量客资标签标记 | 需要 | 微信当前登录账号与完整好友快照（wechat_contacts --all）；按有标签/无标签/指定标签/未选对照筛选好友并保留原标签基线；生成 微信号/昵称/标签 导入表；共享合成工作簿用于离线边界对照 |
| wechat | `wx-batch-remark-edit` | 批量客资备注修改 | 需要 | 微信当前登录账号、完整好友快照与原始备注/标签基线；按备注状态筛选并生成 好友微信号/备注/昵称 + 备注 导入表与恢复表；仅导出分支使用共享异常名单素材 wechat/export（按 cases.json 对照） |
| wechat | `wx-batch-timeline` | 矩阵朋友圈分发 | 需要 | 两个已登录微信账号（wechat_accounts，要求互异）；共享文案 moments_text/moments_gallery 与多图素材；组合为账号列表与两条朋友圈内容；多图组按顺序匹配共享图片 |
| wechat | `wx-customer-intent` | 微信客户意向智能分级 | 需要 | 微信当前登录账号与自然月时间窗（由本模块计算已结束月份或取显式月份）；三档判定规则文案取共享合成文案 intent_kw_a/b/c；会话内容由技能运行时读取本地微信库，无需外部导入；可保留账号好友基线快照 |
| wechat | `wx-delete-moments` | 朋友圈周期清理 | 需要 | 专用微信账号（wechat_accounts）与明确日期区间数组；共享离线对照 wechat/accounts.adoc#wx-clean；朋友圈列表基线需只读快照接口（当前 MCP 未提供，记录接口需求）；无快照时仅返回账号与时间窗并标注未验证 |
| wechat | `wx-follow-timeline` | 朋友圈智能跟发 | 需要 | 微信当前登录账号、来源好友（好友快照筛选）与起止时间窗；共享离线对照 wechat/accounts.adoc#wx-feed；来源好友与时间窗写入结构化数据；朋友圈动态基线需只读快照接口 |
| wechat | `wx-friend-check` | 导出异常好友 | 需要 | 仅导出分支：共享异常名单对照 wechat/export（cases.json 指定输入与期望）；修改备注分支：需要上一任务发送结果表（调用方提供私有文件），实时好友状态无法由通讯录快照推断 |
| wechat | `wx-invite-to-group` | 客群批量拉新助手 | 需要 | 微信当前登录账号、群聊快照（wechat_chatrooms）精确匹配目标群与好友快照；生成 微信号/显示隐藏快捷键/群名/好友微信号 导入表；共享离线对照 wx-people + wx-invite（含 41 人分片边界与跨群对照） |
| wechat | `wx-kefu` | AI客服助手 | 需要 | 微信当前登录账号与独占备注好友（避免误回非测试联系人）；共享固定问答规则 kefu_triggers 与可选图片/视频欢迎语素材；会话记录与时间线由技能本地读取；共享离线对照 wx-dialog |
| wechat | `wx-moments-activate-new` | 微信朋友圈客资激活 | 需要 | 微信当前登录账号与测试目标好友（按微信号/昵称/备注/标签筛选）；生成 好友微信号（选填）/微信昵称备注名（选填）/微信标签（选填） 模板表；保留原备注与标签基线，按需匹配共享图片/视频素材（仅显式启用视觉时） |
| wechat | `wx-moments-activate` | 朋友圈客资智能激活 | 需要 | 旧版客户端要求的 微信账号+唤醒快捷键 绑定；好友快照筛选目标并生成 好友微信号/昵称备注/标签 导入表；共享离线对照 wx-feed 与 wx-legacy（旧版时间选项单独核对） |
| wechat | `wx-overlap-detect` | 多账号客资去重检测 | 需要 | 2 至 20 个互异的已登录微信账号（wechat_accounts + 逐账号完整好友快照）；按稳定身份 inventoryRef 计算并集/至少两簿重叠/共同交集，返回多账号快照与对照候选；共享离线对照 wx-people（最小子集、两簿、三簿、空交集与重复账号） |
| wechat | `wx-reply-status` | 微信客户回复状态 | 需要 | 已登录微信账号与时间窗口（time_value + time_unit）；会话最后发言信息由技能本地读取微信库；无需外部导入文件；共享离线对照 wx-dialog；可保留账号好友基线快照 |
| wechat | `wechat-multi-launch` | 微信多开助手 | 无需备数 | 仅需目标设备微信安装目录与启动数量，无需准备好友、文案或导入文件；本模块只返回设备绑定和采样接口提示 |
| wechat | `wxcontacts-db-msg` | 存量客户激活 | 需要 | 微信当前登录账号、完整好友快照与测试目标；生成 昵称/微信号/备注/消息1..消息4 导入表；支持文字、图片、文件与追加消息；共享文案 dm_short/dm_long/dm_special/dm_media_begin/dm_media_end 与编号图片；共享离线对照 wx-message（缺消息、兜底、追加、图文顺序） |
| wechat | `wxcontacts-db` | 私域客资盘点 | 需要 | 微信当前登录账号（wechat_accounts）；通过 wechat_contacts --all 与 wechat_chatrooms --all 获取完整好友、群聊、备注、标签并保存原始快照；按包含/排除备注与标签条件预检筛选结果，供后续导出验收对照 |
| wechat | `wxsubmit` | 微信聊天记录生成钉钉工单 | 需要 | 微信当前登录账号与客户对象（好友快照按精确标识/备注/昵称匹配，同名歧义直接报缺失）；信息提取/草稿分支：共享合成字段与共享图片用于聊天截图；提交分支的付款凭证、资质、合同必须由调用方提供原件，禁止伪造；共享离线对话样例 wx-order |
| dy | `dy-action` | 抖音Agent互动助手 | 需要 | 来源任务模式复用已完成业务任务结果（source-task 绑定，筛选明确目标项）；手动/导入模式使用真实目标池或 链接 导入表；评论文案/私信文案语料优先用调用方文案，缺省复用共享语料；共享离线格式见 douyin/targets.adoc |
| dy | `dy-author` | 抖音作者作品意向匹配 | 需要 | 作者主页链接池（长链/短链/sec_uid/分享口令）或 链接 导入表；共享检索词与过滤词来自 common/keywords.adoc 与 common/filters.adoc；真实作者来自真实目标池或已有任务结果，共享仓另提供离线占位格式 |
| dy | `dy-keyword-author` | 抖音行业词作者集 | 需要 | 无需文件或真实目标；从共享词表 common/keywords.adoc 选行业词与特征词；屏蔽昵称词取自 common/filters.adoc name，边界对照取 common/edge.adoc |
| dy | `dy-keyword-user` | 抖音行业词用户集 | 需要 | 无需文件或真实目标；共享行业词、昵称屏蔽词与地区候选；用户认证类型/粉丝区间由参数生成模块选值，素材侧提供边界说明与离线特征矩阵引用 |
| dy | `dy-keyword` | 抖音行业词作品意向匹配 | 需要 | 无需文件或真实目标；共享行业词与意向/评论/昵称屏蔽词；按需求选择行业标签与特征标签，边界组合来自 common/edge.adoc |
| dy | `dy-monitor-user` | 抖音作者新评速递 | 需要 | 单个作者主页/分享口令/sec_uid（来自真实目标池或已有行业词作者集任务结果）；监控首轮基线由首次任务结果记录；通知邮箱为可选绑定，必须来自调用方配置 |
| dy | `dy-monitor` | 抖音新评速递 | 需要 | 单个作品链接（视频或图文，来自真实目标池或已有任务结果）；监控基线评论由首轮任务结果提供；通知邮箱可选，必须由调用方配置 |
| dy | `dy-video-comment` | 抖音行业词作品评论助手 | 需要 | 搜索来源使用共享行业词与屏蔽词；导入来源使用作品链接或共享离线 链接 模板；评论文案优先用调用方文案，缺省复用共享语料；共享离线导入夹具 douyin/tables 与 common/comment-corpus*.txt |
| dy | `dy-video` | 抖音精准作品意向匹配 | 需要 | 作品链接池（视频与图文、长短链/分享口令/作品 ID）或 链接 导入表；共享触发词/屏蔽词与离线异常格式对照 douyin/targets.adoc#abnormal；真实作品来自真实目标池或已有任务结果 |
| xhs | `xhs-action` | 小红书Agent互动助手 | 需要 | 来源任务模式复用已完成小红书任务结果（作者集/评论用户）并选择目标项；手动/导入模式使用作者主页链接池或 链接 导入表；评论/私信模板优先用调用方文案，缺省复用共享语料；离线格式见 xiaohongshu/targets.adoc |
| xhs | `xhs-author` | 小红书作者作品意向匹配 | 需要 | 作者主页链接池或 链接 导入表；共享触发词与屏蔽词来自 common/keywords.adoc 与 common/filters.adoc；共享离线占位见 xiaohongshu/targets.adoc#authors |
| xhs | `xhs-keyword-author` | 小红书行业词作者集 | 需要 | 无需文件或真实目标；共享行业词与屏蔽词（支持统一/分开两种屏蔽模式）；默认行业词可从手冲咖啡/露营装备等共同词表取用，边界对照取 common/edge.adoc |
| xhs | `xhs-keyword-comment` | 小红书笔记评论助手 | 需要 | 共享行业词与评论/昵称屏蔽词；评论文案优先用调用方文案，缺省复用共享语料；共享离线筛选对照见 shipinhao/targets.adoc#social-comments |
| xhs | `xhs-keyword` | 小红书行业作品意向匹配 | 需要 | 无需文件或真实目标；共享行业词、触发词与屏蔽词；边界值见目标人数 1-5000、关键词最多 300；离线样本复用 tests/e2e/xhs-keyword/samples.ts |
| xhs | `xhs-monitor-user` | 小红书作者动态速递 | 需要 | 单个作者主页链接（真实目标池或已有任务结果）；首轮作品与评论基线来自首次任务结果；通知邮箱可选，必须由调用方配置 |
| xhs | `xhs-monitor-video` | 小红书新评速递 | 需要 | 单个笔记完整链接（真实目标池或已有任务结果）；首轮历史评论与新评基线来自首次任务结果；通知邮箱可选，必须由调用方配置 |
| xhs | `xhs-video` | 小红书精准作品意向匹配 | 需要 | 笔记链接池（长链/短链/笔记 ID）或 链接 导入表；共享触发词与屏蔽词；真实笔记来自真实目标池或已有任务结果 |
| sph | `sph-action` | 视频号批量互动助手 | 需要 | 必须复用已完成来源任务结果（task_source 必填），按来源任务条目筛选明确目标项；互动文案 content 必须由调用方提供；共享离线对照公共素材 social-action |
| sph | `sph-author` | 视频号作者作品意向匹配 | 需要 | 视频号作者主页链接池（真实目标池或已有任务结果）；共享触发词与屏蔽词；活跃时间/属地由参数生成模块选择 |
| sph | `sph-keyword` | 视频号行业词作品意向匹配 | 需要 | 无需文件或真实目标；共享行业词、购买意向词、屏蔽词与属地候选；离线搜索/评论对照见 shipinhao/targets.adoc#social-search 与 social-comments |
| sph | `sph-monitor` | 视频号新评速递 | 需要 | 作品链接列表（url_origin）与测试收件邮箱（email 必填）；首轮历史评论与新增评论基线来自首次任务结果；通知邮箱必须由调用方配置，离线才可使用 example.invalid 占位 |
| sph | `sph-post` | 视频号行业词作者集 | 需要 | 无需文件或真实目标；共享行业检索词与目标作者数量；离线作者/作品去重对照见 shipinhao/targets.adoc#social-search |
| sph | `sph-user` | 视频号行业词用户集 | 需要 | 无需文件或真实目标；共享行业检索词与用户数量；同名不同身份/用户与作品区分对照见 shipinhao/targets.adoc#social-search |
| sph | `sph-video` | 视频号精准作品意向匹配 | 需要 | 视频号作品链接列表（video_url）；共享触发词/屏蔽词；真实作品来自真实目标池或已有任务结果，离线对照 social-search/social-comments |
