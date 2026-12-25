"""离线数据入口只接受插件内置合成行，工作簿不上传，禁止把路径用于实跑。"""
from pathlib import Path
from io import BytesIO
from hashlib import sha256
import json, sys, re
from openpyxl import Workbook, load_workbook

slug=sys.argv[1]
assert re.fullmatch('[a-z0-9-]+',slug)
base=Path.cwd().resolve()
for part in ('data','private','market-v2',slug):
    base=base/part
    base.mkdir(exist_ok=True)
    if base.resolve()!=base:
        raise ValueError('样本目录存在链接')
rows=json.loads(sys.stdin.buffer.read().decode('utf8'))
key=sha256(json.dumps(rows,ensure_ascii=False).encode()).hexdigest()[:16]
base=base/key
base.mkdir(exist_ok=True)
if base.resolve()!=base:
    raise ValueError('样本目录存在链接')
cases={'QA_OFFLINE.xlsx':rows,'empty.xlsx':rows[:1],'duplicate.xlsx':rows+[rows[1]],'bad-header.xlsx':[['无效表头']]+rows[1:]}
for name,values in cases.items():
    dest=base/name
    if dest.is_symlink():
        raise ValueError('离线文件不能是链接')
    if not dest.exists():
        wb=Workbook()
        wb.active.title='仅限离线'
        for row in values:
            wb.active.append(row)
        for row in wb.active.iter_rows():
            for cell in row:
                cell.data_type='s'
                cell.number_format='@'
        buffer=BytesIO()
        wb.save(buffer)
        wb.close()
        with dest.open('xb') as f:
            f.write(buffer.getvalue())
    wb=load_workbook(dest,read_only=True)
    try:
        actual=[[c or '' for c in row] for row in wb.active.values]
        # Excel 按最宽行补空单元格。错误表头只有一列，其余各列必须确实为空。
        width=max(len(row) for row in values)
        expected=[row+[""]*(width-len(row)) for row in values]
        if actual!=expected:
            raise ValueError('离线样本内容不一致')
    finally:
        wb.close()
print(json.dumps([str((base/name).relative_to(Path.cwd().resolve())) for name in cases]))
