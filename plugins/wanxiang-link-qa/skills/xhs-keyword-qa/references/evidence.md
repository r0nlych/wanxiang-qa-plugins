# 指定任务证据

以下是给 Agent 的核对参考。verify 只关联同机同任务同代次的证据，不给业务结论。

先锁定主机、时间段、市场技能 ID、版本、taskUid 和执行代次 generation（可以为 0）。不同机器或轮次分别报告。只核对获准查看的数据。按任务和分类读取全部分页，不能拿当前页行数当总数。用任务参数快照及同一任务 Store 的记录逐列对照。历史报告仅可作为明确指定的复核对象。

## 核对口径

- 输入共 17 个字段，分别屏蔽和统一屏蔽只能选其一。统一用 kws_no，分别用 kws_no_comment 和 kws_no_name。不要将隐藏页值带入。浏览器只核对同一档案的绑定，其他参数按原类型逐一比对。
- video 为作品，custom 为意向客户，用 video_id 关联。2.0.0/2.0.1 另有一行 summary，核对 match_count、note_count。2.0.6 清单无 summary，只查两表及客户进度，不伪造汇总。多条评论可能合在同一客户行，不能按评论条数统计。空结果标明未验证匹配效果。
- 2.0.0 读取 metrics.customers。2.0.1 读取 finished 和 total，分别对照客户数和目标人数。完成状态和达到目标分开判断。目标未达时另报实际差额与停止原因。
- 在本机核对触发词、昵称和评论屏蔽、地域与时效。仅保留布尔判定及差异字段名。不能从作品数、单一命中或没有失败日志推断全部条件生效。

## verify 接收的脱敏 evidence.json

复用独立批次目录下的脱敏核验记录。报告路径、主机、任务号和代次必须从待核对目标独立确定。不要用报告自身的值代替预期身份。已有记录字段不足就标未验证，不补造成功标记。

| 字段 | 来源 |
|---|---|
| host、taskUid、skillId、version、status | 指定机、任务、市场技能和最终状态 |
| submitted、progress | 本轮提交的完整表单值及当前版本的终态进度。档案 ID 可在核对后脱敏 |
| kinds | 按版本两项或三项，每项含 kind、完整 count、可见列名数组 columns |
| recordCount | 申明结果记录总数，仅三表版包含汇总行 |
| proof.summary | generation、source 为 market、started、ended、status、logs 条数 |
| proof.rollup | 仅三表版，同轮 summary 的 note_count、match_count |
| proof.allLinked、proof.rowChecks、proof.mismatches | 所有结果是否属于本轮、逐值核对次数、差异项数组 |
| proof.actualFields、proof.sameBrowser、proof.nonBrowserDiff | 快照字段名数组、档案是否一致、其余差异字段名数组 |
| proof.hit、proof.excluded、proof.associated | 回读客户是否匹配、是否触发排除规则、能否关联本轮作品。多客户时分别按全部命中、任一被排除、全部关联汇总 |

核验器只检查报告内部一致性，不读取业务库、不写原文。现场缺少日志、进度、完整分页或跨表关联时，明确哪一层未验证。
