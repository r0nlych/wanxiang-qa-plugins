"""从本地好友快照选材、比对和生成工作簿。无网络、任务提交或自动恢复。"""
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from zipfile import BadZipFile


def snapshot(reply):
    data = reply["data"]
    rows = data["items"]
    if (reply.get("ok") is not True or reply.get("tool") != "wechat_contacts"
            or data.get("complete") is not True or not isinstance(rows, list)
            or data.get("total") != len(rows) or data.get("next") is not None):
        raise ValueError("名单不完整")
    owner = (reply["host"], reply["environment"], data["account"]["accountId"], data["observedAt"])
    if not all(isinstance(x, str) and x.strip() for x in owner):
        raise ValueError("快照缺少归属")
    return owner, rows


def select(reply, scope):
    owner, rows = snapshot(reply)
    if list(owner[:3]) != scope["owner"]:
        raise ValueError("设备、环境或账号不符")
    allowed = scope.get("approved")
    if allowed is None or allowed == "*" or (isinstance(allowed, list) and len(allowed) == 0):
        selected = []
        for row in rows:
            if row.get("type") != "好友":
                continue
            if not isinstance(row.get("remark"), str) or not isinstance(row.get("labels"), list):
                raise ValueError("缺少原值")
            selected.append(row)
        return selected
    if not isinstance(allowed, list) or len(set(allowed)) != len(allowed):
        raise ValueError("approved 若提供必须为不重复的标识列表")
    selected = []
    for ref in allowed:
        hits = [r for r in rows if r.get("inventoryRef") == ref]
        if not isinstance(ref, str) or not ref.strip() or len(hits) != 1 or hits[0].get("type") != "好友":
            raise ValueError("对象不唯一或不是个人好友")
        row = hits[0]
        if not isinstance(row.get("remark"), str) or not isinstance(row.get("labels"), list):
            raise ValueError("缺少原值")
        selected.append(row)
    return selected


def compare(before, after, scope):
    left, right = select(before, scope), select(after, scope)
    if (not before["data"].get("taskUid") or not before["data"].get("inventoryScope")
            or after["data"].get("inventoryScope") != before["data"]["inventoryScope"]
            or after["data"].get("cached") is not False
            or after["data"]["observedAt"] <= before["data"]["observedAt"]
            or not after["data"].get("taskUid")
            or after["data"]["taskUid"] == before["data"].get("taskUid")):
        raise ValueError("需要独立刷新后的同账号快照")
    # 只输出授权序号和差异摘要，原值留在私有输入中。
    return [{"index": i, "remarkChanged": a["remark"] != b["remark"],
             "added": len(set(b["labels"]) - set(a["labels"])),
             "removed": len(set(a["labels"]) - set(b["labels"]))}
            for i, (a, b) in enumerate(zip(left, right), 1)]


def overlap(replies):
    groups = [snapshot(r) for r in replies]
    scopes = {r["data"].get("inventoryScope") for r in replies}
    if (len(scopes) != 1 or not all(scopes)
            or any(r["data"].get("filtered") is not False for r in replies)):
        raise ValueError("仅能比较同一身份范围内的完整无筛选盘点")
    if not 2 <= len(groups) <= 20 or len({o[:2] for o, _ in groups}) != 1:
        raise ValueError("需同机同环境的多账号快照")
    if len({o[2].casefold() for o, _ in groups}) != len(groups):
        raise ValueError("重复账号")
    counts = Counter()
    for _, rows in groups:
        refs = [r.get("inventoryRef") for r in rows if r.get("type") == "好友"]
        if not all(refs) or len(set(refs)) != len(refs):
            raise ValueError("缺少唯一比对标识")
        counts.update(refs)
    return {"union": len(counts), "shared": sum(n >= 2 for n in counts.values()),
            "intersection": sum(n == len(groups) for n in counts.values())}


def workbook(reply, scope, target):
    from openpyxl import Workbook, load_workbook
    headers = {"remark": ["好友微信号", "新备注"], "tags": ["微信号", "标签"],
               "message": ["昵称", "微信号", "备注", "消息一"]}
    action = scope["purpose"]
    rows = select(reply, scope)
    values = scope["values"]
    if not isinstance(values, list) or len(values) != len(rows) or target.suffix.lower() != ".xlsx":
        raise ValueError("行数或文件格式不符")
    ids = Counter(str(r.get("wechatId") or "").casefold() for r in reply["data"]["items"])
    body = [headers[action]]
    for row, value in zip(rows, values):
        who = row.get("wechatId")
        if not who or who.strip() != who or ids[who.casefold()] != 1 or not isinstance(value, str) or not value.strip():
            raise ValueError("缺少唯一微信号或明确内容")
        body.append(["", who, "", value] if action == "message" else [who, value])
    book = Workbook()
    for row in body:
        book.active.append(row)
    for row in book.active:
        for cell in row:
            cell.data_type = "s"
            cell.number_format = "@"
    # 先在内存中回读，再独占创建；绝不覆盖既有工作簿。
    from io import BytesIO
    buf = BytesIO()
    book.save(buf)
    check = load_workbook(buf, read_only=True)
    try:
        if [[x or "" for x in row] for row in check.active.values] != body:
            raise ValueError("工作簿回读不一致")
    finally:
        check.close()
    with target.open("xb") as out:
        out.write(buf.getvalue())
    return {"prepared": len(rows), "submitted": False}


def check_launch(batch, detail, observations):
    """对照主力机的进程采样与指定代次的回执。进程存活不代表已经登录。"""
    def ms(tag):
        stamp = datetime.fromisoformat(tag.replace("Z", "+00:00"))
        if stamp.tzinfo is None:
            raise ValueError("任务时间缺少时区")
        return round(stamp.timestamp() * 1000)
    skill = "com.wanfan.wechat-multi-launch"
    matches = [t for row in batch["rows"] if row["skillId"] == skill and row.get("submission") == "accepted"
               and row.get("version") == detail["version"] and row.get("operationId") == detail["operationId"]
               for t in row.get("tasks", []) if t["taskUid"] == detail["taskUid"]]
    if (batch["target"] != "local" or batch["simulation"] is not False or detail["mode"] != "live"
            or detail["skillId"] != skill or detail["status"] != "RECORDED" or detail["outcome"] != "completed"
            or not detail["host"] or batch["host"] != detail["host"] or len(matches) != 1
            or type(detail["generation"]) is not int or detail["generation"] < 0
            or matches[0].get("generation") != detail["generation"] or matches[0].get("outcome") != "completed"):
        raise ValueError("任务或代次不一致")
    start, end = ms(batch["created"]), ms(detail["endedAt"])
    # 五秒是测试观察窗，不能据此推断产品承诺了固定的启动耗时。
    if (not observations or start > end or observations[0]["time"] > start
            or observations[-1]["time"] < end + 5000):
        raise ValueError("采样未覆盖基线或稳定观察窗")
    session = observations[0]["session"]
    samples = []
    for i, snap in enumerate(observations):
        if (snap["host"] != batch["host"] or snap["session"] != session
                or i and not 0 < snap["time"] - observations[i-1]["time"] <= 2500):
            raise ValueError("采样来源或时间不连续")
        procs = {(p["pid"], p["created"]): p["window"] for p in snap["procs"] if p["session"] == session}
        if len(procs) != len(snap["procs"]):
            raise ValueError("采样含重复或跨会话进程")
        samples.append(procs)
    records = detail["evidence"]["rows"]["results"]
    pids = [r["pid"] for r in records if r["status"] == "launched"]
    if (not pids or len(pids) != len(set(pids)) or any(type(p) is not int or p <= 0 for p in pids)
            or len(records) != detail["counts"]["target"]):
        raise ValueError("启动明细不完整或编号重复")
    seen = set().union(*samples)
    verified = {key for key in seen if key[0] in pids and start <= key[1] <= end
                and sum(other[0] == key[0] for other in seen) == 1 and key not in samples[0]}
    remaining = verified.intersection(samples[-1])
    return {"reported": len(pids), "surviving": len(remaining), "exited": len(verified - remaining),
            "unverified": len(pids) - len(verified), "windows": sum(bool(samples[-1][p]) for p in remaining),
            "baselineLost": len(samples[0].keys() - samples[-1].keys()),
            "observedMsAfterReport": observations[-1]["time"] - end}


def check_export(manifest, case, target):
    """仅比对指定文件与冻结的合成预期，不推断任务、账号或真实好友关系。"""
    from openpyxl import load_workbook
    columns = ["昵称", "微信号", "备注", "好友状态"]
    expected = manifest["cases"][case]["expected"]
    if (manifest["columns"] != columns or not isinstance(expected, list) or not expected
            or any(not isinstance(row, list) or len(row) != len(columns)
                   or any(v is not None and not isinstance(v, str) for v in row) for row in expected)
            or not target.is_absolute() or target.suffix.lower() != ".xlsx"):
        raise ValueError("请使用明确的导出表和预期")
    book = load_workbook(target, read_only=True, data_only=False, keep_links=False)
    try:
        rows = iter(book.active)
        header = [c.value for c in next(rows, ())]
        if len(book.worksheets) != 1 or header != columns:
            return {"columnsMatch": False, "rowsMatch": False}
        actual = []
        for row in rows:
            if any(c.data_type == "f" for c in row):
                return {"columnsMatch": True, "rowsMatch": False, "formula": True}
            actual.append(tuple(c.value for c in row))
    finally:
        book.close()
    # 保留空单元格和前导零。不能用集合去重，否则一行重复、一行漏导会被误判。
    original = [tuple(row) for row in expected]
    left, right = Counter(original), Counter(actual)
    # 仅匹配双方均唯一的非空微信号。不能凭同名配对，也不能把备注变化说成整行漏导。
    def by_id(values):
        ids = Counter(row[1] for row in values if row[1])
        return {row[1]: row for row in values if row[1] and ids[row[1]] == 1}
    before, after = by_id(original), by_id(actual)
    changed = Counter()
    paired = 0
    for key in before.keys() & after.keys():
        if before[key] != after[key]:
            paired += 1
            changed.update(col for col, a, b in zip(columns, before[key], after[key]) if a != b)
    return {"columnsMatch": True, "rowsMatch": left == right, "sameOrder": original == actual,
            "expected": len(original), "actual": len(actual), "changedRows": paired,
            "changedByColumn": dict(changed), "missing": sum((left - right).values()) - paired,
            "extra": sum((right - left).values()) - paired}


def main(args):
    mode, *paths = args
    def read(path):
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    if mode == "check-launch" and len(paths) == 3:
        samples = [json.loads(line) for line in Path(paths[2]).read_text(encoding="utf-8-sig").splitlines()]
        return check_launch(read(paths[0]), read(paths[1]), samples)
    if mode == "check-export" and len(paths) == 3:
        return check_export(read(paths[0]), paths[1], Path(paths[2]))
    if mode == "overlap":
        return overlap([read(p) for p in paths])
    if mode == "compare" and len(paths) == 3:
        return compare(read(paths[0]), read(paths[1]), read(paths[2]))
    if mode == "workbook" and len(paths) == 3:
        output = Path(paths[2])
        if not output.is_absolute():
            raise ValueError("请使用私有输出绝对路径")
        return workbook(read(paths[0]), read(paths[1]), output)
    if mode == "candidates" and len(paths) == 2:
        rows = select(read(paths[0]), read(paths[1]))
        return [{"index": i, "hasRemark": bool(r["remark"]), "labelCount": len(r["labels"])}
                for i, r in enumerate(rows, 1)]
    raise ValueError("请核对参数")


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except (ValueError, TypeError, KeyError, AttributeError, OSError, ImportError, BadZipFile):
        sys.exit("备数或核对未完成，请核对快照、范围配置、输入格式、依赖与输出位置")
