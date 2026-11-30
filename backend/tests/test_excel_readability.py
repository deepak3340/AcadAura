import importlib
import importlib.util
from io import BytesIO
import sys
import types
import unittest

HAS_REAL_OPENPYXL = importlib.util.find_spec("openpyxl") is not None


def _import_excel_service():
    """Import backend.excel_service cleanly; install lightweight stub only if openpyxl is missing for pure math tests."""
    if HAS_REAL_OPENPYXL:
        return importlib.import_module("backend.excel_service")

    class _Dummy:
        def __init__(self, *args, **kwargs) -> None:
            pass

    openpyxl_mod = types.ModuleType("openpyxl")
    openpyxl_mod.Workbook = _Dummy  # type: ignore[attr-defined]
    styles_mod = types.ModuleType("openpyxl.styles")
    for name in ("Alignment", "Border", "Font", "PatternFill", "Side"):
        setattr(styles_mod, name, _Dummy)
    utils_mod = types.ModuleType("openpyxl.utils")
    utils_mod.get_column_letter = lambda idx: f"C{idx}"  # type: ignore[attr-defined]

    sys.modules.setdefault("openpyxl", openpyxl_mod)
    sys.modules.setdefault("openpyxl.styles", styles_mod)
    sys.modules.setdefault("openpyxl.utils", utils_mod)
    return importlib.import_module("backend.excel_service")


excel_service = _import_excel_service()


class ExcelAutoFitMathTests(unittest.TestCase):
    def test_formula_injection_defense_preserves_numbers(self) -> None:
        self.assertEqual(excel_service.safe_cell("=SUM(A1:A5)"), "'=SUM(A1:A5)")
        self.assertEqual(excel_service.safe_cell("+HYPERLINK(\"x\")"), "'+HYPERLINK(\"x\")")
        self.assertEqual(excel_service.safe_cell("-2+3"), "'-2+3")
        self.assertEqual(excel_service.safe_cell("@SUM(1,2)"), "'@SUM(1,2)")
        self.assertEqual(excel_service.safe_cell("\t=1+1"), "'\t=1+1")
        self.assertEqual(excel_service.safe_cell(42), 42)
        self.assertEqual(excel_service.safe_cell(19.5), 19.5)
        self.assertEqual(excel_service.safe_cell(None), "")

    def test_estimate_wrapped_lines_for_long_names_and_remarks(self) -> None:
        long_name = "Thiruvananthapuram Venkatachalam Narayanaswamy Subramanian"
        lines_wide = excel_service.estimate_wrapped_lines(long_name, 48)
        lines_narrow = excel_service.estimate_wrapped_lines(long_name, 16)
        self.assertGreaterEqual(lines_narrow, 3)
        self.assertLess(lines_wide, lines_narrow)

        multiline_remark = "Medical Leave submitted.\nParent called office.\nApproved by Principal."
        self.assertGreaterEqual(excel_service.estimate_wrapped_lines(multiline_remark, 30), 3)

        unbreakable_token = "A" * 60
        self.assertGreaterEqual(excel_service.estimate_wrapped_lines(unbreakable_token, 20), 4)

    def test_compute_column_widths_respects_min_max_and_compact_bounds(self) -> None:
        header = ["Roll No", "Student Name", "01", "Present", "Remarks / Note"]
        long_student = "Aarav Chandrasekhar Subramanian Venkatesh Patel"
        long_remark = "Attended morning assembly, left early with guardian gate pass due to fever."
        rows = [["1", long_student, "P", 22, long_remark]]
        widths = excel_service.compute_column_widths(
            header=header,
            data_rows=rows,
            preamble=[["School Title"]],
            compact_columns={2, 3},
        )
        # Non-compact minimum >= 12, maximum <= 48
        self.assertGreaterEqual(widths[0], 12)
        self.assertEqual(widths[1], 48)
        self.assertEqual(widths[4], 48)
        # Compact daily/metric columns stay bounded within 6..14
        self.assertGreaterEqual(widths[2], 6)
        self.assertLessEqual(widths[2], 14)
        self.assertGreaterEqual(widths[3], 6)
        self.assertLessEqual(widths[3], 14)


@unittest.skipUnless(HAS_REAL_OPENPYXL, "openpyxl package is not installed in this environment")
class OpenPyXLWorkbookGenerationTests(unittest.TestCase):
    def test_workbook_readability_autofit_freeze_filter_and_print_layout(self) -> None:
        from openpyxl import load_workbook

        long_name = "Priyadarshini Venkatasubramanian Chakravarthy-Deshmukh"
        long_remark = (
            "Approved half-day medical absence after parent telephonic confirmation "
            "and guardian gate-pass entry #4821."
        )
        header = ["Roll No", "Student Name", "01", "Status", "Remarks / Note"]
        data_rows = [
            ["101", long_name, "P", "P", long_remark],
            ["102", "Short Name", "A", "A", "=cmd|' /C calc'!A0"],
        ]
        raw = excel_service.build_register_workbook(
            sheet_title="Student Attendance",
            preamble=[
                ["AcadAura Demo Academy (ACADAURA) — Student Attendance Register"],
                ["Academic Year: 2026-27 | Period: April 2026"],
            ],
            header=header,
            data_rows=data_rows,
            legend=["P = Present", "A = Absent"],
            left_align_columns={1, 4},
            compact_columns={2},
        )
        wb = load_workbook(BytesIO(raw))
        ws = wb.active
        self.assertEqual(len(ws.merged_cells.ranges), 0)
        self.assertEqual(ws.freeze_panes, "A4")
        self.assertEqual(ws.auto_filter.ref, "A3:E5")
        self.assertEqual(ws.page_setup.orientation, ws.ORIENTATION_LANDSCAPE)
        self.assertTrue(ws.sheet_properties.pageSetUpPr.fitToPage)
        self.assertEqual(ws.page_setup.fitToWidth, 1)
        self.assertEqual(ws.page_setup.fitToHeight, 0)
        self.assertGreaterEqual(ws.row_dimensions[3].height, 28)
        self.assertGreater(ws.row_dimensions[4].height, 22)
        self.assertTrue(ws.cell(row=4, column=2).alignment.wrap_text)
        self.assertEqual(ws.cell(row=4, column=2).alignment.vertical, "center")
        self.assertEqual(ws.cell(row=4, column=2).alignment.horizontal, "left")
        self.assertEqual(ws.cell(row=4, column=3).alignment.horizontal, "center")
        self.assertEqual(ws.cell(row=5, column=5).value, "'=cmd|' /C calc'!A0")


if __name__ == "__main__":
    unittest.main()
