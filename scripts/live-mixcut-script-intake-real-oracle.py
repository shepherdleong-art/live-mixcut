"""Independent read-only oracle for the ticket 07 XLSX acceptance sample.

Reads only the named script sheet, B2:C41, with openpyxl. Line endings are
normalized to LF; all other characters, whitespace, punctuation and paragraphs
are preserved. The workbook and its text are never written into the repository.
"""

import argparse
import json
import sys

import openpyxl


def normalize_newlines(value):
    if isinstance(value, str):
        return value.replace("\r\n", "\n").replace("\r", "\n")
    return value


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("workbook", help="read-only source XLSX path")
    parser.add_argument("--sheet", default="40条抖音脚本")
    parser.add_argument("--first-row", type=int, default=2)
    parser.add_argument("--last-row", type=int, default=41)
    args = parser.parse_args()

    workbook = openpyxl.load_workbook(args.workbook, read_only=True, data_only=False)
    try:
        if args.sheet not in workbook.sheetnames:
            raise RuntimeError("script sheet not found: " + args.sheet)
        sheet = workbook[args.sheet]
        rows = []
        for row_number in range(args.first_row, args.last_row + 1):
            title = normalize_newlines(sheet.cell(row=row_number, column=2).value)
            body = normalize_newlines(sheet.cell(row=row_number, column=3).value)
            if not isinstance(title, str) or not title.strip():
                raise RuntimeError("missing title at row " + str(row_number))
            if not isinstance(body, str) or not body.strip():
                raise RuntimeError("missing body at row " + str(row_number))
            rows.append({"row": row_number, "title": title, "bodyText": body})
        result = {
            "sheet": args.sheet,
            "rowCount": len(rows),
            "rows": rows,
            "titlePrefixCount": sum(
                item["bodyText"].startswith(item["title"]) for item in rows
            ),
            "row2": {
                "hasTitlePrefix": rows[0]["bodyText"].startswith(rows[0]["title"])
            },
            "row18": {
                "hasTitlePrefix": rows[16]["bodyText"].startswith(rows[16]["title"])
            },
            "sourceSheets": list(workbook.sheetnames),
        }
        json.dump(result, sys.stdout, ensure_ascii=False)
    finally:
        workbook.close()


if __name__ == "__main__":
    main()
