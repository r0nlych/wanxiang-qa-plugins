"""离线测试素材生成器。只写测试仓忽略目录，不含上传、MCP 或微信调用。"""
from pathlib import Path
from datetime import datetime
import json
import os
import random
import re
import secrets
import argparse
from hashlib import sha256
from openpyxl import Workbook, load_workbook

PREFIXES = ("151", "138", "173", "178", "139", "134", "166")
ROOT = Path(os.environ.get("WANXIANG_QA_ACTIVE_ROOT") or Path(__file__).resolve().parents[3]) / "data/private/wechat-auto-add-offline"


def numbers(base, per_prefix=10):
    """按用户规则递增至末尾，随机部分按号段均衡采样，所有候选去重并排除本人。"""
    if not re.fullmatch(r"1[3-9]\d{9}", base, re.ASCII):
        raise ValueError("请在进程变量 QA_PHONE_BASE 中提供本人手机号")
    ordered = [base[:7] + f"{n:04d}" for n in range(int(base[-4:])+1, 10000)]
    return ordered, sample_phones(ordered, per_prefix, {base})


def sample_phones(ordered, per_prefix, excluded):
    seen = set(ordered) | excluded
    rng = random.SystemRandom()
    sampled = []
    for prefix in PREFIXES:
        for _ in range(per_prefix):
            while True:
                phone = prefix + f"{rng.randrange(100000000):08d}"
                if phone not in seen:
                    break
            seen.add(phone)
            sampled.append(phone)
    rng.shuffle(sampled)
    return sampled


def generate(ordered, sampled, origin):
    dest = ROOT / (datetime.now().strftime("%Y%m%d-%H%M%S-")+secrets.token_hex(3))
    dest.mkdir(parents=True, exist_ok=False)
    a, b = "qa_wx_demo01", "qa_wx_demo02"
    x, y = (ordered + sampled)[:2]
    cases = []
    standard = ["微信号", "备注", "备注前缀"]

    def save(name, rows, count, headers=standard, extra=False, reason="", first=None):
        wb = Workbook()
        sheet = wb.active
        sheet.title = "仅供离线解析"
        if headers:
            sheet.append(headers)
        for row in rows:
            sheet.append(row)
        for line in sheet.iter_rows():
            for cell in line:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
                    cell.number_format = "@"
        if extra:
            wb.create_sheet("第二页").append(["微信号"])
            wb.worksheets[1].append([b])
        path = dest / (name+".xlsx")
        wb.save(path)
        wb.close()
        # 用另一遍读取确认号码不会变科学计数法，检查行列及内容。
        book = load_workbook(path, read_only=True)
        actual = list(book.active.values)
        expected = ([headers] if headers else []) + rows
        if len(actual) != len(expected) or any(
            tuple(None if v == "" else v for v in row) != got[:len(row)]
            for row, got in zip(expected,actual)
        ):
            raise ValueError("回读不一致 "+name)
        book.close()
        cases.append(dict(file=path.name, count=count, error=reason, first=first))

    save("01-空名单", [], 0)
    save("02-单手机号", [[x]], 1)
    save("03-递增全部", [[n] for n in ordered], len(ordered))
    save("04-七号段随机", [[n] for n in sampled], len(sampled))
    save("05-单微信号", [[a]], 1, ["微信号"])
    save("06-微信号手机号混合", [[a],[x],[b],[y]], 4)
    save("07-重复保留首行", [[x,"首行","甲"],[x,"后行","乙"],[y]], 2, first=[x,"首行","甲"])
    save("08-空行注释", [[None,"忽略"],["  "],["#备注"],[a]], 1)
    save("09-中文分隔符及空格", [[a+"，"+x+"；"+y+" "+a,"同一备注","组"]],3, first=[a,"同一备注","组"])
    save("10-英文逗号", [[a+","+b]], 1,first=[a,"",""])
    save("11-乱序列", [["前缀",a,"备注甲"]],1,["备注前缀","好友微信号","好友备注"],first=[a,"备注甲","前缀"])
    save("12-英文表头", [[a,"Note","A"]],1,["wechatid","remark","prefix"], first=[a,"Note","A"])
    save("13-微信号或手机号", [[x]],1,["微信号/手机号"])
    save("14-重复目标列", [[a,b]],None,["微信号","好友微信号"],reason="多个好友微信号")
    save("15-缺失目标列", [["昵称甲","备注"]],None,["昵称","备注"],reason="缺少好友微信号")
    save("16-未知表头", [[a,"备注"]],1,["自定义","列二"],first=[a,"备注",""])
    save("17-多工作表", [[a]],1,extra=True,first=[a,"",""])
    save("18-未填表头", [[a],[b]],1,headers=[],first=[b,"",""])
    save("19-空工作簿", [],0,headers=[])
    save("20-异常文本", [["123"],["1"*10],["1"*12],["1A345678901"],["+86"+x],["00000000000"],["1.51E+10"]],7)
    save("21-数字类型", [[int(x)]],1,first=[x,"",""])
    save("22-备注特殊字符", [[a,'中文,分号；&<>😀','群组_'],[b,"","仅前缀"]],2,first=[a,'中文,分号；&<>😀','群组_'])
    save("23-长备注",[[a,"试"*101,"前缀"*40]],1)
    save("24-首尾空白", [["  "+a+" ","  备注 ","  A "]],1,first=[a,"备注","A"])
    save("25-单列手机号", [[x],[y]],2,["手机号"])
    save("26-无关列", [["忽略",x,"备注"]],1,["序号","微信号","备注"],first=[x,"备注",""])
    save("27-别名wechat", [[a]],1,["wechat"])
    for i, size in enumerate([4,5,6,10,11,50,100],28):
        pool=ordered+sampled+[f"qa_batch_{k:03d}" for k in range(100)]
        if len(pool)>=size:
            save(f"{i}-批量{size}",[[n] for n in pool[:size]],size)
    # 非表单格式用于单独检查底层解析，绝不将这些文件传给客户端。
    for name,content,count in [("35-兼容.txt",a+"\n#注释\n"+b,2),
           ("36-兼容.csv",a+",备注,前缀\n"+b+",备注二",2),
           ("37-损坏.xlsx","NOT A ZIP",None),("38-零字节.xlsx","",None)]:
        (dest/name).write_text(content,encoding="utf8")
        cases.append(dict(file=name,count=count,error="zip" if count is None else ""))
    # 只测试导入语义；字符能被解析不代表能在微信中搜索。
    aliases = ["testalpha", "abc123", "qa_a01", "qa-a01", "QaAa01", "qaaa01",
               "abcde", "a"*20, "a"*21, "1qaabc", "测试昵称", "qa😀", "wxid_qa_only"]
    save("39-标识类型和大小写", [[name] for name in aliases],len(aliases))
    save("40-同备注不同用户", [[a,"同名","北京-"],[b,"同名","上海-"]],2,
         first=[a,"同名","北京-"])
    save("41-仅前缀", [[a,"","重点-"]],1, first=[a,"","重点-"])
    save("42-备注已含前缀", [[a,"北京-张先生","北京-"]],1,first=[a,"北京-张先生","北京-"])
    save("43-中文 空格 路径", [[a,"王经理","意向客户-"]],1,first=[a,"王经理","意向客户-"])
    save("44-相同目标号码和微信号", [[x,"模拟同一人"],[a,"模拟同一人"]],2)
    save("45-十行混合", [[a],[b],[x],[y],[a],[x],["  "],["#忽略"],["not_found"],["123"]],6)
    save("46-含公式符号的文本", [[a,"=1+1","+前缀"]],1,first=[a,"=1+1","+前缀"])
    save("47-英文分号和制表符", [[a+";"+b+"\t"+x]],3)
    save("48-仅备注无目标", [[None,"只有备注","未填写"]],0)
    for case in cases:
        case["sha256"]=sha256((dest/case["file"]).read_bytes()).hexdigest()
    manifest=dict(offlineOnly=True, formatVersion=2, origin=origin, sequence=len(ordered),
                  random=len(sampled), prefixes=PREFIXES,cases=cases)
    (dest/"cases.json").write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding="utf8")
    return dest


def existing():
    """只复用本仓私有目录中标为离线的批次，旧版只提取已生成的候选，不反推用户号码。"""
    for folder in sorted(ROOT.glob("*"),reverse=True):
        if folder.is_symlink() or not re.fullmatch(r"\d{8}-\d{6}-[a-f0-9]{6}", folder.name):
            continue
        index=folder/"cases.json"
        if not index.is_file():
            continue
        meta=json.loads(index.read_text(encoding="utf8"))
        if meta.get("offlineOnly") is not True:
            continue
        if meta.get("formatVersion")==2:
            rows=meta["cases"]
            if len(rows)!=48 or len({r["file"] for r in rows})!=48:
                raise ValueError("清单缺项，请重新备数")
            for case in rows:
                file=folder/case["file"]
                if (not re.fullmatch(r"\d\d-[^/\\:]+\.(xlsx|csv|txt)",case["file"])
                        or file.resolve().parent!=folder.resolve() or not file.is_file()
                        or sha256(file.read_bytes()).hexdigest()!=case.get("sha256")):
                    raise ValueError("离线文件缺失或内容变化，请检查该批次")
            return folder
        if len(meta.get("cases",[]))!=38:
            continue
        def read(filename):
            book=load_workbook(folder/filename,read_only=True)
            try:
                return [r[0] for r in book.active.iter_rows(min_row=2,values_only=True)]
            finally:
                book.close()
        ordered, sampled=read("03-递增全部.xlsx"),read("04-七号段随机.xlsx")
        all_numbers=ordered+sampled
        if (len(ordered)!=meta["sequence"] or len(sampled)!=70 or
                not all(isinstance(n,str) and re.fullmatch(r"1[3-9][0-9]{9}",n) for n in all_numbers)
                or len(set(all_numbers))!=len(all_numbers)
                or not all(int(y)==int(x)+1 for x,y in zip(ordered,ordered[1:]))
                or not all(sum(n.startswith(k) for n in sampled)==10 for k in PREFIXES)):
            raise ValueError("已有候选不符合去重、递增或号段规则")
        return generate(ordered,sampled,"复用已核对的私有候选")
    return None


def phone_sheet():
    # 中间四位保留前导零，同一号段内不重复。
    prefixes = ("151","138","176","135","134","178")
    suffix = "4861"
    rng = random.SystemRandom()
    sampled = [f"{prefix}{middle:04d}{suffix}" for prefix in prefixes
               for middle in rng.sample(range(10000), 150)]
    rng.shuffle(sampled)
    folder = ROOT.parent / "link-qa" / "wxauto-add" / "offline"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "phones.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "手机号测试样本"
    ws.append(["微信号/或手机号", "备注", "备注前缀"])
    for n in sampled:
        ws.append([n, "随机样本", "QA-"])
        ws.cell(ws.max_row,1).number_format = "@"
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    for col in "ABC":
        ws.column_dimensions[col].width = 22
    from openpyxl.styles import Font, PatternFill
    for cell in ws[1]:
        cell.font = Font(bold=True,color="FFFFFF")
        cell.fill = PatternFill("solid",fgColor="164863")
    temp = folder / (secrets.token_hex(6)+".xlsx")
    wb.save(temp)
    check = load_workbook(temp,read_only=True)
    ids = [r[0] for r in check.active.iter_rows(min_row=2,values_only=True)]
    check.close()
    assert ids == sampled and len(set(ids)) == len(ids)
    assert all(sum(n.startswith(prefix) for n in sampled)==150 for prefix in prefixes)
    assert all(len(n)==11 and n.isdecimal() and n.endswith(suffix) for n in ids)
    temp.replace(path)
    (folder/"cases.json").write_text(json.dumps(dict(offlineOnly=True,sequence=0,prefixes=prefixes,suffix=suffix,random=len(sampled),file=path.name,sha256=sha256(path.read_bytes()).hexdigest())),encoding="utf8")
    print(len(ids))


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--ensure",action="store_true",help="优先选择本机完整批次")
    parser.add_argument("--phones",action="store_true",help="汇总生成离线手机号表")
    args=parser.parse_args()
    if args.phones:
        phone_sheet()
        raise SystemExit(0)
    current=existing() if args.ensure else None
    if current is None:
        seed=os.environ.get("QA_PHONE_BASE","").strip()
        # 新机器没有私有配置时按合成基准生成 100 个递增样本，单独标注来源。
        sample_base = "199" + "0000" + "9899"
        current=generate(*numbers(seed or sample_base),"私有基准" if seed else "合成基准，仅供离线")
    print(current.name)
