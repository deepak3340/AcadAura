from io import BytesIO
import math
from typing import Any, Iterable, Optional

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter


def safe_cell(val: Any) -> Any:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return val
    s = "" if val is None else str(val)
    return f"'{s}" if s[:1] in ("=", "+", "-", "@", "\t", "\r") else s


def max_line_length(text: str) -> int:
    if not text:
        return 0
    return max(len(part) for part in re_split_lines(text))


def re_split_lines(text: str) -> list[str]:
    return text.replace("\r\n", "\n").replace("\r", "\n").split("\n")


def estimate_wrapped_lines(text: str, col_width: float) -> int:
    if not text:
        return 1
    usable_width = max(4, math.floor((col_width - 2) * 0.88))
    total_lines = 0
    for para in re_split_lines(text):
        trimmed = para.strip()
        if not trimmed:
            total_lines += 1
            continue
        words = trimmed.split()
        lines_in_para = 1
        cur_len = 0
        for word in words:
            wlen = len(word)
            if wlen > usable_width:
                if cur_len > 0:
                    lines_in_para += 1
                    cur_len = 0
                chunks = math.ceil(wlen / usable_width)
                lines_in_para += chunks - 1
                cur_len = (wlen % usable_width) or usable_width
            elif cur_len == 0:
                cur_len = wlen
            elif cur_len + 1 + wlen <= usable_width:
                cur_len += 1 + wlen
            else:
                lines_in_para += 1
                cur_len = wlen
        total_lines += lines_in_para
    return max(1, total_lines)


def compute_column_widths(
    *,
    header: list[str],
    data_rows: list[list[Any]],
    preamble: list[list[Any]],
    compact_columns: Optional[Iterable[int]] = None,
) -> list[int]:
    compact_set = set(compact_columns or ())
    widths: list[int] = []
    for col_idx, col_header in enumerate(header):
        is_compact = col_idx in compact_set
        min_w = 6 if is_compact else 12
        max_w = 14 if is_compact else 48

        longest = max_line_length(str(col_header))
        for row in data_rows:
            if col_idx < len(row):
                longest = max(longest, max_line_length(str(row[col_idx] if row[col_idx] is not None else "")))
        for p_idx in range(1, len(preamble)):
            p_row = preamble[p_idx]
            if len(p_row) > 1 and col_idx < len(p_row):
                longest = max(longest, min(30, max_line_length(str(p_row[col_idx] if p_row[col_idx] is not None else ""))))

        padded = longest + 4
        widths.append(min(max_w, max(min_w, padded)))
    return widths


def normalize_table_with_pandas(
    header: list[str], data_rows: list[list[Any]]
) -> tuple[list[str], list[list[Any]]]:
    """Normalize tabular report rows using Pandas when available, preserving safe_cell values."""
    safe_headers = [safe_cell(h) for h in header]
    if not data_rows:
        return safe_headers, []

    col_count = len(header)
    padded_rows = [
        list(row[:col_count]) + [""] * max(0, col_count - len(row))
        for row in data_rows
    ]

    try:
        import pandas as pd

        df = pd.DataFrame(padded_rows, columns=list(range(col_count)))
        normalized_rows = [
            [
                "" if pd.isna(val) else safe_cell(val.item() if hasattr(val, "item") else val)
                for val in row
            ]
            for row in df.itertuples(index=False, name=None)
        ]
        return safe_headers, normalized_rows
    except ImportError:
        return safe_headers, [[safe_cell(v) for v in row] for row in padded_rows]


def build_register_workbook(
    *,
    sheet_title: str,
    preamble: list[list[Any]],
    header: list[str],
    data_rows: list[list[Any]],
    legend: list[str],
    left_align_columns: Optional[Iterable[int]] = None,
    compact_columns: Optional[Iterable[int]] = None,
) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_title[:31]

    left_set = set(left_align_columns or ())

    # 1. Preamble rows (never merged across data)
    for row in preamble:
        ws.append([safe_cell(v) for v in row])

    # 2. Normalize tabular headers & rows via Pandas before OpenPyXL layout/styling
    safe_headers, normalized_rows = normalize_table_with_pandas(header, data_rows)

    header_row_idx = len(preamble) + 1
    ws.append(safe_headers)

    # 3. Data rows (never merged)
    for r in normalized_rows:
        ws.append(r)

    # 4. Spacer + single-cell legend row so narrow day columns never clip legend text
    ws.append([])
    legend_text = "   |   ".join(str(safe_cell(item)) for item in legend if item is not None)
    legend_row_idx = ws.max_row + 1
    ws.append([legend_text] if legend_text else [])

    # 5. Automatic column widths
    col_widths = compute_column_widths(
        header=header,
        data_rows=data_rows,
        preamble=preamble,
        compact_columns=compact_columns,
    )
    for idx, width in enumerate(col_widths, start=1):
        ws.column_dimensions[get_column_letter(idx)].width = width

    thin_side = Side(style="thin", color="FFE2E8F0")
    thin_border = Border(top=thin_side, left=thin_side, bottom=thin_side, right=thin_side)

    header_side = Side(style="thin", color="FFC7D2FE")
    header_bottom = Side(style="medium", color="FF818CF8")
    header_border = Border(top=header_side, left=header_side, bottom=header_bottom, right=header_side)
    header_fill = PatternFill(fill_type="solid", start_color="FFEEF2FF", end_color="FFEEF2FF")

    # 6. Style preamble rows
    for row_num in range(1, len(preamble) + 1):
        is_title = row_num == 1
        row_values = preamble[row_num - 1]
        is_multi_cell = len(row_values) > 1
        max_lines = 1
        for col_num in range(1, len(row_values) + 1):
            cell = ws.cell(row=row_num, column=col_num)
            text = str(cell.value if cell.value is not None else "")
            if not text:
                continue
            eff_width = col_widths[col_num - 1] if (is_multi_cell and col_num - 1 < len(col_widths)) else 120
            max_lines = max(max_lines, estimate_wrapped_lines(text, eff_width))
            cell.font = (
                Font(name="Calibri", bold=True, size=13, color="FF0F172A")
                if is_title
                else Font(name="Calibri", bold=False, size=10, color="FF334155")
            )
            cell.alignment = Alignment(
                vertical="center",
                horizontal="left",
                wrap_text=is_multi_cell,
            )
        ws.row_dimensions[row_num].height = 26 if is_title else max(22, max_lines * 16 + 6)

    # 7. Style header row: fully visible, wrap_text, vertical center, dynamic height
    header_max_lines = 1
    for col_idx in range(len(header)):
        cell = ws.cell(row=header_row_idx, column=col_idx + 1)
        text = str(cell.value if cell.value is not None else "")
        w = col_widths[col_idx] if col_idx < len(col_widths) else 12
        header_max_lines = max(header_max_lines, estimate_wrapped_lines(text, w))
        cell.fill = header_fill
        cell.font = Font(name="Calibri", bold=True, size=10, color="FF1E1B4B")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = header_border
    ws.row_dimensions[header_row_idx].height = max(28, header_max_lines * 16 + 10)

    # 8. Style data rows: wrap_text, vertical center, dynamic row height, never merged
    data_start_row = header_row_idx + 1
    data_end_row = header_row_idx + len(data_rows)
    for row_num in range(data_start_row, data_end_row + 1):
        max_lines = 1
        for col_idx in range(len(header)):
            cell = ws.cell(row=row_num, column=col_idx + 1)
            text = str(cell.value if cell.value is not None else "")
            w = col_widths[col_idx] if col_idx < len(col_widths) else 12
            max_lines = max(max_lines, estimate_wrapped_lines(text, w))
            cell.font = Font(name="Calibri", size=10, color="FF0F172A")
            cell.alignment = Alignment(
                vertical="center",
                horizontal="left" if col_idx in left_set else "center",
                wrap_text=True,
            )
            cell.border = thin_border
        ws.row_dimensions[row_num].height = max(22, max_lines * 16 + 8)

    # 9. Style legend row
    if legend_text:
        legend_cell = ws.cell(row=legend_row_idx, column=1)
        legend_cell.font = Font(name="Calibri", italic=True, size=9, color="FF475569")
        legend_cell.alignment = Alignment(vertical="center", horizontal="left", wrap_text=False)
        ws.row_dimensions[legend_row_idx].height = 22

    # 10. Freeze header rows & enable AutoFilter across all data columns
    ws.freeze_panes = f"A{header_row_idx + 1}"
    if header:
        last_col_letter = get_column_letter(len(header))
        filter_end_row = max(header_row_idx, data_end_row)
        ws.auto_filter.ref = f"A{header_row_idx}:{last_col_letter}{filter_end_row}"

    # 11. Print layout: Landscape, fit all columns to 1 page width, repeat header rows
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.page_margins.left = 0.4
    ws.page_margins.right = 0.4
    ws.page_margins.top = 0.5
    ws.page_margins.bottom = 0.5
    ws.page_margins.header = 0.25
    ws.page_margins.footer = 0.25
    ws.print_title_rows = f"1:{header_row_idx}"

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
