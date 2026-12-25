"""从已获准的本地快照选材、比对和生成工作簿。无网络、任务提交或自动恢复。"""
import json
import sys
from collections import Counter
from pathlib import Path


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
    allowed = scope["approved"]
    if not isinstance(allowed, list) or not allowed or len(set(allowed)) != len(allowed):
        raise ValueError("必须明确给出不重复的授权标识")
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


def main(args):
    mode, *paths = args
    def read(path):
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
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
    except (ValueError, TypeError, KeyError, AttributeError, OSError, ImportError):
        sys.exit("备数未完成，请核对私有快照、授权范围、输入格式、依赖与输出位置")
