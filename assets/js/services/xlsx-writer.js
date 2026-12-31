/**
 * PREPRESS DESK — xlsx-writer.js
 * Zero-dependency offline OOXML (.xlsx) multi-sheet workbook generator.
 * Produces real .xlsx ZIP archives compatible with Microsoft Excel, LibreOffice Calc,
 * Google Sheets, Apple Numbers, and openpyxl — with:
 * - Full UTF-8 / Bangla / Unicode support via XML inlineStr
 * - Styled navy headers, subtle zebra rows, thin borders & wrapped text
 * - Frozen header rows & auto-filters
 * - Auto-sized column widths
 * - Genuine numeric cells (never stringified numbers)
 * - Formula-injection protection for untrusted text starting with =, +, -, @, \t, \r
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const textEncoder = new TextEncoder();

function encodeUtf8(str) {
  return textEncoder.encode(str);
}

/**
 * Remove XML 1.0 illegal control characters and escape XML entities.
 */
function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Detect potentially dangerous spreadsheet formula prefixes.
 */
export function isFormulaLikeText(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const first = value[0];
  return first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r';
}

/**
 * Neutralize formula injection in text cells while leaving legitimate numeric values untouched.
 */
export function sanitizeFormulaText(value) {
  const s = String(value ?? '');
  return isFormulaLikeText(s) ? `'${s}` : s;
}

/**
 * Convert 0-based column index to Excel column letters (0 -> A, 25 -> Z, 26 -> AA).
 */
export function colIndexToLetter(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Sanitize and deduplicate Excel worksheet names (max 31 chars, forbids : \ / ? * [ ]).
 */
export function sanitizeSheetName(rawName, usedNames = new Set()) {
  let base = String(rawName || 'Sheet')
    .replace(/[:\\/?*[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Sheet';
  if (base.length > 31) base = base.slice(0, 31).trim();

  let name = base;
  let n = 2;
  while (usedNames.has(name.toLowerCase())) {
    const suffix = ` ${n}`;
    name = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    n += 1;
  }
  usedNames.add(name.toLowerCase());
  return name;
}

/**
 * Build minimal valid xl/styles.xml with:
 * 0 = normal text, 1 = navy header, 2 = zebra text, 3 = title row,
 * 4 = integer num, 5 = decimal num, 6 = zebra int, 7 = zebra decimal,
 * 8 = formula-safe quoted text, 9 = zebra formula-safe quoted text
 */
function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="10">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="164" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="165" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1" quotePrefix="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1" quotePrefix="1"><alignment vertical="top" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

/**
 * Build one worksheet XML string.
 * Sheet spec: { name, headers, rows, colWidths?, title?, subtitle?, autoFilter?, freezeHeader? }
 */
function buildWorksheetXml(sheet) {
  const headers = Array.isArray(sheet.headers) ? sheet.headers : [];
  const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
  const colCount = Math.max(
    headers.length,
    rows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0),
    1
  );

  // Auto-calculate readable column widths clamped to [11, 52]
  const widths = new Array(colCount).fill(12);
  for (let c = 0; c < headers.length; c += 1) {
    widths[c] = Math.max(widths[c], String(headers[c] ?? '').length + 4);
  }
  const sampleLimit = Math.min(rows.length, 300);
  for (let r = 0; r < sampleLimit; r += 1) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    for (let c = 0; c < row.length; c += 1) {
      const len = String(row[c] ?? '').split('\n')[0].length;
      widths[c] = Math.max(widths[c], Math.min(52, len + 3));
    }
  }
  if (Array.isArray(sheet.colWidths)) {
    for (let c = 0; c < sheet.colWidths.length && c < colCount; c += 1) {
      if (Number.isFinite(sheet.colWidths[c]) && sheet.colWidths[c] > 0) {
        widths[c] = sheet.colWidths[c];
      }
    }
  }

  const colsXml = `<cols>${widths.map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${Math.min(60, Math.max(10, Math.round(w)))}" customWidth="1"/>`).join('')}</cols>`;

  const rowXmlParts = [];
  let rowNum = 0;
  let headerRowNum = 1;
  const merges = [];

  if (sheet.title) {
    rowNum += 1;
    rowXmlParts.push(`<row r="${rowNum}" ht="24" customHeight="1"><c r="A${rowNum}" t="inlineStr" s="3"><is><t xml:space="preserve">${escapeXml(sanitizeFormulaText(sheet.title))}</t></is></c></row>`);
    if (colCount > 1) merges.push(`<mergeCell ref="A${rowNum}:${colIndexToLetter(colCount - 1)}${rowNum}"/>`);
  }
  if (sheet.subtitle) {
    rowNum += 1;
    rowXmlParts.push(`<row r="${rowNum}" ht="18" customHeight="1"><c r="A${rowNum}" t="inlineStr" s="0"><is><t xml:space="preserve">${escapeXml(sanitizeFormulaText(sheet.subtitle))}</t></is></c></row>`);
    if (colCount > 1) merges.push(`<mergeCell ref="A${rowNum}:${colIndexToLetter(colCount - 1)}${rowNum}"/>`);
  }
  if (sheet.title || sheet.subtitle) {
    rowNum += 1;
    rowXmlParts.push(`<row r="${rowNum}" ht="8" customHeight="1"/>`);
  }

  if (headers.length > 0) {
    rowNum += 1;
    headerRowNum = rowNum;
    const hCells = headers.map((h, c) => (
      `<c r="${colIndexToLetter(c)}${rowNum}" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXml(sanitizeFormulaText(h))}</t></is></c>`
    )).join('');
    rowXmlParts.push(`<row r="${rowNum}" ht="22" customHeight="1">${hCells}</row>`);
  }

  for (let r = 0; r < rows.length; r += 1) {
    rowNum += 1;
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const isZebra = r % 2 === 1;
    const cells = [];
    for (let c = 0; c < row.length; c += 1) {
      const val = row[c];
      const ref = `${colIndexToLetter(c)}${rowNum}`;
      if (val === null || val === undefined || val === '') {
        cells.push(`<c r="${ref}" s="${isZebra ? 2 : 0}"/>`);
        continue;
      }
      if (typeof val === 'number' && Number.isFinite(val)) {
        const isInt = Number.isInteger(val);
        const styleIdx = isZebra ? (isInt ? 6 : 7) : (isInt ? 4 : 5);
        cells.push(`<c r="${ref}" t="n" s="${styleIdx}"><v>${val}</v></c>`);
        continue;
      }
      if (typeof val === 'boolean') {
        cells.push(`<c r="${ref}" t="inlineStr" s="${isZebra ? 2 : 0}"><is><t>${val ? 'Yes' : 'No'}</t></is></c>`);
        continue;
      }
      const str = String(val);
      const isDanger = isFormulaLikeText(str);
      const safeText = isDanger ? `'${str}` : str;
      const styleIdx = isDanger ? (isZebra ? 9 : 8) : (isZebra ? 2 : 0);
      cells.push(`<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${escapeXml(safeText)}</t></is></c>`);
    }
    rowXmlParts.push(`<row r="${rowNum}">${cells.join('')}</row>`);
  }

  const freezeHeader = sheet.freezeHeader !== false && headers.length > 0;
  const sheetViewsXml = freezeHeader
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRowNum}" topLeftCell="A${headerRowNum + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';

  const lastCol = colIndexToLetter(colCount - 1);
  const autoFilterXml = (sheet.autoFilter !== false && !sheet.tableName && headers.length > 0 && rows.length > 0)
    ? `<autoFilter ref="A${headerRowNum}:${lastCol}${rowNum}"/>`
    : '';
  const mergeXml = merges.length > 0 ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : '';
  const tableRelXml = sheet._tableRelId
    ? `<tableParts count="1"><tablePart r:id="${sheet._tableRelId}"/></tableParts>`
    : '';

  return {
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <dimension ref="A1:${lastCol}${Math.max(rowNum, 1)}"/>
  ${sheetViewsXml}
  <sheetFormatPr defaultRowHeight="16"/>
  ${colsXml}
  <sheetData>${rowXmlParts.join('')}</sheetData>
  ${autoFilterXml}
  ${mergeXml}
  ${tableRelXml}
</worksheet>`,
    headerRowNum,
    lastRowNum: Math.max(headerRowNum + 1, rowNum),
    lastCol
  };
}

function sanitizeTableName(name, tableId) {
  const clean = String(name || `Table${tableId}`).replace(/[^A-Za-z0-9_]/g, '');
  if (!clean) return `Table${tableId}`;
  return /^[0-9]/.test(clean) ? `tbl_${clean}` : clean;
}

function buildTableXml(tableId, tableName, headers, refRange) {
  const safeCols = headers.map((h, i) => {
    const colLabel = String(h || `Column ${i + 1}`);
    return `<tableColumn id="${i + 1}" name="${escapeXml(colLabel)}"/>`;
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${tableId}" name="${escapeXml(tableName)}" displayName="${escapeXml(tableName)}" ref="${refRange}" totalsRowShown="0">
  <autoFilter ref="${refRange}"/>
  <tableColumns count="${headers.length}">${safeCols.join('')}</tableColumns>
  <tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>
</table>`;
}

/**
 * Pack an array of { name: string, data: Uint8Array } into an uncompressed ZIP archive (STORE).
 */
function buildZipBytes(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((Math.floor(now.getSeconds() / 2)) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBytes = encodeUtf8(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true); // signature
    ldv.setUint16(4, 20, true); // version needed
    ldv.setUint16(6, 0x0800, true); // UTF-8 flag
    ldv.setUint16(8, 0, true); // compression: STORE
    ldv.setUint16(10, dosTime, true);
    ldv.setUint16(12, dosDate, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, data.length, true); // compressed size
    ldv.setUint32(22, data.length, true); // uncompressed size
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true); // extra length
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true); // version made by
    cdv.setUint16(6, 20, true); // version needed
    cdv.setUint16(8, 0x0800, true); // UTF-8 flag
    cdv.setUint16(10, 0, true); // STORE
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true); // extra length
    cdv.setUint16(32, 0, true); // comment length
    cdv.setUint16(34, 0, true); // disk number start
    cdv.setUint16(36, 0, true); // internal attrs
    cdv.setUint32(38, 0, true); // external attrs
    cdv.setUint32(42, offset, true); // relative offset
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) { out.set(part, pos); pos += part.length; }
  for (const part of centralParts) { out.set(part, pos); pos += part.length; }
  out.set(eocd, pos);
  return out;
}

/**
 * Build a complete .xlsx binary (Uint8Array) from an array of sheet specs.
 * @param {Array<{ name: string, headers: string[], rows: any[][], title?: string, subtitle?: string, colWidths?: number[], autoFilter?: boolean, freezeHeader?: boolean }>} rawSheets
 * @param {{ title?: string }} [options]
 * @returns {Uint8Array}
 */
export function buildXlsxBytes(rawSheets, options = {}) {
  const sheets = (rawSheets || []).filter(Boolean);
  if (sheets.length === 0) {
    throw new Error('No worksheets provided for Excel export.');
  }

  const usedNames = new Set();
  const normalizedSheets = sheets.map((s) => ({
    ...s,
    name: sanitizeSheetName(s.name, usedNames)
  }));

  const tableEntries = [];
  const sheetParts = [];
  const sheetRelsEntries = [];
  let nextTableId = 1;

  for (let i = 0; i < normalizedSheets.length; i += 1) {
    const s = normalizedSheets[i];
    const hasTable = Boolean(s.tableName && Array.isArray(s.headers) && s.headers.length > 0);
    const tblId = hasTable ? nextTableId++ : null;
    if (hasTable) s._tableRelId = 'rId1';

    const built = buildWorksheetXml(s);
    sheetParts.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: encodeUtf8(built.xml) });

    if (hasTable) {
      const safeTblName = sanitizeTableName(s.tableName, tblId);
      const refRange = `A${built.headerRowNum}:${built.lastCol}${built.lastRowNum}`;
      tableEntries.push({
        id: tblId,
        name: `xl/tables/table${tblId}.xml`,
        data: encodeUtf8(buildTableXml(tblId, safeTblName, s.headers, refRange))
      });
      sheetRelsEntries.push({
        name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`,
        data: encodeUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${tblId}.xml"/>
</Relationships>`)
      });
    }
  }

  const createdIso = new Date().toISOString();
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${normalizedSheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
  ${tableEntries.map((t) => `<Override PartName="/${t.name}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`).join('')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(options.title || 'PREPRESS DESK Export')}</dc:title>
  <dc:creator>PREPRESS DESK</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${createdIso}</dcterms:created>
</cp:coreProperties>`;

  const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>PREPRESS DESK</Application>
</Properties>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${normalizedSheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}
  </sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${normalizedSheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}
  <Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const entries = [
    { name: '[Content_Types].xml', data: encodeUtf8(contentTypes) },
    { name: '_rels/.rels', data: encodeUtf8(rootRels) },
    { name: 'docProps/core.xml', data: encodeUtf8(coreXml) },
    { name: 'docProps/app.xml', data: encodeUtf8(appXml) },
    { name: 'xl/workbook.xml', data: encodeUtf8(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encodeUtf8(wbRelsXml) },
    { name: 'xl/styles.xml', data: encodeUtf8(buildStylesXml()) },
    ...sheetParts,
    ...sheetRelsEntries,
    ...tableEntries.map((t) => ({ name: t.name, data: t.data }))
  ];

  return buildZipBytes(entries);
}

/**
 * Trigger browser download of a generated .xlsx workbook and revoke object URL cleanly.
 */
export function downloadXlsx(filename, sheets, options = {}) {
  const bytes = buildXlsxBytes(sheets, options);
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { byteLength: bytes.byteLength, sheetCount: sheets.length };
}
