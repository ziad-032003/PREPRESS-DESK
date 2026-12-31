/**
 * PREPRESS DESK — pdf-writer.js
 * Zero-dependency offline A4 PDF 1.4 Generator.
 * Uses high-DPI offscreen HTML5 Canvas rendering wrapped inside a spec-compliant
 * PDF 1.4 binary so complex Unicode scripts (including Bangla conjuncts & vowel signs),
 * KPI cards, bar charts, wrapped tables, repeating headers, and Page X of Y footers
 * render accurately in every PDF viewer without external libraries or network calls.
 */

const A4_PORTRAIT_PT = { width: 595.28, height: 841.89 };
const A4_LANDSCAPE_PT = { width: 841.89, height: 595.28 };
const SCALE = 2; // 144 DPI crisp rendering

const textEncoder = new TextEncoder();

function base64ToBytes(b64) {
  const bin = typeof atob === 'function'
    ? atob(b64)
    : Buffer.from(b64, 'base64').toString('binary');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Pure-JS PDF 1.4 wrapper around JPEG page images (unit-testable in Node).
 * @param {Array<{ jpegBytes: Uint8Array, imgWidth: number, imgHeight: number, pageWidthPt: number, pageHeightPt: number }>} pages
 * @returns {Uint8Array}
 */
export function buildPdfFromJpegPages(pages) {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error('Cannot build PDF with zero pages.');
  }

  const chunks = [];
  let offset = 0;
  const offsets = [0]; // obj 0 unused

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushStr = (s) => pushBytes(textEncoder.encode(s));

  const startObj = (num) => {
    offsets[num] = offset;
    pushStr(`${num} 0 obj\n`);
  };
  const endObj = () => pushStr('\nendobj\n');

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const pageObjIds = [];
  let nextObjId = 3; // 1 = Catalog, 2 = Pages

  // Reserve object numbers per page: image, content, page
  const pageSpecs = pages.map((p) => {
    const imgId = nextObjId;
    const contentId = nextObjId + 1;
    const pageId = nextObjId + 2;
    nextObjId += 3;
    pageObjIds.push(pageId);
    return { ...p, imgId, contentId, pageId };
  });

  // Obj 1: Catalog
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  // Obj 2: Pages
  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`);
  endObj();

  for (const spec of pageSpecs) {
    // Image XObject
    startObj(spec.imgId);
    pushStr(`<< /Type /XObject /Subtype /Image /Width ${spec.imgWidth} /Height ${spec.imgHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${spec.jpegBytes.length} >>\nstream\n`);
    pushBytes(spec.jpegBytes);
    pushStr('\nendstream');
    endObj();

    // Page Content Stream
    const stream = `q\n${spec.pageWidthPt.toFixed(2)} 0 0 ${spec.pageHeightPt.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
    const streamBytes = textEncoder.encode(stream);
    startObj(spec.contentId);
    pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('endstream');
    endObj();

    // Page Object
    startObj(spec.pageId);
    pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${spec.pageWidthPt.toFixed(2)} ${spec.pageHeightPt.toFixed(2)}] /Resources << /XObject << /Im0 ${spec.imgId} 0 R >> >> /Contents ${spec.contentId} 0 R >>`);
    endObj();
  }

  const xrefOffset = offset;
  const totalObjs = nextObjId;
  pushStr(`xref\n0 ${totalObjs}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < totalObjs; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

const FONT_STACK = '"Segoe UI", "Nirmala UI", "Noto Sans Bengali", "Vrinda", system-ui, -apple-system, sans-serif';

function wrapText(ctx, text, maxWidth) {
  const raw = String(text ?? '');
  if (!raw) return [''];
  const paragraphs = raw.split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Break oversized single word if wider than column
        if (ctx.measureText(word).width > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width <= maxWidth) chunk += ch;
            else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Render structured report specification into multi-page A4 PDF bytes.
 *
 * docSpec:
 * - title: string
 * - subtitle?: string
 * - orientation?: 'portrait' | 'landscape'
 * - generatedAt?: string
 * - dateRange?: string
 * - filtersText?: string
 * - kpis?: Array<{ label: string, value: string, accent?: string }>
 * - sections: Array<
 *     | { type: 'text', heading: string, items: Array<{ label: string, value: string }> }
 *     | { type: 'bars', heading: string, items: Array<{ label: string, value: number, display?: string, color?: string }> }
 *     | { type: 'table', heading: string, columns: Array<{ label: string, flex?: number, align?: 'left'|'right' }>, rows: string[][] }
 *   >
 */
export async function renderReportToPdfBytes(docSpec) {
  if (typeof document === 'undefined') {
    throw new Error('Canvas PDF rendering requires a browser environment.');
  }

  const isLandscape = docSpec.orientation === 'landscape';
  const pt = isLandscape ? A4_LANDSCAPE_PT : A4_PORTRAIT_PT;
  const pageW = Math.round(pt.width);
  const pageH = Math.round(pt.height);
  const marginX = 32;
  const marginTop = 30;
  const footerReserve = 30;
  const contentW = pageW - marginX * 2;
  const maxY = pageH - footerReserve;

  const canvases = [];
  let ctx = null;
  let canvas = null;
  let y = 0;

  const startNewPage = (isFirst) => {
    canvas = document.createElement('canvas');
    canvas.width = pageW * SCALE;
    canvas.height = pageH * SCALE;
    ctx = canvas.getContext('2d');
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageW, pageH);

    if (isFirst) {
      // Formal Dark Navy Header Banner
      ctx.fillStyle = '#0f172a';
      drawRoundedRect(ctx, marginX, marginTop, contentW, 74, 8);
      ctx.fill();

      ctx.fillStyle = '#38bdf8';
      ctx.font = `700 9px ${FONT_STACK}`;
      ctx.fillText('PREPRESS DESK  ·  PRODUCTION REPORT', marginX + 16, marginTop + 20);

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 17px ${FONT_STACK}`;
      const titleLines = wrapText(ctx, docSpec.title || 'Report', contentW - 32);
      ctx.fillText(titleLines[0], marginX + 16, marginTop + 42);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = `400 8.5px ${FONT_STACK}`;
      const metaBits = [
        docSpec.dateRange ? `Range: ${docSpec.dateRange}` : '',
        docSpec.generatedAt ? `Generated: ${docSpec.generatedAt}` : ''
      ].filter(Boolean).join('   |   ');
      ctx.fillText(metaBits, marginX + 16, marginTop + 60);

      y = marginTop + 86;

      if (docSpec.filtersText) {
        ctx.fillStyle = '#f1f5f9';
        drawRoundedRect(ctx, marginX, y, contentW, 20, 4);
        ctx.fill();
        ctx.fillStyle = '#334155';
        ctx.font = `500 7.8px ${FONT_STACK}`;
        const fline = wrapText(ctx, `Filters: ${docSpec.filtersText}`, contentW - 18)[0];
        ctx.fillText(fline, marginX + 9, y + 13);
        y += 28;
      }
    } else {
      // Compact continuation header
      ctx.fillStyle = '#0f172a';
      ctx.font = `700 9px ${FONT_STACK}`;
      ctx.fillText(`PREPRESS DESK  —  ${docSpec.title || 'Report'}`, marginX, marginTop + 12);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(marginX, marginTop + 19);
      ctx.lineTo(marginX + contentW, marginTop + 19);
      ctx.stroke();
      y = marginTop + 30;
    }

    canvases.push({ canvas, ctx });
  };

  const ensureSpace = (neededHeight) => {
    if (y + neededHeight > maxY) {
      startNewPage(false);
    }
  };

  startNewPage(true);

  // KPI Grid
  if (Array.isArray(docSpec.kpis) && docSpec.kpis.length > 0) {
    const perRow = isLandscape ? Math.min(6, Math.max(3, docSpec.kpis.length)) : Math.min(4, Math.max(2, docSpec.kpis.length));
    const gap = 8;
    const cardW = (contentW - gap * (perRow - 1)) / perRow;
    const cardH = 44;

    for (let i = 0; i < docSpec.kpis.length; i += perRow) {
      ensureSpace(cardH + 10);
      const rowItems = docSpec.kpis.slice(i, i + perRow);
      rowItems.forEach((k, col) => {
        const cx = marginX + col * (cardW + gap);
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 0.8;
        drawRoundedRect(ctx, cx, y, cardW, cardH, 5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = k.accent || '#2563eb';
        ctx.fillRect(cx + 1, y, cardW - 2, 2.5);

        ctx.fillStyle = '#64748b';
        ctx.font = `600 7.2px ${FONT_STACK}`;
        ctx.fillText(wrapText(ctx, k.label, cardW - 14)[0], cx + 8, y + 16);

        ctx.fillStyle = '#0f172a';
        ctx.font = `700 13px ${FONT_STACK}`;
        ctx.fillText(wrapText(ctx, String(k.value ?? '—'), cardW - 14)[0], cx + 8, y + 34);
      });
      y += cardH + 8;
    }
    y += 6;
  }

  const drawSectionHeading = (title) => {
    ensureSpace(26);
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 10.5px ${FONT_STACK}`;
    ctx.fillText(title, marginX, y + 12);
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(marginX, y + 17);
    ctx.lineTo(marginX + 36, y + 17);
    ctx.stroke();
    y += 24;
  };

  for (const sec of docSpec.sections || []) {
    if (sec.type === 'text') {
      drawSectionHeading(sec.heading || 'Details');
      for (const item of sec.items || []) {
        ctx.font = `400 8.2px ${FONT_STACK}`;
        const labelW = 128;
        const valLines = wrapText(ctx, String(item.value ?? '—'), contentW - labelW - 14);
        const rowH = Math.max(15, valLines.length * 11 + 5);
        ensureSpace(rowH);

        ctx.fillStyle = '#475569';
        ctx.font = `600 8px ${FONT_STACK}`;
        ctx.fillText(wrapText(ctx, item.label, labelW)[0], marginX + 2, y + 10);

        ctx.fillStyle = '#0f172a';
        ctx.font = `400 8.2px ${FONT_STACK}`;
        valLines.forEach((ln, li) => {
          ctx.fillText(ln, marginX + labelW + 10, y + 10 + li * 11);
        });
        ctx.strokeStyle = '#f1f5f9';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.moveTo(marginX, y + rowH);
        ctx.lineTo(marginX + contentW, y + rowH);
        ctx.stroke();
        y += rowH;
      }
      y += 10;
    } else if (sec.type === 'bars') {
      const items = (sec.items || []).slice(0, 12);
      if (items.length === 0) continue;
      drawSectionHeading(sec.heading || 'Chart');
      const maxVal = Math.max(...items.map((it) => Number(it.value || 0)), 1);
      const labelW = isLandscape ? 190 : 145;
      const valW = 64;
      const barAreaW = Math.max(60, contentW - labelW - valW - 18);

      for (const it of items) {
        ensureSpace(19);
        const val = Number(it.value || 0);
        const bw = Math.max(val > 0 ? 3 : 0, (val / maxVal) * barAreaW);

        ctx.fillStyle = '#334155';
        ctx.font = `500 7.8px ${FONT_STACK}`;
        ctx.fillText(wrapText(ctx, it.label, labelW)[0], marginX, y + 10);

        ctx.fillStyle = '#e2e8f0';
        drawRoundedRect(ctx, marginX + labelW + 8, y + 3, barAreaW, 9, 3);
        ctx.fill();
        if (bw > 0) {
          ctx.fillStyle = it.color || '#2563eb';
          drawRoundedRect(ctx, marginX + labelW + 8, y + 3, bw, 9, 3);
          ctx.fill();
        }

        ctx.fillStyle = '#0f172a';
        ctx.font = `600 7.6px ${FONT_STACK}`;
        const dText = it.display !== undefined ? String(it.display) : String(val);
        ctx.fillText(dText, marginX + labelW + barAreaW + 16, y + 10);
        y += 18;
      }
      y += 10;
    } else if (sec.type === 'table') {
      const cols = sec.columns || [];
      const rows = sec.rows || [];
      if (cols.length === 0) continue;
      drawSectionHeading(sec.heading || 'Table');

      const totalFlex = cols.reduce((s, c) => s + Number(c.flex || 1), 0);
      const colWidths = cols.map((c) => (Number(c.flex || 1) / totalFlex) * contentW);
      const headerH = 22;

      const drawTableHeader = () => {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(marginX, y, contentW, headerH);
        let cx = marginX;
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 7.5px ${FONT_STACK}`;
        cols.forEach((col, ci) => {
          const txt = wrapText(ctx, col.label, colWidths[ci] - 8)[0];
          if (col.align === 'right') {
            const tw = ctx.measureText(txt).width;
            ctx.fillText(txt, cx + colWidths[ci] - tw - 5, y + 14);
          } else {
            ctx.fillText(txt, cx + 5, y + 14);
          }
          cx += colWidths[ci];
        });
        y += headerH;
      };

      if (rows.length === 0) {
        ensureSpace(24);
        ctx.fillStyle = '#64748b';
        ctx.font = `400 8px ${FONT_STACK}`;
        ctx.fillText('No matching records in this range.', marginX + 4, y + 12);
        y += 24;
        continue;
      }

      ensureSpace(headerH + 22);
      drawTableHeader();

      for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r] || [];
        ctx.font = `400 7.4px ${FONT_STACK}`;
        const cellLines = cols.map((_, ci) => wrapText(ctx, String(row[ci] ?? ''), colWidths[ci] - 9));
        const maxLines = Math.max(...cellLines.map((l) => l.length), 1);
        const rowH = Math.max(16, maxLines * 10 + 6);

        if (y + rowH > maxY) {
          startNewPage(false);
          drawTableHeader();
        }

        if (r % 2 === 1) {
          ctx.fillStyle = '#f8fafc';
          ctx.fillRect(marginX, y, contentW, rowH);
        }

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 0.5;
        ctx.strokeRect(marginX, y, contentW, rowH);

        let cx = marginX;
        ctx.fillStyle = '#0f172a';
        ctx.font = `400 7.4px ${FONT_STACK}`;
        cols.forEach((col, ci) => {
          const lines = cellLines[ci];
          lines.forEach((ln, li) => {
            if (col.align === 'right') {
              const tw = ctx.measureText(ln).width;
              ctx.fillText(ln, cx + colWidths[ci] - tw - 5, y + 10.5 + li * 10);
            } else {
              ctx.fillText(ln, cx + 5, y + 10.5 + li * 10);
            }
          });
          cx += colWidths[ci];
        });
        y += rowH;
      }
      y += 12;
    }
  }

  // Stamp footers & Page X of Y onto every page, then encode JPEG bytes
  const totalPages = canvases.length;
  const pageImages = [];

  for (let i = 0; i < totalPages; i += 1) {
    const { canvas: pgCanvas, ctx: pgCtx } = canvases[i];
    pgCtx.strokeStyle = '#e2e8f0';
    pgCtx.lineWidth = 0.7;
    pgCtx.beginPath();
    pgCtx.moveTo(marginX, pageH - 22);
    pgCtx.lineTo(marginX + contentW, pageH - 22);
    pgCtx.stroke();

    pgCtx.fillStyle = '#64748b';
    pgCtx.font = `400 7.2px ${FONT_STACK}`;
    pgCtx.fillText('PREPRESS DESK  ·  Offline Production Export', marginX, pageH - 11);

    const pgLabel = `Page ${i + 1} of ${totalPages}`;
    const tw = pgCtx.measureText(pgLabel).width;
    pgCtx.fillText(pgLabel, marginX + contentW - tw, pageH - 11);

    const dataUrl = pgCanvas.toDataURL('image/jpeg', 0.90);
    const b64 = dataUrl.split(',')[1];
    pageImages.push({
      jpegBytes: base64ToBytes(b64),
      imgWidth: pgCanvas.width,
      imgHeight: pgCanvas.height,
      pageWidthPt: pt.width,
      pageHeightPt: pt.height
    });
    // Free canvas backing store immediately
    pgCanvas.width = 0;
    pgCanvas.height = 0;
  }

  return buildPdfFromJpegPages(pageImages);
}

export async function downloadPdfReport(filename, docSpec) {
  const bytes = await renderReportToPdfBytes(docSpec);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { byteLength: bytes.byteLength };
}
