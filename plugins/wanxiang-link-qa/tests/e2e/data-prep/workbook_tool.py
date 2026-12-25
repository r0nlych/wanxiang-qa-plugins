"""自动备数工作簿读写工具：按业务模板生成 XLSX、独占创建并回读校验。无网络、无业务调用。"""
import base64
import hashlib
import io
import json
import os
import sys
from datetime import date, datetime, time
from pathlib import Path


def normalize_cell(value):
    if value is None:
        return None
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value
    return str(value)


def read_book(path):
    from openpyxl import load_workbook

    wb = load_workbook(path, read_only=True, data_only=False)
    try:
        sheets = []
        for ws in wb.worksheets:
            rows = []
            formula_cells = 0
            for row in ws.iter_rows():
                values = []
                for cell in row:
                    if getattr(cell, "data_type", None) == "f":
                        formula_cells += 1
                    values.append(normalize_cell(cell.value))
                rows.append(values)
            sheets.append({"name": ws.title, "rows": rows, "formulaCells": formula_cells})
        return {"ok": True, "sheets": sheets}
    finally:
        wb.close()


def write_book(spec):
    from openpyxl import Workbook, load_workbook

    out_path = Path(spec["outPath"])
    headers = ["" if h is None else str(h) for h in spec.get("headers", [])]
    rows = spec.get("rows", [])
    text_cols = set(spec.get("textColumns") or [])
    template_path = spec.get("templatePath")
    sheet_name = spec.get("sheetName") or "Sheet1"

    if template_path:
        wb = load_workbook(template_path)
        ws = wb.active
        actual_header = [normalize_cell(c.value) for c in ws[1]]
        while actual_header and (actual_header[-1] is None or actual_header[-1] == ""):
            actual_header.pop()
        actual_header = ["" if v is None else str(v) for v in actual_header]
        if actual_header != headers:
            raise ValueError("TEMPLATE_HEADER_MISMATCH")
        # 模板必须是空白模板：表头以下不得有非空单元格。
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                if cell.value not in (None, ""):
                    raise ValueError("TEMPLATE_NOT_BLANK")
        start_row = 2
        # 清理模板中已有的空白格式行，避免生成多余空行。
        if ws.max_row > 1:
            ws.delete_rows(2, ws.max_row - 1)
        ws.title = spec.get("sheetName") or ws.title
    else:
        wb = Workbook()
        ws = wb.active
        ws.title = sheet_name
        for idx, h in enumerate(headers, start=1):
            cell = ws.cell(row=1, column=idx, value=h)
            cell.data_type = "s"
            cell.number_format = "@"
        start_row = 2

    for r_idx, row in enumerate(rows, start=start_row):
        for c_idx, raw in enumerate(row, start=1):
            v = "" if raw is None else raw
            cell = ws.cell(row=r_idx, column=c_idx)
            if isinstance(v, str):
                cell.value = v
                cell.data_type = "s"
                cell.number_format = "@"
            else:
                cell.value = v
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    payload = buf.getvalue()

    # 先在内存中回读：表头与逐格内容必须一致，字符串必须保持文本类型。
    check = load_workbook(io.BytesIO(payload), read_only=True, data_only=False)
    try:
        ws_check = check.worksheets[0]
        actual = [[normalize_cell(c.value) for c in row] for row in ws_check.iter_rows()]
        expected_rows = [headers] + [[("" if v is None else v) for v in row] for row in rows]
        width = len(headers)
        for r in actual:
            while r and r[-1] is None:
                r.pop()
        normalized_expected = []
        for r in expected_rows:
            rr = list(r)
            while rr and rr[-1] in (None, ""):
                rr.pop()
            normalized_expected.append(rr)
        normalized_actual = [[("" if v is None else v) for v in r] for r in actual]
        if normalized_actual != normalized_expected:
            raise ValueError("WORKBOOK_READBACK_MISMATCH")
        for row in ws_check.iter_rows(min_row=2):
            for cell in row:
                if isinstance(cell.value, str) and cell.data_type not in ("s", "inlineStr"):
                    raise ValueError("WORKBOOK_TEXT_TYPE_MISMATCH")
    finally:
        check.close()

    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.is_symlink():
        raise ValueError("OUTPUT_SYMLINK_FORBIDDEN")
    try:
        with out_path.open("xb") as out:
            out.write(payload)
    except FileExistsError:
        raise ValueError("FILE_EXISTS")
    return {
        "ok": True,
        "outPath": str(out_path),
        "rows": len(rows),
        "columns": headers,
        "size": len(payload),
        "sha256": hashlib.sha256(payload).hexdigest(),
    }


def main():
    try:
        mode = sys.argv[1] if len(sys.argv) > 1 else ""
        if mode == "check":
            import openpyxl  # noqa: F401

            print(json.dumps({"ok": True, "version": openpyxl.__version__}))
            return
        payload = json.loads(base64.b64decode(os.environ.get("QA_WORKBOOK_INPUT_B64", "")).decode("utf-8"))
        if mode == "read":
            result = read_book(payload["path"])
        elif mode == "write":
            result = write_book(payload)
        else:
            raise ValueError("UNKNOWN_MODE")
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:  # 统一输出可判定的错误码，避免半成品写入
        print(json.dumps({"ok": False, "code": str(exc) if len(str(exc)) < 80 else "WORKBOOK_TOOL_ERROR", "message": str(exc)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
