import ExcelJS from 'exceljs';

export function safeCell(val: unknown): string | number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const s = val === null || val === undefined ? '' : String(val);
  if (s.length > 0 && ['=', '+', '-', '@', '\t', '\r'].includes(s[0])) {
    return `'${s}`;
  }
  return s;
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

function maxLineLength(text: string): number {
  if (!text) return 0;
  return Math.max(...splitLines(text).map((p) => p.length));
}

function estimateWrappedLines(text: string, colWidth: number): number {
  if (!text) return 1;
  const usable = Math.max(4, Math.floor((colWidth - 2) * 0.88));
  let total = 0;
  for (const para of splitLines(text)) {
    const trimmed = para.trim();
    if (!trimmed) {
      total += 1;
      continue;
    }
    const words = trimmed.split(/\s+/);
    let linesInPara = 1;
    let curLen = 0;
    for (const w of words) {
      if (w.length > usable) {
        if (curLen > 0) {
          linesInPara += 1;
          curLen = 0;
        }
        const chunks = Math.ceil(w.length / usable);
        linesInPara += chunks - 1;
        curLen = w.length % usable || usable;
      } else if (curLen === 0) {
        curLen = w.length;
      } else if (curLen + 1 + w.length <= usable) {
        curLen += 1 + w.length;
      } else {
        linesInPara += 1;
        curLen = w.length;
      }
    }
    total += linesInPara;
  }
  return Math.max(1, total);
}

function colLetter(idx1: number): string {
  let n = idx1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export async function buildRegisterWorkbook(params: {
  sheetTitle: string;
  preamble: Array<Array<string | number>>;
  header: string[];
  dataRows: Array<Array<string | number>>;
  legend: string[];
  leftAlignColumns?: Set<number>;
  compactColumns?: Set<number>;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(params.sheetTitle.slice(0, 31));
  const leftSet = params.leftAlignColumns ?? new Set<number>();
  const compactSet = params.compactColumns ?? new Set<number>();

  // 1. Preamble
  for (const row of params.preamble) {
    ws.addRow(row.map(safeCell));
  }

  // 2. Header
  const headerRowIdx = params.preamble.length + 1;
  ws.addRow(params.header.map(safeCell));

  // 3. Data rows
  for (const row of params.dataRows) {
    ws.addRow(row.map(safeCell));
  }

  // 4. Spacer + Legend
  ws.addRow([]);
  const legendText = params.legend.filter((x) => x !== null && x !== undefined).map(safeCell).join('   |   ');
  const legendRowIdx = ws.rowCount + 1;
  ws.addRow(legendText ? [legendText] : []);

  // 5. Compute column widths
  const colWidths = params.header.map((colHeader, colIdx) => {
    const isCompact = compactSet.has(colIdx);
    const minW = isCompact ? 6 : 12;
    const maxW = isCompact ? 14 : 48;
    let longest = maxLineLength(String(colHeader));
    for (const r of params.dataRows) {
      if (colIdx < r.length) {
        longest = Math.max(longest, maxLineLength(String(r[colIdx] ?? '')));
      }
    }
    for (let pIdx = 1; pIdx < params.preamble.length; pIdx++) {
      const pRow = params.preamble[pIdx];
      if (pRow.length > 1 && colIdx < pRow.length) {
        longest = Math.max(longest, Math.min(30, maxLineLength(String(pRow[colIdx] ?? ''))));
      }
    }
    return Math.min(maxW, Math.max(minW, longest + 4));
  });

  colWidths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  };
  const headerBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFC7D2FE' } },
    left: { style: 'thin', color: { argb: 'FFC7D2FE' } },
    bottom: { style: 'medium', color: { argb: 'FF818CF8' } },
    right: { style: 'thin', color: { argb: 'FFC7D2FE' } },
  };

  // 6. Style preamble
  for (let rowNum = 1; rowNum <= params.preamble.length; rowNum++) {
    const isTitle = rowNum === 1;
    const rowVals = params.preamble[rowNum - 1];
    const isMulti = rowVals.length > 1;
    let maxLines = 1;
    for (let colNum = 1; colNum <= rowVals.length; colNum++) {
      const cell = ws.getCell(rowNum, colNum);
      const text = String(cell.value ?? '');
      if (!text) continue;
      const effW = isMulti && colNum - 1 < colWidths.length ? colWidths[colNum - 1] : 120;
      maxLines = Math.max(maxLines, estimateWrappedLines(text, effW));
      cell.font = isTitle
        ? { name: 'Calibri', bold: true, size: 13, color: { argb: 'FF0F172A' } }
        : { name: 'Calibri', bold: false, size: 10, color: { argb: 'FF334155' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: isMulti };
    }
    ws.getRow(rowNum).height = isTitle ? 26 : Math.max(22, maxLines * 16 + 6);
  }

  // 7. Style header
  let headerMaxLines = 1;
  params.header.forEach((_, colIdx) => {
    const cell = ws.getCell(headerRowIdx, colIdx + 1);
    const text = String(cell.value ?? '');
    const w = colWidths[colIdx] ?? 12;
    headerMaxLines = Math.max(headerMaxLines, estimateWrappedLines(text, w));
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFEEF2FF' },
    };
    cell.font = { name: 'Calibri', bold: true, size: 10, color: { argb: 'FF1E1B4B' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = headerBorder;
  });
  ws.getRow(headerRowIdx).height = Math.max(28, headerMaxLines * 16 + 10);

  // 8. Style data rows
  const dataStartRow = headerRowIdx + 1;
  const dataEndRow = headerRowIdx + params.dataRows.length;
  for (let rowNum = dataStartRow; rowNum <= dataEndRow; rowNum++) {
    let maxLines = 1;
    for (let colIdx = 0; colIdx < params.header.length; colIdx++) {
      const cell = ws.getCell(rowNum, colIdx + 1);
      const text = String(cell.value ?? '');
      const w = colWidths[colIdx] ?? 12;
      maxLines = Math.max(maxLines, estimateWrappedLines(text, w));
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: leftSet.has(colIdx) ? 'left' : 'center',
        wrapText: true,
      };
      cell.border = thinBorder;
    }
    ws.getRow(rowNum).height = Math.max(22, maxLines * 16 + 8);
  }

  // 9. Legend row
  if (legendText) {
    const legendCell = ws.getCell(legendRowIdx, 1);
    legendCell.font = { name: 'Calibri', italic: true, size: 9, color: { argb: 'FF475569' } };
    legendCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: false };
    ws.getRow(legendRowIdx).height = 22;
  }

  // 10. Freeze & AutoFilter
  ws.views = [{ state: 'frozen', ySplit: headerRowIdx }];
  if (params.header.length > 0) {
    const lastCol = colLetter(params.header.length);
    const filterEnd = Math.max(headerRowIdx, dataEndRow);
    ws.autoFilter = `A${headerRowIdx}:${lastCol}${filterEnd}`;
  }

  // 11. Page Setup
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: `1:${headerRowIdx}`,
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.5,
      bottom: 0.5,
      header: 0.25,
      footer: 0.25,
    },
  };

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
