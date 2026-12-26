from __future__ import annotations

import json
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from openpyxl import load_workbook
from openpyxl.utils.cell import range_boundaries


DEFAULT_WORKBOOK = Path("vger-workbook.xlsx")
DEFAULT_OUTPUT = Path("game-knowledge/vger-excelsior-m86-m87.json")


def clean(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        value = re.sub(r"\s+", " ", value.replace("\n", " ")).strip()
        if not value or value in {"#DIV/0!", "#N/A", "#VALUE!", "#REF!"}:
            return None
        return value
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return value


def key(value: Any) -> str:
    text = str(clean(value) or "").lower()
    text = text.replace("+", "plus").replace("%", "pct").replace("/", " ")
    text = re.sub(r"[^a-z0-9]+", "_", text).strip("_")
    return text or "value"


def uniquify(headers: list[str]) -> list[str]:
    seen: dict[str, int] = {}
    result: list[str] = []
    for header in headers:
        count = seen.get(header, 0)
        seen[header] = count + 1
        result.append(header if count == 0 else f"{header}_{count + 1}")
    return result


def rows_from_range(ws, ref: str, header_row: int = 1) -> list[dict[str, Any]]:
    min_col, min_row, max_col, max_row = range_boundaries(ref)
    headers = []
    for col in range(min_col, max_col + 1):
        headers.append(key(ws.cell(min_row + header_row - 1, col).value or f"column_{col}"))
    headers = uniquify(headers)
    rows: list[dict[str, Any]] = []
    for row in range(min_row + header_row, max_row + 1):
        item: dict[str, Any] = {}
        any_value = False
        for offset, col in enumerate(range(min_col, max_col + 1)):
            value = clean(ws.cell(row, col).value)
            item[headers[offset]] = value
            any_value = any_value or value is not None
        if any_value:
            rows.append(item)
    return rows


def sheet_cells(ws, max_rows: int | None = None) -> list[dict[str, Any]]:
    cells: list[dict[str, Any]] = []
    row_limit = min(ws.max_row, max_rows or ws.max_row)
    for row in range(1, row_limit + 1):
        for col in range(1, ws.max_column + 1):
            value = clean(ws.cell(row, col).value)
            if value is not None:
                cells.append({"address": ws.cell(row, col).coordinate, "row": row, "col": col, "value": value})
    return cells


def excel_tables(wb) -> dict[str, dict[str, Any]]:
    output: dict[str, dict[str, Any]] = {}
    for ws in wb.worksheets:
        if not ws.tables:
            continue
        output[ws.title] = {}
        for name in ws.tables.keys():
            table = ws.tables[name]
            output[ws.title][name] = {"ref": table.ref, "rows": rows_from_range(ws, table.ref)}
    return output


def parse_vger_hostiles(wb) -> list[dict[str, Any]]:
    ws = wb["Vgers Amity"]
    headers = uniquify([key(ws.cell(9, col).value or f"column_{col}") for col in range(2, 17)])
    rows: list[dict[str, Any]] = []
    last_system = None
    for row in range(10, 56):
        values = [clean(ws.cell(row, col).value) for col in range(2, 17)]
        if not any(value is not None for value in values):
            continue
        item = dict(zip(headers, values))
        if item.get("system"):
            last_system = item["system"]
        item["system_inherited"] = item.get("system") or last_system
        rows.append(item)
    return rows


def parse_challenge_track(wb) -> list[dict[str, Any]]:
    ws = wb["Challenge Track"]
    milestones = [clean(ws.cell(3, col).value) for col in range(5, 55)]
    rows: list[dict[str, Any]] = []
    for row in range(4, 47):
        ops = clean(ws.cell(row, 2).value)
        reward_type = clean(ws.cell(row, 4).value)
        if not ops and not reward_type:
            continue
        item: dict[str, Any] = {"ops": ops, "reward_type": reward_type, "milestones": []}
        for idx, milestone in enumerate(milestones, start=5):
            value = clean(ws.cell(row, idx).value)
            if milestone and value is not None:
                item["milestones"].append({"milestone": milestone, "value": value})
        rows.append(item)
    return rows


def parse_challenge_refinery(wb) -> list[dict[str, Any]]:
    ws = wb["Challenge Refinery"]
    rows: list[dict[str, Any]] = []
    for row in range(6, 65):
        values = [clean(ws.cell(row, col).value) for col in range(3, 44)]
        if any(value is not None for value in values):
            rows.append({"row": row, "values": values})
    return rows


def parse_no_npc_missions(wb) -> list[dict[str, Any]]:
    ws = wb["No NPC 71+ Missions"]
    mission_names = [clean(ws.cell(1, col).value) for col in range(2, ws.max_column + 1)]
    labels = [clean(ws.cell(row, 1).value) for row in range(2, 9)]
    missions: list[dict[str, Any]] = []
    for idx, name in enumerate(mission_names, start=2):
        if not name:
            continue
        item: dict[str, Any] = {"mission": name}
        for row_offset, label in enumerate(labels, start=2):
            if label:
                item[key(label)] = clean(ws.cell(row_offset, idx).value)
        missions.append(item)
    return missions


def parse_sheet_notes(wb, sheet_name: str) -> list[str]:
    ws = wb[sheet_name]
    notes: list[str] = []
    for cell in sheet_cells(ws, max_rows=120):
        value = cell["value"]
        if isinstance(value, str) and len(value) > 18:
            notes.append(value)
    return notes


def build_payload(workbook_path: Path) -> dict[str, Any]:
    wb = load_workbook(workbook_path, data_only=True, read_only=False)
    return {
        "source": {
            "file": str(workbook_path),
            "title": "V'GER, Excelsior & Challenge Track - M86 & M87",
            "imported_at": datetime.now(timezone.utc).isoformat(),
            "sheets": [ws.title for ws in wb.worksheets],
        },
        "vger_hostiles": parse_vger_hostiles(wb),
        "challenge_track_rewards": parse_challenge_track(wb),
        "challenge_refinery_rows": parse_challenge_refinery(wb),
        "no_npc_71_plus_missions": parse_no_npc_missions(wb),
        "excel_tables": excel_tables(wb),
        "guide_notes": {
            "info": parse_sheet_notes(wb, "Info"),
            "vger_crew_tips": parse_sheet_notes(wb, "Crew-Tips-Tricks (WIP)"),
        },
        "raw_cells": {
            "Blues Crews - VGER": sheet_cells(wb["Blues Crews - VGER"], max_rows=60),
            "System Map (WIP)": sheet_cells(wb["System Map (WIP)"], max_rows=60),
        },
    }


def main() -> int:
    workbook_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_WORKBOOK
    output_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUTPUT
    if not workbook_path.exists():
        print(f"Workbook not found: {workbook_path}", file=sys.stderr)
        return 1

    payload = build_payload(workbook_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {output_path} from {workbook_path}")
    print(
        f"Rows: hostiles={len(payload['vger_hostiles'])}, "
        f"track={len(payload['challenge_track_rewards'])}, "
        f"missions={len(payload['no_npc_71_plus_missions'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
