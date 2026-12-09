import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function humanizeHeader(key) {
  return String(key)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalizeFilename(filename, extension) {
  const base = String(filename || 'export').replace(/\.(csv|pdf|xls|xlsx)$/i, '');
  return `${base}.${extension}`;
}

function formatCell(value) {
  if (value == null) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Rough content weight used to choose orientation and font size. */
function estimateContentWidth(headers, body) {
  let headerChars = 0;
  for (const h of headers) headerChars += String(h || '').length;
  let maxRowChars = headerChars;
  const sample = body.slice(0, 40);
  for (const row of sample) {
    let len = 0;
    for (const cell of row) len += String(cell ?? '').length;
    if (len > maxRowChars) maxRowChars = len;
  }
  return {
    columnCount: headers.length,
    headerChars,
    maxRowChars,
  };
}

function pickPdfLayout(headers, body) {
  const { columnCount, maxRowChars } = estimateContentWidth(headers, body);
  const wide = columnCount >= 6 || maxRowChars >= 90;
  const veryWide = columnCount >= 10 || maxRowChars >= 160;
  const orientation = wide ? 'landscape' : 'portrait';
  let fontSize = 8;
  if (veryWide) fontSize = 6.5;
  else if (columnCount >= 8 || maxRowChars >= 130) fontSize = 7;
  else if (columnCount >= 6 || maxRowChars >= 100) fontSize = 7.5;
  const marginX = orientation === 'landscape' ? 28 : 36;
  const cellPadding = fontSize <= 7 ? 3 : 4;
  return {
    orientation,
    fontSize,
    marginX,
    cellPadding,
    // Split extremely wide tables across horizontal pages instead of clipping.
    horizontalPageBreak: veryWide || columnCount >= 12,
  };
}

/** Proportional column widths from header + sample content (capped so one column cannot starve others). */
function buildColumnStyles(headers, body, availableWidth) {
  const weights = headers.map((header, index) => {
    let max = String(header || '').length;
    for (const row of body.slice(0, 60)) {
      max = Math.max(max, String(row?.[index] ?? '').length);
    }
    return Math.min(Math.max(max, 8), 42);
  });
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const styles = {};
  headers.forEach((_, index) => {
    styles[index] = {
      cellWidth: Math.max(42, (weights[index] / sum) * availableWidth),
      overflow: 'linebreak',
      minCellWidth: 36,
    };
  });
  return styles;
}

function drawReportChrome(doc, {
  title,
  subtitle,
  category,
  dateRange,
  recordCount,
  marginX,
  pageWidth,
}) {
  const generatedAt = new Date().toLocaleString();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(26, 65, 98);
  doc.text('CORVEX', marginX, 36);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(11, 30, 48);
  const titleLines = doc.splitTextToSize(String(title || 'CORVEX Export'), pageWidth - marginX * 2);
  doc.text(titleLines, marginX, 56);
  const titleExtra = (titleLines.length - 1) * 14;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(95, 115, 133);
  const meta = [
    `Generated: ${generatedAt}`,
    `Records: ${recordCount}`,
    category ? `Category: ${category}` : null,
    dateRange ? `Period: ${dateRange}` : null,
    subtitle ? String(subtitle) : null,
  ].filter(Boolean);
  const metaLines = doc.splitTextToSize(meta.join('  ·  '), pageWidth - marginX * 2);
  doc.text(metaLines, marginX, 74 + titleExtra);
  const metaExtra = (metaLines.length - 1) * 11;

  const ruleY = 82 + titleExtra + metaExtra;
  doc.setDrawColor(186, 219, 233);
  doc.setLineWidth(1);
  doc.line(marginX, ruleY, pageWidth - marginX, ruleY);

  return ruleY + 10;
}

function stampPageFooters(doc, { marginX }) {
  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(95, 115, 133);
    doc.text('CORVEX Report', marginX, pageHeight - 18);
    doc.text(
      `Page ${page} of ${pageCount}`,
      pageWidth - marginX,
      pageHeight - 18,
      { align: 'right' },
    );
  }
}

/**
 * Download rows (array of plain objects) as a professionally formatted PDF.
 * Handles multi-page tables automatically for large datasets.
 * Empty selections still produce a one-page PDF noting zero records.
 */
export function downloadPdf(rows, options = {}) {
  const {
    filename = 'export.pdf',
    title = 'CORVEX Export',
    subtitle = '',
    category = '',
    dateRange = '',
    columns = null,
    totals = [],
    allowEmpty = false,
  } = typeof options === 'string' ? { filename: options } : options;

  const list = Array.isArray(rows) ? rows : [];
  if (!list.length && !allowEmpty) return false;

  const keys = columns?.length
    ? columns.map((c) => (typeof c === 'string' ? c : c.key)).filter(Boolean)
    : list.length
      ? Object.keys(list[0])
      : ['message'];
  const headers = columns?.length
    ? columns.map((c) => (typeof c === 'string' ? humanizeHeader(c) : (c.label || humanizeHeader(c.key))))
    : keys.map(humanizeHeader);

  const body = list.length
    ? list.map((row) => keys.map((key) => formatCell(row[key])))
    : [keys.map((key, i) => (i === 0 ? 'No records found for this selection.' : ''))];

  const layout = pickPdfLayout(headers, body);
  const doc = new jsPDF({
    orientation: layout.orientation,
    unit: 'pt',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = layout.marginX;
  const availableWidth = pageWidth - marginX * 2;

  const tableStartY = drawReportChrome(doc, {
    title,
    subtitle,
    category,
    dateRange,
    recordCount: list.length,
    marginX,
    pageWidth,
  });

  const columnStyles = layout.horizontalPageBreak
    ? undefined
    : buildColumnStyles(headers, body, availableWidth);

  autoTable(doc, {
    startY: tableStartY,
    head: [headers],
    body,
    theme: 'grid',
    tableWidth: layout.horizontalPageBreak ? 'wrap' : 'auto',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    horizontalPageBreak: layout.horizontalPageBreak,
    horizontalPageBreakRepeat: layout.horizontalPageBreak ? [0] : undefined,
    horizontalPageBreakBehaviour: 'afterAllRows',
    styles: {
      font: 'helvetica',
      fontSize: layout.fontSize,
      cellPadding: layout.cellPadding,
      overflow: 'linebreak',
      cellWidth: 'wrap',
      valign: 'top',
      textColor: [11, 30, 48],
      lineColor: [186, 219, 233],
      lineWidth: 0.5,
      minCellHeight: 14,
    },
    headStyles: {
      fillColor: [218, 241, 248],
      textColor: [26, 65, 98],
      fontStyle: 'bold',
      fontSize: layout.fontSize,
      overflow: 'linebreak',
      valign: 'middle',
    },
    bodyStyles: {
      overflow: 'linebreak',
      valign: 'top',
    },
    alternateRowStyles: {
      fillColor: [245, 248, 250],
    },
    columnStyles,
    margin: {
      left: marginX,
      right: marginX,
      top: 40,
      bottom: 36,
    },
  });

  if (totals?.length) {
    let y = (doc.lastAutoTable?.finalY || tableStartY) + 18;
    const pageBottom = () => doc.internal.pageSize.getHeight() - 36;
    if (y > pageBottom() - 24) {
      doc.addPage();
      y = 48;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(26, 65, 98);
    doc.text('Totals', marginX, y);
    y += 14;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(11, 30, 48);
    for (const item of totals) {
      const lines = doc.splitTextToSize(
        `${item.label}: ${formatCell(item.value)}`,
        pageWidth - marginX * 2,
      );
      const blockHeight = lines.length * 12;
      if (y + blockHeight > pageBottom()) {
        doc.addPage();
        y = 48;
      }
      doc.text(lines, marginX, y);
      y += blockHeight + 4;
    }
  }

  stampPageFooters(doc, { marginX });
  doc.save(normalizeFilename(filename, 'pdf'));
  return true;
}

/** Compact PDF summarizing a selected chart slice (title, legend values, totals). */
export function downloadChartSummaryPdf({
  filename = 'chart-summary.pdf',
  title = 'CORVEX Chart',
  subtitle = '',
  category = '',
  dateRange = '',
  legend = [],
  summaryRows = [],
} = {}) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 36;

  const startY = drawReportChrome(doc, {
    title,
    subtitle,
    category,
    dateRange,
    recordCount: (legend || []).length + (summaryRows || []).length,
    marginX,
    pageWidth,
  });

  const legendBody = (legend || []).map((item) => [item.label, formatCell(item.value)]);
  autoTable(doc, {
    startY,
    head: [['Series / Field', 'Value']],
    body: legendBody.length ? legendBody : [['—', 'No series values']],
    theme: 'grid',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    styles: {
      fontSize: 9,
      cellPadding: 6,
      overflow: 'linebreak',
      cellWidth: 'wrap',
      valign: 'top',
      textColor: [11, 30, 48],
      lineColor: [186, 219, 233],
    },
    headStyles: { fillColor: [218, 241, 248], textColor: [26, 65, 98], fontStyle: 'bold' },
    margin: { left: marginX, right: marginX, bottom: 36 },
  });

  if (summaryRows?.length) {
    autoTable(doc, {
      startY: (doc.lastAutoTable?.finalY || startY) + 16,
      head: [['Summary', 'Value']],
      body: summaryRows.map((row) => [row.label, formatCell(row.value)]),
      theme: 'grid',
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      styles: {
        fontSize: 9,
        cellPadding: 6,
        overflow: 'linebreak',
        cellWidth: 'wrap',
        valign: 'top',
        textColor: [11, 30, 48],
        lineColor: [186, 219, 233],
      },
      headStyles: { fillColor: [206, 243, 223], textColor: [11, 30, 48], fontStyle: 'bold' },
      margin: { left: marginX, right: marginX, bottom: 36 },
    });
  }

  stampPageFooters(doc, { marginX });
  doc.save(normalizeFilename(filename, 'pdf'));
  return true;
}

/** Generic CSV from an array of plain objects (keys = headers). */
export function downloadCsv(rows, filename = 'export.csv') {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return false;
  const keys = Object.keys(list[0]);
  const escape = (value) => {
    const text = formatCell(value);
    if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  };
  const lines = [
    keys.map((k) => escape(humanizeHeader(k))).join(','),
    ...list.map((row) => keys.map((k) => escape(row[k])).join(',')),
  ];
  triggerDownload(
    new Blob([`\uFEFF${lines.join('\n')}\n`], { type: 'text/csv;charset=utf-8;' }),
    normalizeFilename(filename, 'csv')
  );
  return true;
}

/** Excel-compatible HTML table. Opens in Excel without an extra library. */
export function downloadExcel(rows, filename = 'export.xls', { meta = [] } = {}) {
  if (!rows?.length) return false;
  const keys = Object.keys(rows[0]);
  // Optional header lines above the table (title, branches, tab, date range), then a blank row.
  const lines = (meta || []).filter(Boolean);
  const metaRows = lines.length
    ? `${lines.map((line, i) => `<tr><td colspan="${keys.length}">${i === 0 ? '<b>' : ''}${escapeHtml(line)}${i === 0 ? '</b>' : ''}</td></tr>`).join('')}<tr><td colspan="${keys.length}"></td></tr>`
    : '';
  const head = `<tr>${keys.map((k) => `<th>${escapeHtml(humanizeHeader(k))}</th>`).join('')}</tr>`;
  const body = rows.map((row) => `<tr>${keys.map((k) => `<td>${escapeHtml(formatCell(row[k]))}</td>`).join('')}</tr>`).join('');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"></head><body><table>${metaRows}${head}${body}</table></body></html>`;
  triggerDownload(
    new Blob([`\uFEFF${html}`], { type: 'application/vnd.ms-excel;charset=utf-8;' }),
    normalizeFilename(filename, 'xls')
  );
  return true;
}

/**
 * Unified export helper.
 * @param {Array<object>} rows
 * @param {{ format?: 'pdf'|'excel', filename?: string, title?: string, subtitle?: string }} options
 */
export function exportRows(rows, {
  format = 'pdf',
  filename = 'export',
  title = 'CORVEX Export',
  subtitle = '',
  category = '',
  dateRange = '',
  header = false,
  columns = null,
  totals = [],
  allowEmpty = false,
} = {}) {
  if (format === 'excel') {
    // The Excel file only carries header lines when the caller asks for them (`header: true`).
    const meta = header
      ? [title, category ? `Report: ${category}` : '', dateRange ? `Period: ${dateRange}` : '', subtitle]
      : [];
    return downloadExcel(rows, filename, { meta });
  }
  return downloadPdf(rows, {
    filename,
    title,
    subtitle,
    category,
    dateRange,
    columns,
    totals,
    allowEmpty,
  });
}
