/* ============================================================================
 * CA POST — Bulk Import Core (universal / low-spec friendly)
 * ----------------------------------------------------------------------------
 * หลักการ:
 *  - Excel/CSV: อ่านในเครื่อง (SheetJS สำหรับ .xlsx/.xls, CSV parser ในตัว)
 *    → ถ้าหัวตารางชัด (ชื่อผู้รับ / ที่อยู่ / รหัสไปรษณีย์) map ตรง ๆ ไม่เรียก Gemini
 *    → ถ้าหัวตารางไม่ชัด ค่อยส่งข้อความตาราง (ไม่ส่งไฟล์) ให้ Gemini ช่วยจัดfield
 *  - Word .docx: ดึงข้อความ/ตารางในเครื่อง (Mammoth) → map ในเครื่องก่อน ถ้าไม่ได้ค่อยส่งข้อความให้ Gemini
 *  - รูปภาพ / PDF: ส่งเป็น inlineData ให้ Gemini อ่าน (ไม่ต้องใช้ GPU/OCR ในเครื่อง)
 *  - ตรวจรหัสไปรษณีย์กับฐาน CA_ZIPCODE_DB ในเครื่อง; ที่อยู่เต็มใช้ชั่วคราวเพื่อตรวจสอบเท่านั้น
 *    (ไม่ถูกเก็บลงแถว/บิล/เอกสาร)
 *  - ผลลัพธ์มี "ชื่อผู้รับ + รหัสไปรษณีย์" เท่านั้นตอน import เข้าตาราง
 *
 * ทำงานได้ทั้ง browser (window.CABulkImport) และ Node (module.exports) เพื่อทดสอบ
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CABulkImport = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MAX_ROWS = 1000; // Excel/CSV/ตาราง Word ในเครื่องรองรับถึง 1,000 รายการ
  var GEMINI_MAX_ROWS = 100; // โมเดล AI ให้ดึงสูงสุด 100 รายการ/ครั้ง (กันคำตอบยาวเกินขีดจำกัดโทเคน)
  var LIMITS = {
    imageBytes: 12 * 1024 * 1024,
    pdfBytes: 12 * 1024 * 1024,
    docxBytes: 15 * 1024 * 1024,
    spreadsheetBytes: 15 * 1024 * 1024,
    csvBytes: 15 * 1024 * 1024,
    textChars: 60000,
    geminiTextRows: 120,
    geminiMaxBodyBytes: 19 * 1024 * 1024,
    timeoutMs: 60000
  };
  var DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-3.6-flash", "gemini-3.8-flash"];
  var IMAGE_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" };

  /* ---------------------------------------------------------------------- *
   * Helpers
   * ---------------------------------------------------------------------- */
  function makeError(kind, message) {
    var err = new Error(message || "เกิดข้อผิดพลาด");
    err.kind = kind || "error";
    return err;
  }
  function cleanCell(v) {
    if (v == null) return "";
    return String(v).replace(/\u00a0/g, " ").replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function cleanName(v) {
    var s = cleanCell(v);
    s = s.replace(/^[-•·*]\s*/, "").trim();
    // ตัดเครื่องหมายคำพูดที่ "ครอบทั้งชื่อ" (คู่เปิด–ปิด) เท่านั้น — ไม่ตัดเครื่องหมายคำพูดที่อยู่ในชื่อ
    var qm = /^(["'“”‘’])([\s\S]*)(["'“”‘’])$/.exec(s);
    if (qm && s.length >= 2) {
      var pairs = { '"': '"', "'": "'", "“": "”", "‘": "’" };
      if (pairs[qm[1]] === qm[3]) s = qm[2].trim();
    }
    return s;
  }
  function cleanRows(rows) {
    var out = [];
    (rows || []).forEach(function (row) {
      if (!Array.isArray(row)) return;
      var r = row.map(cleanCell);
      while (r.length && r[r.length - 1] === "") r.pop();
      if (r.some(function (c) { return c !== ""; })) out.push(r);
    });
    return out;
  }
  function onlyDigits(v) { return String(v == null ? "" : v).replace(/\D+/g, ""); }

  function fileExt(name) {
    var m = /\.([a-z0-9]+)$/i.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
  }
  function detectKind(fileName, mimeType) {
    var ext = fileExt(fileName);
    var mime = String(mimeType || "").toLowerCase();
    if (ext === "doc" || mime === "application/msword") return "legacy_doc";
    if (ext === "docx" || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
    // ตรวจจากนามสกุลไฟล์ก่อน — Windows ที่ลง Excel จะรายงานไฟล์ .csv ว่าเป็น application/vnd.ms-excel
    // ถ้าเชื่อ MIME ก่อนจะเอา CSV (TIS-620) ไปเปิดด้วยตัวอ่าน Excel → ข้อความเพี้ยนจนต้องใช้ Gemini ทั้งที่อ่านเองได้
    if (ext === "csv" || mime === "text/csv" || mime === "application/csv") return "csv";
    if (ext === "xlsx" || ext === "xls" || ext === "xlsm" || mime.indexOf("spreadsheetml") !== -1 || mime === "application/vnd.ms-excel") return "excel";
    if (ext === "pdf" || mime === "application/pdf") return "pdf";
    if (IMAGE_EXT[ext] || /^image\/(jpeg|png|webp|heic|heif)$/.test(mime)) return "image";
    if (ext === "gif" || ext === "bmp" || ext === "tif" || ext === "tiff" || ext === "svg" || /^image\//.test(mime)) return "unsupported_image";
    return "unsupported";
  }
  function imageMime(fileName, mimeType) {
    var ext = fileExt(fileName);
    var mime = String(mimeType || "").toLowerCase();
    if (mime === "image/jpg") mime = "image/jpeg";
    return IMAGE_EXT[ext] || mime || "image/jpeg";
  }

  /* ---------------------------------------------------------------------- *
   * CSV parsing (RFC-style quotes, delimiter detection, UTF-8 / Windows-874)
   * ---------------------------------------------------------------------- */
  function decodeCsvBuffer(buffer) {
    var u8;
    if (typeof buffer === "string") return buffer.replace(/^\uFEFF/, "");
    if (buffer instanceof Uint8Array) u8 = buffer;
    else u8 = new Uint8Array(buffer || new ArrayBuffer(0));
    var text = "";
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(u8);
    } catch (e) {
      try { text = new TextDecoder("windows-874").decode(u8); }
      catch (e2) { text = new TextDecoder("utf-8").decode(u8); }
    }
    return text.replace(/^\uFEFF/, "");
  }
  function detectDelimiter(text) {
    var lines = String(text || "").split(/\r?\n/).filter(function (l) { return l.trim() !== ""; }).slice(0, 12);
    var best = ",", bestScore = -1;
    [["\t", "tab"], [",", "comma"], [";", "semicolon"]].forEach(function (pair) {
      var score = 0;
      lines.forEach(function (line) {
        var inQ = false, count = 0;
        for (var i = 0; i < line.length; i++) {
          var ch = line[i];
          if (ch === '"') inQ = !inQ;
          else if (!inQ && ch === pair[0]) count++;
        }
        score += count;
      });
      if (score > bestScore) { bestScore = score; best = pair[0]; }
    });
    return best;
  }
  function parseDelimited(text, delim) {
    var rows = [], row = [], cell = "", inQ = false;
    var s = String(text || "");
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (inQ) {
        if (ch === '"') {
          if (s[i + 1] === '"') { cell += '"'; i++; }
          else inQ = false;
        } else cell += ch;
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === delim) {
        row.push(cleanCell(cell)); cell = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && s[i + 1] === "\n") i++;
        row.push(cleanCell(cell)); cell = "";
        if (row.some(function (c) { return c !== ""; })) rows.push(row);
        row = [];
      } else {
        cell += ch;
      }
    }
    if (cell !== "" || row.length) {
      row.push(cleanCell(cell));
      if (row.some(function (c) { return c !== ""; })) rows.push(row);
    }
    return rows.map(function (r) { while (r.length && r[r.length - 1] === "") r.pop(); return r; }).filter(function (r) { return r.length > 0; });
  }
  function parseCsvText(text) {
    var s = String(text == null ? "" : text).replace(/^\uFEFF/, "");
    return parseDelimited(s, detectDelimiter(s));
  }

  /* ---------------------------------------------------------------------- *
   * Excel (.xlsx/.xls) ผ่าน SheetJS (โหลดเฉพาะตอนใช้)
   * ---------------------------------------------------------------------- */
  function parseWorkbookBuffer(buffer, XLSX) {
    if (!XLSX || typeof XLSX.read !== "function") throw makeError("missing_lib", "ยังโหลดตัวอ่าน Excel ไม่สำเร็จ");
    var wb;
    try { wb = XLSX.read(buffer, { type: "array", cellDates: false }); }
    catch (e) { throw makeError("parse_error", "อ่านไฟล์ Excel ไม่ได้ — ไฟล์อาจเสียหรือไม่ใช่ .xlsx/.xls ที่ถูกต้อง"); }
    var sheets = [];
    (wb.SheetNames || []).forEach(function (name) {
      var ws = wb.Sheets[name];
      if (!ws) return;
      var rows;
      try { rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: false }); }
      catch (e) { rows = []; }
      rows = cleanRows(rows);
      if (rows.length) sheets.push({ name: name, rows: rows });
    });
    return { sheets: sheets, sheetNames: (wb.SheetNames || []).slice() };
  }

  /* ---------------------------------------------------------------------- *
   * Word .docx ผ่าน Mammoth (โหลดเฉพาะตอนใช้)
   * ---------------------------------------------------------------------- */
  async function parseDocxHtml(buffer, mammoth) {
    if (!mammoth || typeof mammoth.convertToHtml !== "function") throw makeError("missing_lib", "ยังโหลดตัวอ่าน Word ไม่สำเร็จ");
    var result;
    try { result = await mammoth.convertToHtml({ arrayBuffer: buffer }); }
    catch (e) { throw makeError("parse_error", "อ่านไฟล์ Word ไม่ได้ — รองรับเฉพาะ .docx (ถ้าเป็น .doc กรุณาบันทึกเป็น .docx หรือ PDF ก่อน)"); }
    return (result && result.value) || "";
  }
  function extractDocxContent(html, DOMParserImpl) {
    var Parser = DOMParserImpl || (typeof DOMParser !== "undefined" ? DOMParser : null);
    if (!Parser) return { tables: [], text: "" };
    var doc = new Parser().parseFromString(String(html || ""), "text/html");
    var tables = [];
    var lines = [];
    function textOf(node) { return cleanCell(node && node.textContent != null ? node.textContent : ""); }
    function tableToRows(table) {
      var rows = [];
      Array.prototype.forEach.call(table.querySelectorAll("tr"), function (tr) {
        var cells = [];
        Array.prototype.forEach.call(tr.children || [], function (td) {
          if (!td.tagName || (td.tagName !== "TD" && td.tagName !== "TH")) return;
          cells.push(textOf(td));
        });
        rows.push(cells);
      });
      return cleanRows(rows);
    }
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) return;
      if (node.nodeType !== 1) return;
      var tag = (node.tagName || "").toUpperCase();
      if (tag === "TABLE") {
        var rows = tableToRows(node);
        if (rows.length) {
          tables.push(rows);
          rows.forEach(function (r) { lines.push(r.join("\t")); });
        }
        return;
      }
      if (tag === "P" || tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4" || tag === "H5" || tag === "H6" || tag === "LI") {
        var t = textOf(node);
        if (t) lines.push(t);
        return;
      }
      Array.prototype.forEach.call(node.childNodes || [], walk);
    }
    walk(doc.body);
    return { tables: tables, text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
  }

  /* ---------------------------------------------------------------------- *
   * Header detection + local column mapping
   * ---------------------------------------------------------------------- */
  var RX = {
    nameStrong: [/ชื่อ\s*[-–—]?\s*นามสกุล/i, /ชื่อ\s*[-–—]?\s*สกุล/i, /ชื่อ\s*ผู้รับ/, /ชื่อ\s*ลูกค้า/, /^ผู้รับ(?:ปลายทาง)?$/, /^recipient(?:\s*name)?$/i, /^receiver(?:\s*name)?$/i, /^consignee$/i, /^ship\s*to(?:\s*name)?$/i, /^customer\s*name$/i, /^full\s*name$/i, /^name$/i],
    nameGeneric: [/^ชื่อ$/],
    nameNeg: /(สินค้า|ร้าน|ผู้ส่ง|sender|product|item|company|บริษัท|บัญชี|account|ไฟล์|file|หมวด|ประเภท|จังหวัด|อำเภอ|ตำบล|รหัส|เลขที่|อีเมล|email|tracking|เลขพัสดุ|วันที่|date|ช่องทาง|platform|รุ่น|model)/i,
    postStrong: [/รหัส\s*ไปรษณีย์/, /รหัส\s*ปณ/, /post\s*code/i, /postal\s*code/i, /zip\s*code/i, /^zip$/i, /^postcode$/i, /^ไปรษณีย์$/],
    postNeg: /(ผู้ส่ง|sender|ร้าน|ต้นทาง|origin|country|ประเทศ)/i,
    addrStrong: [/ที่อยู่/, /บ้านเลขที่/, /หมู่บ้าน/, /หมู่ที่/, /^หมู่$/, /^ซอย/, /^ถนน/, /^ตำบล/, /^แขวง/, /^อำเภอ/, /^เขต/, /^จังหวัด/, /^address$/i, /address/i, /^street/i, /^road/i, /^province$/i, /^district$/i, /^sub[\s-]*district$/i, /^amphoe/i, /^tambon/i, /^subdistrict/i],
    addrNeg: /(ผู้ส่ง|sender|ร้าน|company|บริษัท|สินค้า|product|item|อีเมล|email|โทร|tel|phone|มือถือ|mobile|order|คำสั่งซื้อ|เลขที่คำสั่งซื้อ|วันที่|date|น้ำหนัก|weight|ค่าส่ง|ค่าบริการ|ราคา|price|จำนวน|qty|quantity|รหัสไปรษณีย์|postcode|zip|หมายเหตุ|note|เลขพัสดุ|tracking|สถานะ|status|ชำระ|payment|ยอด|total|ส่วนลด|discount)/i
  };
  function headerScoreName(cell) {
    var h = cleanCell(cell);
    if (!h) return 0;
    // ชื่อคอลัมน์ที่ระบุผู้รับชัดเจน (เช่น "ชื่อผู้รับสินค้า" ของ export ร้านค้าออนไลน์) ชนะกฎ negativeเสมอ
    for (var i = 0; i < RX.nameStrong.length; i++) if (RX.nameStrong[i].test(h)) return 10;
    if (RX.nameNeg.test(h)) return 0;
    for (var j = 0; j < RX.nameGeneric.length; j++) if (RX.nameGeneric[j].test(h)) return 5;
    return 0;
  }
  function headerScorePost(cell) {
    var h = cleanCell(cell);
    if (!h || RX.postNeg.test(h)) return 0;
    for (var i = 0; i < RX.postStrong.length; i++) if (RX.postStrong[i].test(h)) return 10;
    return 0;
  }
  function headerScoreAddress(cell) {
    var h = cleanCell(cell);
    if (!h || RX.addrNeg.test(h)) return 0;
    for (var i = 0; i < RX.addrStrong.length; i++) if (RX.addrStrong[i].test(h)) return 10;
    return 0;
  }
  function analyzeHeaderRow(row) {
    if (!row || !row.length) return null;
    var nameCol = -1, nameScore = 0, postCol = -1, postScore = 0, addrCols = [];
    row.forEach(function (cell, idx) {
      var s = headerScoreName(cell);
      if (s > nameScore) { nameScore = s; nameCol = idx; }
    });
    row.forEach(function (cell, idx) {
      if (idx === nameCol) return;
      var s = headerScorePost(cell);
      if (s > postScore) { postScore = s; postCol = idx; }
    });
    row.forEach(function (cell, idx) {
      if (idx === nameCol || idx === postCol) return;
      if (headerScoreAddress(cell) > 0) addrCols.push(idx);
    });
    if (nameCol < 0 || nameScore <= 0) return null;
    if (postCol < 0 && !addrCols.length) return null;
    return {
      headerRowIndex: -1, nameCol: nameCol, postcodeCol: postCol, addressCols: addrCols,
      score: nameScore + postScore + Math.min(addrCols.length, 6) * 2,
      headers: row.slice()
    };
  }
  function detectHeaderMapping(rows, maxScan) {
    var best = null;
    var limit = Math.min((rows || []).length, maxScan || 10);
    for (var r = 0; r < limit; r++) {
      var m = analyzeHeaderRow(rows[r]);
      if (!m) continue;
      m.headerRowIndex = r;
      if (!best || m.score > best.score) best = m;
    }
    return best;
  }
  function extractLastPostcode(text) {
    var s = String(text || "");
    var re = /(?:^|[^\d])(\d{5})(?=$|[^\d])/g, m, last = "";
    while ((m = re.exec(s))) last = m[1];
    return last;
  }
  function normalizePostcode(raw) {
    var s = cleanCell(raw);
    if (!s) return "";
    if (/^\d{5}$/.test(s)) return s;
    var d = onlyDigits(s);
    if (d.length === 5) return d;
    return extractLastPostcode(s) || "";
  }
  function recordsFromTable(rows, mapping, limit) {
    limit = limit || MAX_ROWS;
    var records = [], truncated = false;
    var headerName = cleanName((mapping.headers || [])[mapping.nameCol] || "");
    for (var r = mapping.headerRowIndex + 1; r < rows.length; r++) {
      var row = rows[r] || [];
      var name = cleanName(row[mapping.nameCol]);
      if (!name) continue;
      if (headerName && name === headerName) continue;
      // หมายเหตุ: \b ใช้ไม่ได้กับอักษรไทย (Thai ไม่ใช่ \w) → เดิม "รวม" / "รวมทั้งสิ้น" ไม่เคยถูกข้าม
      if (/^(รวม|รวมทั้งสิ้น|ยอดรวม|total|sum)(?:$|\s)/i.test(name)) continue;
      var addrParts = mapping.addressCols.map(function (c) { return cleanCell(row[c]); }).filter(Boolean);
      var pcRaw = mapping.postcodeCol >= 0 ? cleanCell(row[mapping.postcodeCol]) : "";
      if (!pcRaw && !addrParts.length) continue;
      if (records.length >= limit) { truncated = true; break; }
      records.push({ name: name, address: addrParts.join(" "), postcode: pcRaw });
    }
    return { records: records, truncated: truncated };
  }
  function pickLocalTable(sheets, limit) {
    var best = null;
    (sheets || []).forEach(function (sheet) {
      var mapping = detectHeaderMapping(sheet.rows);
      if (!mapping) return;
      var res = recordsFromTable(sheet.rows, mapping, limit || MAX_ROWS);
      if (!res.records.length) return;
      var cand = { sheetName: sheet.name, mapping: mapping, records: res.records, truncated: res.truncated };
      if (!best || mapping.score > best.mapping.score) best = cand;
    });
    return best;
  }
  function rowsToTsv(rows, maxRows, maxChars) {
    maxRows = maxRows || LIMITS.geminiTextRows;
    maxChars = maxChars || LIMITS.textChars;
    var out = [];
    var src = (rows || []).slice(0, maxRows);
    for (var i = 0; i < src.length; i++) {
      out.push((src[i] || []).map(cleanCell).join("\t"));
      if (out.join("\n").length > maxChars) break;
    }
    var text = out.join("\n");
    if (text.length > maxChars) text = text.slice(0, maxChars) + "\n… (ตัดข้อความส่วนที่เกิน)";
    return text;
  }
  function sheetsToGeminiText(sheets) {
    if (!sheets || !sheets.length) return "";
    // เลือกชีตที่มีแถวมากที่สุด (มีโอกาสเป็นรายชื่อผู้รับมากที่สุด)
    var chosen = sheets[0];
    sheets.forEach(function (s) { if (s.rows.length > chosen.rows.length) chosen = s; });
    var text = "ชื่อชีต: " + chosen.name + "\n" + rowsToTsv(chosen.rows);
    if (sheets.length > 1) text = "(สมุดงานมี " + sheets.length + " ชีต; ใช้ชีตที่มีข้อมูลมากที่สุด: " + chosen.name + ")\n" + text;
    return text;
  }

  /* ---------------------------------------------------------------------- *
   * Gemini prompt / parts / call
   * ---------------------------------------------------------------------- */
  function buildPrompt(fileName, kind, extractedText) {
    var lines = [
      "คุณเป็นผู้ช่วยนำเข้าข้อมูลผู้รับสำหรับระบบรับฝากพัสดุของร้านตัวแทนไปรษณีย์ไทย",
      "งาน: อ่านไฟล์ที่แนบ (หรือข้อความที่สกัดจากไฟล์) แล้วดึงรายชื่อผู้รับ/ปลายทางทั้งหมดตามลำดับที่ปรากฏในไฟล์",
      "",
      "ตอบกลับเป็น JSON เท่านั้น ห้ามมีคำอธิบายเพิ่มเติม ตามโครงสร้างนี้:",
      '{"recipients":[{"name":"ชื่อผู้รับ-นามสกุล","address":"ที่อยู่เต็มของผู้รับ (ถ้ามี)","postcode":"รหัสไปรษณีย์ 5 หลัก (ถ้ามีหรือหาได้จากที่อยู่)"}]}',
      "",
      "กฎ:",
      "1) 1 ผู้รับ = 1 รายการ เรียงตามลำดับในไฟล์ (บนลงล่าง ซ้ายไปขวา หรือตามแถวในตาราง)",
      "2) เอาเฉพาะผู้รับ/ผู้รับปลายทาง (ชื่อผู้รับ, ชื่อ-นามสกุล, ผู้รับ, จัดส่งถึง, recipient, receiver, ship to) — ห้ามใช้ชื่อผู้ส่ง ร้านค้า บริษัทผู้ขาย หรือที่อยู่ผู้ส่ง",
      "3) name ต้องเป็นชื่อผู้รับตามที่ปรากฏ (ตัดเครื่องหมายนำหน้า เลขลำดับ และคำว่า 'ชื่อผู้รับ:' ออก) ห้ามแต่งชื่อขึ้นเอง",
      "4) address ให้เก็บที่อยู่เต็มของผู้รับตามที่ปรากฏในไฟล์ ถ้าไฟล์ไม่มีที่อยู่ให้ใส่ \"\" (ระบบใช้ที่อยู่เพื่อตรวจ/rหัสไปรษณีย์เท่านั้น ไม่บันทึก)",
      "5) postcode ต้องเป็นตัวเลข 5 หลัก ถ้าไฟล์มีรหัสไปรษณีย์อยู่แล้วให้ใช้ค่านั้น ถ้าไม่มีแต่มีที่อยู่และระบุรหัสไปรษณีย์ได้ชัดเจนจากที่อยู่ให้ใส่ ถ้าไม่แน่ใจให้เว้นว่าง ห้ามเดามั่ว",
      "6) ถ้าไฟล์มีทั้งผู้ส่งและผู้รับปนกัน ให้เลือกเฉพาะฝั่งผู้รับ; ถ้ามีหลายตาราง/หลายส่วน ให้รวมผู้รับทั้งหมด",
      "7) ข้ามแถวหัวตาราง แถวรวมยอด แถวว่าง และข้อความที่ไม่ใช่รายชื่อผู้รับ",
      "8) ดึงได้สูงสุด " + GEMINI_MAX_ROWS + " รายการแรก ถ้ามีมากกว่านั้นให้หยุดที่ " + GEMINI_MAX_ROWS,
      "9) รักษาภาษาไทยตามต้นฉบับ ตัดช่องว่างเกินจำเป็นออก ระวังอย่าสับสนตัวอักษรไทย/ตัวเลขในรหัสไปรษณีย์"
    ];
    if (extractedText) {
      lines.push("", "ข้อมูลที่สกัดจากไฟล์ (ข้อความ/ตาราง):", "=== BEGIN FILE TEXT ===", String(extractedText), "=== END FILE TEXT ===");
    } else {
      lines.push("", "ไฟล์แนบ: " + (fileName || "เอกสาร") + " (" + kind + ")");
    }
    lines.push("", 'ตอบกลับเฉพาะ JSON ตามโครงสร้าง: {"recipients":[...]}');
    return lines.join("\n");
  }

  function arrayBufferToBase64(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || new ArrayBuffer(0));
    if (typeof Buffer !== "undefined" && typeof btoa !== "function") return Buffer.from(bytes).toString("base64");
    if (typeof Buffer !== "undefined" && typeof window === "undefined") return Buffer.from(bytes).toString("base64");
    var chunks = [], chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
    }
    return btoa(chunks.join(""));
  }
  function buildGeminiParts(opts) {
    opts = opts || {};
    var parts = [{ text: buildPrompt(opts.fileName || "", opts.kind || "file", opts.extractedText || "") }];
    if (opts.kind === "image" || opts.kind === "pdf") {
      if (!opts.buffer || !opts.buffer.byteLength) throw makeError("empty", "ไม่พบข้อมูลไฟล์สำหรับส่งให้ Gemini");
      parts.push({ inlineData: { mimeType: opts.mimeType || (opts.kind === "pdf" ? "application/pdf" : "image/jpeg"), data: arrayBufferToBase64(opts.buffer) } });
    }
    return parts;
  }

  function getModelOrder(labelsCore) {
    try {
      if (labelsCore && typeof labelsCore.getModelOrder === "function") {
        var order = labelsCore.getModelOrder();
        if (Array.isArray(order) && order.length) return order.slice();
      }
    } catch (e) { /* noop */ }
    return DEFAULT_MODELS.slice();
  }
  function parseJsonLoose(text) {
    var s = String(text == null ? "" : text).trim();
    if (!s) return undefined;
    s = s.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
    try { return JSON.parse(s); } catch (e) { /* try substring */ }
    var firstObj = s.indexOf("{"), lastObj = s.lastIndexOf("}");
    if (firstObj !== -1 && lastObj > firstObj) {
      try { return JSON.parse(s.slice(firstObj, lastObj + 1)); } catch (e2) { /* try array */ }
    }
    var firstArr = s.indexOf("["), lastArr = s.lastIndexOf("]");
    if (firstArr !== -1 && lastArr > firstArr) {
      try { return JSON.parse(s.slice(firstArr, lastArr + 1)); } catch (e3) { /* noop */ }
    }
    return undefined;
  }
  function normalizeGeminiResponse(data) {
    var list = null;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.recipients)) list = data.recipients;
    else if (data && Array.isArray(data.data)) list = data.data;
    if (!Array.isArray(list)) throw new Error("รูปแบบผลลัพธ์จาก Gemini ไม่ถูกต้อง (ไม่พบรายการ recipients)");
    var out = [];
    list.forEach(function (it) {
      if (!it || typeof it !== "object") return;
      var name = cleanName(it.name != null ? it.name : (it.fullName != null ? it.fullName : (it.recipientName != null ? it.recipientName : (it.recipient != null ? it.recipient : ""))));
      var address = cleanCell(it.address != null ? it.address : (it.fullAddress != null ? it.fullAddress : (it.addr != null ? it.addr : "")));
      var postcodeRaw = it.postcode != null ? it.postcode : (it.postalCode != null ? it.postalCode : (it.postal_code != null ? it.postal_code : (it.zip != null ? it.zip : (it.zipCode != null ? it.zipCode : ""))));
      var postcode = cleanCell(postcodeRaw);
      if (!name && !address && !postcode) return;
      out.push({ name: name, address: address, postcode: postcode });
    });
    if (!out.length) throw new Error("ไม่พบข้อมูลผู้รับในผลลัพธ์ของ Gemini");
    return out;
  }
  function classifyGeminiError(httpStatus, apiStatus, message) {
    var msg = String(message || "");
    var st = String(apiStatus || "").toUpperCase();
    var code = Number(httpStatus) || 0;
    if (st === "RESOURCE_EXHAUSTED" || code === 429 || /quota|rate limit|too many requests|exceeded/i.test(msg)) return "quota";
    if (st === "UNAUTHENTICATED" || st === "PERMISSION_DENIED" || code === 401 || code === 403 || /api key|invalid key|api_key|unauthenticated|permission denied/i.test(msg)) return "invalid_key";
    if (/not found for api version|is not found for api version|not supported for generatecontent/i.test(msg)) return "model_unavailable";
    return "api_error";
  }
  async function callGeminiJson(options) {
    options = options || {};
    var apiKey = String(options.apiKey || "").trim();
    if (!apiKey) return { ok: false, data: null, error: { kind: "no_key", message: "ยังไม่ได้ตั้งค่า Gemini API Key" }, attempts: 0, model: null };
    var fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (typeof fetchImpl !== "function") return { ok: false, data: null, error: { kind: "network", message: "ไม่สามารถเรียกเครือข่ายได้" }, attempts: 0, model: null };
    var models = options.models && options.models.length ? options.models.slice() : getModelOrder(options.labelsCore);
    var parts = options.parts || [];
    var body;
    try {
      body = JSON.stringify({ contents: [{ parts: parts }], generationConfig: { responseMimeType: "application/json" } });
    } catch (e) { return { ok: false, data: null, error: { kind: "api_error", message: "สร้างคำขอส่ง Gemini ไม่สำเร็จ" }, attempts: 0, model: null }; }
    if (body.length > LIMITS.geminiMaxBodyBytes) {
      return { ok: false, data: null, error: { kind: "too_large", message: "ข้อมูลที่จะส่งให้ Gemini มีขนาดใหญ่เกินไป — ลองลดขนาด/แบ่งไฟล์ หรือใช้เฉพาะ Excel/CSV ที่มีหัวตารางชัดเจน" }, attempts: 0, model: null };
    }
    var timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : LIMITS.timeoutMs;
    // งบเวลารวมทุกโมเดล — กันเน็ตหลุด/ช้าแล้วรอ 60 วิ × 5 โมเดล = 5 นาทีที่หน้าต่างนำเข้าค้าง (ค่าเริ่มต้นไม่เกิน 90 วินาที)
    var overallMs = Number(options.totalTimeoutMs) > 0 ? Number(options.totalTimeoutMs) : Math.min(Math.max(timeoutMs * 2, 10000), 90000);
    var deadline = Date.now() + overallMs;
    var onAttempt = typeof options.onAttempt === "function" ? options.onAttempt : function () {};
    var externalSignal = options.signal || null;
    var cancelledResult = { ok: false, data: null, error: { kind: "cancelled", message: "ยกเลิกการนำเข้าแล้ว" }, attempts: 0, model: null };
    if (externalSignal && externalSignal.aborted) return cancelledResult;
    var lastError = null, attempts = 0;
    for (var i = 0; i < models.length; i++) {
      if (externalSignal && externalSignal.aborted) {
        return { ok: false, data: null, error: { kind: "cancelled", message: "ยกเลิกการนำเข้าแล้ว" }, attempts: attempts, model: null };
      }
      var remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        if (!lastError) lastError = { kind: "timeout", message: "หมดเวลารอการตอบกลับจาก Gemini (ลองลดขนาดไฟล์หรือรอสักครู่)" };
        break;
      }
      var model = models[i];
      attempts = i + 1;
      try { onAttempt({ attempt: attempts, total: models.length, model: model, isFallback: i > 0 }); } catch (e) { /* noop */ }
      var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = null;
      var abortHandler = null;
      var cancelledByUser = false;
      var attemptTimeoutMs = Math.max(10, Math.min(timeoutMs, remainingMs));
      if (controller) timer = setTimeout(function () { try { controller.abort(); } catch (e) { /* noop */ } }, attemptTimeoutMs);
      if (controller && externalSignal) {
        abortHandler = function () { cancelledByUser = true; try { controller.abort(); } catch (e) { /* noop */ } };
        try { externalSignal.addEventListener("abort", abortHandler); } catch (e2) { abortHandler = null; }
      }
      try {
        var url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey);
        var fetchOpts = { method: "POST", headers: { "Content-Type": "application/json" }, body: body };
        if (controller) fetchOpts.signal = controller.signal;
        var resp = await fetchImpl(url, fetchOpts);
        var raw = await resp.text();
        var json = null;
        try { json = JSON.parse(raw); } catch (eJson) { /* noop */ }
        var okFlag = resp && typeof resp.ok === "boolean" ? resp.ok : (resp && resp.status >= 200 && resp.status < 300);
        if (!okFlag || (json && json.error)) {
          var apiErr = (json && json.error) || {};
          var kind = classifyGeminiError(resp && resp.status, apiErr.status, apiErr.message || raw);
          lastError = { kind: kind, message: apiErr.message || ("Gemini API ผิดพลาด (HTTP " + (resp ? resp.status : "?") + ")"), httpStatus: resp ? resp.status : null, apiStatus: apiErr.status || "" };
          if (kind === "invalid_key") break; // คีย์ผิดไม่ต้องลองโมเดลถัดไป
          continue;
        }
        if (!json) {
          lastError = { kind: "parse_error", message: "Gemini ตอบกลับไม่ใช่ JSON" };
          continue;
        }
        var cand = json.candidates && json.candidates[0];
        if (!cand) {
          var block = json.promptFeedback && json.promptFeedback.blockReason;
          lastError = { kind: block ? "blocked" : "parse_error", message: block ? ("Gemini ปฏิเสธการประมวลผลไฟล์นี้ (" + block + ")") : "Gemini ไม่ได้ส่งผลลัพธ์กลับมา" };
          continue;
        }
        if (cand.finishReason && cand.finishReason !== "STOP" && cand.finishReason !== "MAX_TOKENS") {
          lastError = { kind: "blocked", message: "Gemini ประมวลผลไฟล์ไม่สำเร็จ (" + cand.finishReason + ")" };
          continue;
        }
        var text = cand.content && Array.isArray(cand.content.parts) ? cand.content.parts.map(function (p) { return p && p.text ? p.text : ""; }).join("") : "";
        var parsed = parseJsonLoose(text);
        if (parsed === undefined) {
          lastError = { kind: "parse_error", message: "Gemini ส่งข้อมูลกลับมาในรูปแบบที่ไม่ถูกต้อง" };
          continue;
        }
        var data;
        try { data = options.validate ? options.validate(parsed) : parsed; }
        catch (vErr) {
          lastError = { kind: "parse_error", message: (vErr && vErr.message) || "ผลลัพธ์จาก Gemini ไม่ถูกต้อง" };
          continue;
        }
        return { ok: true, data: data, model: model, attempts: attempts, error: null };
      } catch (err) {
        if (cancelledByUser || (externalSignal && externalSignal.aborted)) {
          lastError = { kind: "cancelled", message: "ยกเลิกการนำเข้าแล้ว" };
          break;
        }
        var isAbort = err && (err.name === "AbortError" || /aborted|abort/i.test(String(err.message || "")));
        lastError = isAbort
          ? { kind: "timeout", message: "หมดเวลารอการตอบกลับจาก Gemini (ลองลดขนาดไฟล์หรือรอสักครู่)" }
          : { kind: "network", message: "เชื่อมต่อ Gemini ไม่ได้ — ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่" };
      } finally {
        if (timer) clearTimeout(timer);
        if (abortHandler && externalSignal) {
          try { externalSignal.removeEventListener("abort", abortHandler); } catch (e3) { /* noop */ }
        }
      }
    }
    return { ok: false, data: null, error: lastError || { kind: "api_error", message: "เรียก Gemini ไม่สำเร็จ" }, attempts: attempts, model: null };
  }
  function describeImportError(error) {
    var e = error || {};
    var kind = e.kind || "";
    if (kind === "cancelled") return "ยกเลิกการนำเข้าแล้ว";
    if (kind === "gemini_required") return "ไฟล์นี้ต้องให้ Gemini ช่วยอ่าน — ต้องยืนยันการส่งข้อมูลก่อน";
    if (kind === "no_key") return "ต้องใช้ Gemini API Key สำหรับไฟล์นี้ — ตั้งค่าในหน้า Setting → Gemini API หรือใส่คีย์ในช่อง Gemini API Key แล้วเลือกไฟล์อีกครั้ง (ไฟล์ Excel/CSV/Word ที่มีหัวตารางคอลัมน์ ชื่อผู้รับ + รหัสไปรษณีย์ หรือ ที่อยู่ ไม่ต้องใช้คีย์ — ดาวน์โหลดไฟล์ต้นแบบได้ที่ปุ่ม “ดาวน์โหลดไฟล์ต้นแบบ (CSV)” ในหน้าต่างนำเข้า)";
    if (kind === "invalid_key") return "Gemini API Key ไม่ถูกต้องหรือหมดอายุ — ตรวจสอบคีย์แล้วลองใหม่";
    if (kind === "quota") return "โควตาหรือความถี่การเรียก Gemini เต็มชั่วคราว — รอสักครู่แล้วลองใหม่ (โควตาฟรีใช้ร่วมกับหน้าจ่าหน้า)";
    if (kind === "timeout") return "หมดเวลารอ Gemini — ลองลดขนาดไฟล์/แบ่งไฟล์ หรือตรวจสอบอินเทอร์เน็ต";
    if (kind === "network") return "เชื่อมต่อ Gemini ไม่ได้ — ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่";
    if (kind === "too_large") return e.message || "ไฟล์หรือข้อมูลมีขนาดใหญ่เกินกำหนด";
    if (kind === "unsupported") return e.message || "ยังไม่รองรับไฟล์ประเภทนี้";
    if (kind === "legacy_doc") return "ยังไม่รองรับไฟล์ Word รุ่นเก่า (.doc) — กรุณาบันทึกเป็น .docx หรือ PDF ก่อน";
    if (kind === "unsupported_image") return "ยังไม่รองรับรูปภาพประเภทนี้ — รองรับ JPG, PNG, WEBP, HEIC/HEIF";
    if (kind === "empty") return e.message || "ไม่พบข้อมูลที่อ่านได้จากไฟล์นี้";
    if (kind === "blocked") return e.message || "Gemini ปฏิเสธการประมวลผลไฟล์นี้";
    return e.message || "นำเข้าไฟล์ไม่สำเร็จ";
  }

  /* ---------------------------------------------------------------------- *
   * Validation (postcode) + preview records (address อยู่ชั่วคราวเท่านั้น)
   * ---------------------------------------------------------------------- */
  function normPlace(s) {
    return String(s == null ? "" : s).replace(/จังหวัด/g, "").replace(/[\s\.]+/g, "").replace(/^จ\.?/, "");
  }
  function detectProvinceMention(address, provinces) {
    var clean = String(address || "").replace(/\s+/g, "");
    if (!clean) return "";
    if (/กทม\.?|กรุงเทพฯ?|กรุงเทพมหานคร/.test(clean)) return "กรุงเทพมหานคร";
    var sorted = (provinces || []).map(function (p) { return String(p || "").trim(); }).filter(Boolean).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < sorted.length; i++) {
      var key = normPlace(sorted[i]);
      if (key.length >= 2 && clean.indexOf(key) !== -1) return sorted[i];
    }
    return "";
  }
  function findProvinceMismatch(address, zipInfo, provinces) {
    if (!address || !zipInfo || !zipInfo.length) return "";
    var mentioned = detectProvinceMention(address, provinces);
    if (!mentioned) return "";
    var mNorm = normPlace(mentioned);
    if (mNorm === "กทม" || mNorm === "กรุงเทพ" || mNorm === "กรุงเทพฯ") mNorm = "กรุงเทพมหานคร";
    var ok = zipInfo.some(function (e) {
      var t = normPlace(e.province);
      return t === mNorm || t.indexOf(mNorm) !== -1 || mNorm.indexOf(t) !== -1;
    });
    return ok ? "" : mentioned;
  }
  function validateFields(raw, opts) {
    opts = opts || {};
    var zipcode = opts.zipcode || null;
    var provinces = opts.provinces || [];
    var name = cleanName(raw && raw.name);
    var address = cleanCell(raw && raw.address);
    var rawPc = cleanCell(raw && raw.postcode);
    var pcCandidate = normalizePostcode(rawPc) || extractLastPostcode(address) || onlyDigits(rawPc).slice(0, 5);
    var issues = [];
    var nameOk = !!name;
    if (!nameOk) issues.push({ code: "name", level: "error", message: "ต้องกรอกชื่อผู้รับ" });
    var pcOk = /^\d{5}$/.test(pcCandidate);
    var zipInfo = [];
    if (!pcCandidate) {
      issues.push({ code: "postcode", level: "error", message: "ไม่พบรหัสไปรษณีย์ 5 หลัก (กรุณากรอกเอง)" });
    } else if (!pcOk) {
      issues.push({ code: "postcode", level: "error", message: "รหัสไปรษณีย์ต้องเป็นตัวเลข 5 หลัก" });
    } else if (zipcode && typeof zipcode.has === "function" && !zipcode.has(pcCandidate)) {
      pcOk = false;
      issues.push({ code: "postcode", level: "error", message: "ไม่พบรหัสไปรษณีย์นี้ในฐานข้อมูลไทย" });
    } else {
      if (zipcode && typeof zipcode.lookup === "function") zipInfo = zipcode.lookup(pcCandidate) || [];
      var mismatch = findProvinceMismatch(address, zipInfo, provinces);
      if (mismatch) issues.push({ code: "province", level: "warn", message: "รหัสไปรษณีย์อาจไม่ตรงกับจังหวัดในที่อยู่ (พบ “" + mismatch + "”) — ตรวจสอบก่อนนำเข้า" });
    }
    var hasError = issues.some(function (i) { return i.level === "error"; });
    var hasWarn = issues.some(function (i) { return i.level === "warn"; });
    return {
      name: name, address: address, postcode: pcCandidate,
      nameOk: nameOk, postcodeValid: pcOk, zipInfo: zipInfo,
      issues: issues, status: hasError ? "invalid" : (hasWarn ? "warn" : "ok")
    };
  }
  function makePreviewRecord(raw, idx, opts) {
    var checked = validateFields(raw, opts);
    var status = checked.status;
    return {
      index: idx,
      name: raw && raw.name != null ? String(raw.name) : "",
      postcode: checked.postcode || (raw && raw.postcode != null ? onlyDigits(raw.postcode).slice(0, 5) : ""),
      address: checked.address, // ข้อมูลชั่วคราวสำหรับตรวจรหัสไปรษณีย์เท่านั้น — ไม่แสดง/ไม่บันทึก
      issues: checked.issues,
      status: status,
      valid: status === "ok",
      selectable: checked.nameOk && checked.postcodeValid,
      selected: status === "ok",
      manuallyToggled: false
    };
  }
  function prepareRecords(rawRecords, opts) {
    return (rawRecords || []).slice(0, MAX_ROWS).map(function (r, i) { return makePreviewRecord(r, i, opts); });
  }
  function revalidatePreviewRecord(rec, changes, opts) {
    changes = changes || {};
    var raw = { name: changes.name !== undefined ? changes.name : rec.name, postcode: changes.postcode !== undefined ? changes.postcode : rec.postcode, address: rec.address || "" };
    var checked = validateFields(raw, opts);
    var nameVal = raw.name != null ? String(raw.name) : "";
    var pcVal = changes.postcode !== undefined ? onlyDigits(changes.postcode).slice(0, 5) : rec.postcode;
    // ถ้าผู้ใช้แก้ชื่อ ไม่ต้อง reformat ค่าที่พิมพ์; ถ้าแก้รหัสให้เหลือเฉพาะตัวเลข 5 หลัก
    if (changes.postcode === undefined && checked.postcode) pcVal = rec.postcode;
    var pcForCheck = normalizePostcode(pcVal) || extractLastPostcode(rec.address || "") || "";
    // ตรวจซ้ำด้วยค่าที่จะแสดงจริง (pcVal) เพื่อไม่ให้สถานะโชว์ว่าผ่านทั้งที่ช่องมีตัวเลขไม่ครบ
    var pcValidFinal = /^\d{5}$/.test(pcVal);
    if (pcValidFinal) {
      var check2 = validateFields({ name: nameVal, postcode: pcVal, address: rec.address || "" }, opts);
      checked.postcodeValid = check2.postcodeValid;
      if (!check2.postcodeValid) checked.issues = check2.issues;
    } else {
      checked.postcodeValid = false;
      var other = checked.issues.filter(function (i) { return i.code !== "postcode"; });
      other.push({ code: "postcode", level: "error", message: pcVal ? "รหัสไปรษณีย์ต้องเป็นตัวเลข 5 หลัก" : "ไม่พบรหัสไปรษณีย์ 5 หลัก (กรุณากรอกเอง)" });
      checked.issues = other;
    }
    var hasError = checked.issues.some(function (i) { return i.level === "error"; });
    var hasWarn = checked.issues.some(function (i) { return i.level === "warn"; });
    checked.status = hasError ? "invalid" : (hasWarn ? "warn" : "ok");
    var selectable = checked.nameOk && checked.postcodeValid;
    var selected;
    if (!selectable) selected = false;
    else if (!rec.manuallyToggled) selected = checked.status === "ok";
    else selected = !!rec.selected;
    return {
      index: rec.index, name: nameVal, postcode: pcVal, address: rec.address || "",
      issues: checked.issues, status: checked.status, valid: checked.status === "ok",
      selectable: selectable, selected: selected, manuallyToggled: !!rec.manuallyToggled
    };
  }
  function setPreviewSelected(rec, checkedFlag) {
    var can = !!(rec && rec.selectable);
    rec.manuallyToggled = true;
    rec.selected = !!(checkedFlag && can);
    return rec;
  }
  function getImportableRecords(records) {
    var out = [];
    (records || []).forEach(function (r) {
      if (!r || !r.selected || !r.selectable) return;
      var name = cleanName(r.name);
      var pc = normalizePostcode(r.postcode);
      if (!name || !/^\d{5}$/.test(pc)) return;
      out.push({ name: name, postcode: pc }); // ไม่มี address ติดไปด้วย
    });
    return out;
  }

  /* ---------------------------------------------------------------------- *
   * ไฟล์ต้นแบบสำหรับนำเข้า (CSV) — หัวตารางที่ระบบอ่านในเครื่องได้ทันที
   * (ไม่เรียก Gemini · ผู้ใช้เปิดใน Excel แล้วเพิ่ม/แทนที่ด้วยรายชื่อจริงได้เลย)
   * ---------------------------------------------------------------------- */
  var TEMPLATE_FILENAME = "CA-POST-import-template.csv";
  var TEMPLATE_ROWS = [
    ["ชื่อผู้รับ", "รหัสไปรษณีย์"],
    ["สมชาย ใจดี", "10110"],
    ["สมหญิง ใจดี", "10250"],
    ["ณัฐพล ใจดี", "50000"]
  ];
  function buildTemplateCsv() {
    return TEMPLATE_ROWS.map(function (r) { return r.join(","); }).join("\r\n") + "\r\n";
  }

  /* ---------------------------------------------------------------------- *
   * High-level analyzeSource
   * ---------------------------------------------------------------------- */
  async function analyzeSource(opts) {
    opts = opts || {};
    var fileName = opts.fileName || "file";
    var kind = opts.kind || detectKind(fileName, opts.mimeType);
    var buffer = opts.buffer || null;
    var apiKey = String(opts.apiKey || "").trim();
    var log = function (stage, message, extra) { try { if (typeof opts.onProgress === "function") opts.onProgress(Object.assign({ stage: stage, message: message }, extra || {})); } catch (e) { /* noop */ } };
    var meta = { kind: kind, fileName: fileName, parsedBy: "local", model: null, sheetName: null, truncated: false, notes: [], attempts: 0 };

    if (kind === "legacy_doc") throw makeError("legacy_doc", "ยังไม่รองรับไฟล์ Word รุ่นเก่า (.doc) — กรุณาบันทึกเป็น .docx หรือ PDF ก่อน");
    if (kind === "unsupported_image") throw makeError("unsupported_image", "ยังไม่รองรับรูปภาพประเภทนี้ — รองรับ JPG, PNG, WEBP, HEIC/HEIF");
    if (kind === "unsupported") throw makeError("unsupported", "ยังไม่รองรับไฟล์ประเภทนี้ — รองรับรูปภาพ, PDF, Word (.docx), Excel (.xlsx/.xls) และ CSV");
    if (!buffer || !buffer.byteLength) throw makeError("empty", "ไม่พบข้อมูลไฟล์ (ไฟล์อาจว่างเปล่า)");
    var limits = {
      image: LIMITS.imageBytes, pdf: LIMITS.pdfBytes, docx: LIMITS.docxBytes,
      excel: LIMITS.spreadsheetBytes, csv: LIMITS.csvBytes
    };
    if (limits[kind] && buffer.byteLength > limits[kind]) {
      var mb = Math.round(limits[kind] / (1024 * 1024));
      throw makeError("too_large", "ไฟล์มีขนาดใหญ่เกินกำหนด (" + mb + "MB สำหรับ " + kind + ") — ลดขนาดหรือแบ่งไฟล์ก่อนนำเข้า");
    }

    /* ---------- Excel / CSV ---------- */
    if (kind === "excel" || kind === "csv") {
      var sheets = [];
      if (kind === "csv") {
        log("parse", "กำลังอ่านไฟล์ CSV ในเครื่อง…");
        var csvRows = parseCsvText(decodeCsvBuffer(buffer));
        if (!csvRows.length) throw makeError("empty", "ไม่พบข้อมูลในไฟล์ CSV");
        sheets = [{ name: "CSV", rows: csvRows }];
      } else {
        log("parse", "กำลังอ่านไฟล์ Excel ในเครื่อง…");
        var wb = parseWorkbookBuffer(buffer, opts.XLSX || (typeof XLSX !== "undefined" ? XLSX : null));
        if (!wb.sheets.length) throw makeError("empty", "ไม่พบข้อมูลในไฟล์ Excel (ทุกชีตว่าง)");
        sheets = wb.sheets;
        if (wb.sheets.length !== wb.sheetNames.length) meta.notes.push("ข้ามชีตที่ว่าง: " + wb.sheetNames.filter(function (n) { return !wb.sheets.some(function (s) { return s.name === n; }); }).join(", "));
      }
      var local = pickLocalTable(sheets, MAX_ROWS);
      if (local) {
        meta.parsedBy = "local";
        meta.sheetName = local.sheetName;
        meta.truncated = local.truncated;
        meta.notes.push("ประมวลผลในเครื่อง (ไม่ส่งไฟล์/ข้อมูลออก) · อ่านจากชีต “" + local.sheetName + "”");
        if (local.truncated) meta.notes.push("พบมากกว่า " + MAX_ROWS + " รายการ — นำเข้าเฉพาะ " + MAX_ROWS + " รายการแรกของไฟล์นี้ (แบ่งไฟล์ถ้าต้องการมากกว่า)");
        log("done", "อ่านข้อมูลในเครื่องเสร็จแล้ว");
        return { records: local.records, meta: meta };
      }
      // Local mapping not confident → send compact text to Gemini
      if (opts.allowGemini === false) {
        var geText = makeError("gemini_required", "หัวตารางไม่ชัด — ต้องให้ Gemini ช่วยจัดfieldจากข้อความในไฟล์");
        geText.meta = { mode: "text", kind: kind };
        throw geText;
      }
      if (!apiKey) throw makeError("no_key", "อ่านหัวตารางอัตโนมัติไม่ได้ — ต้องมีหัวคอลัมน์ ชื่อผู้รับ และ รหัสไปรษณีย์ (หรือ ที่อยู่) · ตั้งค่า Gemini API Key ในหน้า Setting → Gemini API เพื่อให้ AI ช่วยจัดfield หรือดาวน์โหลดไฟล์ต้นแบบ (CSV) แล้วใส่รายชื่อแทน");
      var extracted = sheetsToGeminiText(sheets);
      if (!extracted.trim()) throw makeError("empty", "ไม่พบข้อมูลในไฟล์");
      var fallbackSheet = sheets[0];
      sheets.forEach(function (s) { if (s.rows.length > fallbackSheet.rows.length) fallbackSheet = s; });
      meta.sheetName = fallbackSheet.name;
      log("gemini", "หัวตารางไม่ชัด — กำลังให้ Gemini ช่วยจัดfieldจากข้อความในเครื่อง…");
      var resText = await runGeminiForRecords(opts, { fileName: fileName, kind: kind, extractedText: extracted, log: log });
      meta.parsedBy = "gemini";
      meta.model = resText.model;
      meta.attempts = resText.attempts;
      meta.truncated = resText.truncated;
      meta.notes.push("หัวตารางไม่ชัด — ส่งเฉพาะข้อความตาราง (" + extracted.length.toLocaleString("en-US") + " ตัวอักษร) ให้ Gemini ช่วยจัดfield ไม่ได้ส่งไฟล์ต้นฉบับ");
      if (resText.truncated) meta.notes.push("ตัดไว้ที่ " + GEMINI_MAX_ROWS + " รายการแรก (หากต้องการมากกว่า ให้ใช้ไฟล์ Excel/CSV หรือแบ่งไฟล์)");
      return { records: resText.records, meta: meta };
    }

    /* ---------- Word .docx ---------- */
    if (kind === "docx") {
      log("parse", "กำลังอ่านไฟล์ Word ในเครื่อง…");
      var html = await parseDocxHtml(buffer, opts.mammoth || (typeof mammoth !== "undefined" ? mammoth : null));
      var DOMParserImpl = opts.DOMParserImpl || (typeof DOMParser !== "undefined" ? DOMParser : null);
      var md = extractDocxContent(html, DOMParserImpl);
      // 1) ถ้าใน Word มีตารางที่ map คอลัมน์ได้ → ใช้ในเครื่องเลย
      var docSheets = md.tables.map(function (rows, i) { return { name: "ตารางที่ " + (i + 1), rows: rows }; });
      var localDoc = pickLocalTable(docSheets, MAX_ROWS);
      if (localDoc) {
        meta.parsedBy = "local"; meta.sheetName = localDoc.sheetName; meta.truncated = localDoc.truncated;
        meta.notes.push("ประมวลผลในเครื่อง (ไม่ส่งไฟล์/ข้อมูลออก) · อ่านจาก " + localDoc.sheetName + " ใน Word");
        if (localDoc.truncated) meta.notes.push("พบมากกว่า " + MAX_ROWS + " รายการ — นำเข้า " + MAX_ROWS + " รายการแรก");
        return { records: localDoc.records, meta: meta };
      }
      // 2) ไม่มีตารางที่ชัด → ส่งข้อความที่สกัดแล้วให้ Gemini
      if (opts.allowGemini === false) {
        var geDoc = makeError("gemini_required", "ไฟล์ Word นี้ไม่มีตารางหัวคอลัมน์ที่อ่านอัตโนมัติได้ — ต้องให้ Gemini ช่วยสกัดจากข้อความ");
        geDoc.meta = { mode: "text", kind: "docx" };
        throw geDoc;
      }
      if (!apiKey) throw makeError("no_key", "ไฟล์ Word นี้ไม่มีตารางหัวคอลัมน์ที่อ่านอัตโนมัติได้ (ต้องมีคอลัมน์ ชื่อผู้รับ + รหัสไปรษณีย์ หรือ ที่อยู่) — ตั้งค่า Gemini API Key ในหน้า Setting → Gemini API หรือดาวน์โหลดไฟล์ต้นแบบ (CSV) แล้วใส่รายชื่อแทน");
      var docText = String(md.text || "").trim();
      if (!docText) throw makeError("empty", "ไม่พบข้อความที่อ่านได้จากไฟล์ Word นี้");
      if (docText.length > LIMITS.textChars) docText = docText.slice(0, LIMITS.textChars) + "\n… (ตัดข้อความส่วนที่เกิน)";
      log("gemini", "กำลังให้ Gemini ช่วยสกัดข้อมูลผู้รับจากข้อความใน Word…");
      var resDoc = await runGeminiForRecords(opts, { fileName: fileName, kind: "docx", extractedText: docText, log: log });
      meta.parsedBy = "gemini"; meta.model = resDoc.model; meta.attempts = resDoc.attempts; meta.truncated = resDoc.truncated;
      meta.notes.push("ส่งเฉพาะข้อความที่สกัดจาก Word (" + docText.length.toLocaleString("en-US") + " ตัวอักษร) ให้ Gemini — ไม่ได้ส่งไฟล์ต้นฉบับ");
      if (resDoc.truncated) meta.notes.push("ตัดไว้ที่ " + GEMINI_MAX_ROWS + " รายการแรก (หากต้องการมากกว่า ให้ใช้ไฟล์ Excel/CSV หรือแบ่งไฟล์)");
      return { records: resDoc.records, meta: meta };
    }

    /* ---------- Image / PDF → Gemini vision ---------- */
    if (kind === "image" || kind === "pdf") {
      if (opts.allowGemini === false) {
        var geFile = makeError("gemini_required", "ไฟล์รูปภาพ/PDF ต้องให้ Gemini อ่าน");
        geFile.meta = { mode: "file", kind: kind };
        throw geFile;
      }
      if (!apiKey) throw makeError("no_key", "ไฟล์รูปภาพ/PDF ต้องใช้ Gemini API Key — ตั้งค่าในหน้า Setting → Gemini API หรือใส่คีย์ในช่อง Gemini API Key แล้วเลือกไฟล์อีกครั้ง");
      log("gemini", kind === "pdf" ? "กำลังส่ง PDF ให้ Gemini อ่าน (ใช้ได้กับ PDF สแกน/ตัวหนังสือเล็ก)…" : "กำลังส่งรูปภาพให้ Gemini อ่าน…");
      var parts = buildGeminiParts({ kind: kind, fileName: fileName, mimeType: opts.mimeType || imageMime(fileName, opts.mimeType), buffer: buffer });
      var res = await runGeminiForRecords(opts, { parts: parts, log: log });
      meta.parsedBy = "gemini"; meta.model = res.model; meta.attempts = res.attempts; meta.truncated = res.truncated;
      meta.notes.push("ส่งไฟล์ให้ Gemini อ่านและสกัดข้อมูล (ไฟล์ไม่ได้ถูกเก็บไว้ในระบบ)");
      if (res.truncated) meta.notes.push("ตัดไว้ที่ " + GEMINI_MAX_ROWS + " รายการแรก (หากต้องการมากกว่า ให้ใช้ไฟล์ Excel/CSV หรือแบ่งไฟล์)");
      return { records: res.records, meta: meta };
    }

    throw makeError("unsupported", "ยังไม่รองรับไฟล์ประเภทนี้");
  }

  async function runGeminiForRecords(opts, payload) {
    var overflow = false;
    var validate = function (data) {
      var all = normalizeGeminiResponse(data);
      if (all.length > GEMINI_MAX_ROWS) { overflow = true; all = all.slice(0, GEMINI_MAX_ROWS); }
      return all;
    };
    var parts = payload.parts || buildGeminiParts({ kind: payload.kind, fileName: payload.fileName, extractedText: payload.extractedText });
    var result = await callGeminiJson({
      apiKey: opts.apiKey, parts: parts, validate: validate,
      fetchImpl: opts.fetchImpl, labelsCore: opts.labelsCore, signal: opts.signal,
      models: opts.models, timeoutMs: opts.timeoutMs, onAttempt: opts.onAttempt
    });
    if (!result.ok) {
      var e = result.error || { kind: "api_error", message: "เรียก Gemini ไม่สำเร็จ" };
      throw makeError(e.kind || "api_error", e.message || "เรียก Gemini ไม่สำเร็จ");
    }
    return { records: result.data, model: result.model, attempts: result.attempts, truncated: overflow };
  }

  return {
    MAX_ROWS: MAX_ROWS,
    GEMINI_MAX_ROWS: GEMINI_MAX_ROWS,
    LIMITS: LIMITS,
    DEFAULT_MODELS: DEFAULT_MODELS.slice(),
    detectKind: detectKind,
    imageMime: imageMime,
    cleanCell: cleanCell,
    cleanRows: cleanRows,
    decodeCsvBuffer: decodeCsvBuffer,
    detectDelimiter: detectDelimiter,
    parseDelimited: parseDelimited,
    parseCsvText: parseCsvText,
    parseWorkbookBuffer: parseWorkbookBuffer,
    extractDocxContent: extractDocxContent,
    analyzeHeaderRow: analyzeHeaderRow,
    detectHeaderMapping: detectHeaderMapping,
    recordsFromTable: recordsFromTable,
    pickLocalTable: pickLocalTable,
    normalizePostcode: normalizePostcode,
    extractLastPostcode: extractLastPostcode,
    buildPrompt: buildPrompt,
    buildGeminiParts: buildGeminiParts,
    arrayBufferToBase64: arrayBufferToBase64,
    getModelOrder: getModelOrder,
    parseJsonLoose: parseJsonLoose,
    normalizeGeminiResponse: normalizeGeminiResponse,
    callGeminiJson: callGeminiJson,
    describeImportError: describeImportError,
    validateFields: validateFields,
    prepareRecords: prepareRecords,
    revalidatePreviewRecord: revalidatePreviewRecord,
    setPreviewSelected: setPreviewSelected,
    getImportableRecords: getImportableRecords,
    TEMPLATE_FILENAME: TEMPLATE_FILENAME,
    buildTemplateCsv: buildTemplateCsv,
    analyzeSource: analyzeSource
  };
});
