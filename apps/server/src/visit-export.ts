import type { ProjectVisit } from "@omnicore/core";

/**
 * Visit-report exports with no new dependency:
 * - .xlsx: a real Office Open XML workbook (stored-entry ZIP + sheet XML,
 *   inline strings, frozen header, filters, column widths, wrapped comments).
 * - .pdf: a minimal multi-page text PDF (Helvetica, escaped strings).
 * Audience "boss" = clean report; "internal" adds follow-up status,
 * attachment paths and visit ids.
 */
export type VisitAudience = "boss" | "internal";
export type VisitRow = ProjectVisit & { followUpOpen?: boolean | null };

const escXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function visitTable(projectTitle: string, visits: VisitRow[], audience: VisitAudience): { headers: string[]; rows: string[][] } {
  const headers = ["Date", "Site", "Visited by", "Purpose", "Comments", "Follow-up", "Follow-up due"];
  if (audience === "internal") headers.push("Follow-up status", "Attachments", "Visit ID");
  const rows = visits.map((v) => {
    const base = [v.date, v.site, v.who ?? "", v.purpose ?? "", v.comments ?? "", v.followUp ?? "", v.followUpDue ?? ""];
    if (audience === "internal") {
      base.push(
        v.followUp ? (v.followUpOpen ? "Open" : "Done") : "",
        v.attachments.join("\n"),
        v.id,
      );
    }
    return base;
  });
  void projectTitle;
  return { headers, rows };
}

// --- minimal ZIP (stored entries) -------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStored(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, f.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(f.data.length, 20); central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + f.data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

export function visitsXlsx(projectTitle: string, visits: VisitRow[], audience: VisitAudience): Buffer {
  const { headers, rows } = visitTable(projectTitle, visits, audience);
  const widths = [12, 24, 16, 28, 52, 32, 14, 16, 36, 18];
  const cell = (r: number, c: number, value: string, style: number) =>
    `<c r="${colName(c)}${r}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
  const sheetRows = [
    `<row r="1" ht="30" customHeight="1">${headers.map((h, c) => cell(1, c, h, 1)).join("")}</row>`,
    ...rows.map((row, i) => `<row r="${i + 2}">${row.map((v, c) => cell(i + 2, c, v, 2)).join("")}</row>`),
  ].join("");
  const last = `${colName(headers.length - 1)}${rows.length + 1}`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${headers.map((_, c) => `<col min="${c + 1}" max="${c + 1}" width="${widths[c] ?? 18}" customWidth="1"/>`).join("")}</cols>
<sheetData>${sheetRows}</sheetData>
<autoFilter ref="A1:${last}"/>
</worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF16233F"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs></styleSheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Visit reports" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>${escXml(projectTitle)} — visit reports (${audience})</dc:title><dc:creator>OmniCore</dc:creator></cp:coreProperties>`;
  return zipStored([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes) },
    { name: "_rels/.rels", data: Buffer.from(rels) },
    { name: "docProps/core.xml", data: Buffer.from(core) },
    { name: "xl/workbook.xml", data: Buffer.from(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(wbRels) },
    { name: "xl/styles.xml", data: Buffer.from(styles) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheet) },
  ]);
}

// --- minimal PDF --------------------------------------------------------------
const pdfText = (s: string) =>
  s.replace(/[^\x20-\x7E]/g, "?").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > width) { if (line) out.push(line); line = word; }
      else line = (line + " " + word).trim();
    }
    out.push(line);
  }
  return out;
}

export function visitsPdf(projectTitle: string, visits: VisitRow[], audience: VisitAudience): Buffer {
  const open = visits.filter((v) => v.followUpOpen).length;
  const lines: { text: string; size: number; bold?: boolean }[] = [
    { text: `${projectTitle} - Visit reports`, size: 18, bold: true },
    { text: `${audience === "boss" ? "Report" : "Internal report"} - ${visits.length} visit(s), ${open} open follow-up(s)`, size: 11 },
    { text: "", size: 11 },
  ];
  for (const v of visits) {
    lines.push({ text: `${v.date} - ${v.site}`, size: 13, bold: true });
    const add = (label: string, value: string | null) => {
      if (value) for (const l of wrap(`${label}: ${value}`, 92)) lines.push({ text: l, size: 11 });
    };
    add("Visited by", v.who);
    add("Purpose", v.purpose);
    add("Comments", v.comments);
    add("Follow-up", v.followUp ? `${v.followUp}${v.followUpDue ? ` (due ${v.followUpDue})` : ""}${audience === "internal" ? ` [${v.followUpOpen ? "Open" : "Done"}]` : ""}` : null);
    if (audience === "internal" && v.attachments.length) add("Attachments", v.attachments.join(", "));
    lines.push({ text: "", size: 11 });
  }
  if (!visits.length) lines.push({ text: "No visits recorded yet.", size: 11 });

  // Paginate: ~44 lines per A4 page.
  const pages: (typeof lines)[] = [];
  for (let i = 0; i < lines.length; i += 44) pages.push(lines.slice(i, i + 44));

  const objects: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 font regular, 4 font bold; pages from 5.
  pages.forEach((page, i) => {
    const contentId = 5 + i * 2;
    const pageId = contentId + 1;
    pageIds.push(pageId);
    let y = 800;
    const ops = page.map((l) => {
      const op = `BT /${l.bold ? "F2" : "F1"} ${l.size} Tf 48 ${y} Td (${pdfText(l.text)}) Tj ET`;
      y -= l.size + 7;
      return op;
    }).join("\n");
    objects[contentId] = `<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`;
  });
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  const max = Math.max(...Object.keys(objects).map(Number));
  for (let id = 1; id <= max; id++) {
    offsets[id] = Buffer.byteLength(pdf);
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= max; id++) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${max + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
