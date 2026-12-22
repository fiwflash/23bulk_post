/* ============================================================================
 * 23BULK POST — หน้ารายการใบฝากรวม (ดัดแปลงจากหน้ารับฝากจำนวนมากของ CA POST)
 * ----------------------------------------------------------------------------
 * โมดูลนี้ผูกกับ bulk-post.js ผ่าน ctx ที่ส่งเข้ามาตอน mount:
 *   { getSettings(), getGeminiKey(), confirmBulk(confirm), toast(msg, tone),
 *     isActive(), getBulkDraft(), saveBulkDraft(draft, keepalive), handleEscape() }
 * ใช้ window.CA_DATA / CAPricing / CABarcode / CAZipcode / CA_ZIPCODE_DB
 * ========================================================================== */
(function () {
  "use strict";

  var B = window.CABarcode;
  var P = window.CAPricing;
  var SF = window.CAShopFee || null; // ตรรกะค่าบริการร้านตามขั้นน้ำหนัก (ใช้ร่วมกับ app.js)
  var engine = null;
  var originGroup = null;
  var originInfo = { postcode: "_____", label: "" };
  // แคชผลคำนวณ/ตรวจบาร์โค้ดของหน้ารับฝากจำนวนมาก — เคลียร์ทุกครั้งที่โหลด engine ใหม่/เปลี่ยนตัวเลือกค่าบริการ
  var barcodeEvalCache = {};
  var compactCache = {}; // แคชผล compactBarcode(raw) — ข้อความบาร์โค้ดเดิมถูกเรียกซ้ำหลายรอบต่อการวิเคราะห์ 1 ครั้ง
  var bulkAnalysisCache = null; // { bulk, analysis } ผล analyzeBulk ล่าสุด — ใช้ซ้ำตอน scroll (ข้อมูลไม่เปลี่ยน), ล้างเมื่อแก้ข้อมูล
  var rowFeeCache = {};
  var areaCache = {};
  var bulkCellCache = {};
  var bulkRowRenderKey = {};
  var bulkRefreshTimer = null;
  // True virtual scroll: เรนเดอร์เฉพาะแถวที่มองเห็น (+ เผื่อบน/ล่าง) ในตารางเดียว ไม่แบ่งหน้า
  // — เลื่อนดูได้ตลอดทั้งตาราง และลากเลือกหลายช่องข้ามแถว/ข้ามหน้าจอได้เพราะการเลือกอิง rowId ใน state
  var BULK_ROW_H = 52;       // ความสูงแถวเริ่มต้น (px) — ต้องตรงกับ CSS --bulk-row-h (วัดจริงซ้ำหลังเรนเดอร์แรก)
  var BULK_OVERSCAN = 8;     // จำนวนแถวที่เรนเดอร์เผื่อเหนือ/ใต้พื้นที่มองเห็น
  var BULK_HEADER_H = 86;    // ความสูงหัวตาราง sticky (แถบตัวอักษร 24 + หัวคอลัมน์ 62) — สำรองถ้ายังวัดไม่ได้
  var bulkRowHeight = BULK_ROW_H;
  var bulkWindow = { start: -1, end: -1, pinnedIndex: -1 };
  var bulkScrollRaf = null;
  var bulkPagerCache = "";
  var bulkLastDataCount = null;

  var rootEl = null;
  var ctx = null;
  var mounted = false;
  var bulkState = null;
  var bulkLeaveDialog = null;
  var bulkConfirmDialog = null;
  var bulkImportDialog = null;
  var bulkClearDialog = null;
  var bulkHelpDialog = null;
  var leaveReturnFocus = null;
  var confirmCtx = null;
  var confirmReturnFocus = null;
  var clearCtx = null;
  var clearReturnFocus = null;
  var bulkAttentionTimer = null;
  var clocks = [];
  var rowSeq = 0;
  // ร่างหน้ารับฝากจำนวนมาก (bulk draft): debounce บันทึกลง data/bulk-draft.json กันข้อมูลหายเมื่อเบราว์เซอร์แครช/ปิดหน้าต่าง
  var bulkDraftTimer = null;
  var bulkDraftDirty = false;
  var bulkDraftLastSaved = "";

  var BUFFER_BLANKS = 4;
  var DEFAULT_AR = "NONE";

  var AR_OPTIONS = {
    NONE: { full: "ไม่ใช้ AR", short: "ไม่ใช้ AR" },
    EMS: { full: "AR EMS (+฿12)", short: "AR EMS" },
    STANDARD: { full: "AR ธรรมดา (+฿3)", short: "AR ธรรมดา" },
    TRACKING: { full: "AR tracking (+฿8)", short: "AR tracking" }
  };
  var SERVICE_META = {
    EMS: { svc: "EMS", short: "EMS", title: "EMS ในประเทศ", billTitle: "EMS ในประเทศ", tone: "ems", ar: ["EMS"] },
    ECOPOST: { svc: "ECOPOST", short: "eCo-Post", title: "eCo-Post", billTitle: "eCo-Post", tone: "eco", ar: ["STANDARD", "TRACKING"] },
    PARCEL: { svc: "PARCEL", short: "Parcel", title: "พัสดุไปรษณีย์ (Parcel)", billTitle: "พัสดุไปรษณีย์ (Parcel)", tone: "parcel", ar: ["STANDARD", "TRACKING"] },
    REGISTERED_MAIL: { svc: "REGISTERED_MAIL", short: "ลงทะเบียน", title: "จดหมายลงทะเบียนในประเทศ (ซอง)", billTitle: "จดหมายลงทะเบียนในประเทศ", tone: "reg", ar: ["STANDARD", "TRACKING"] }
  };
  var FIELD_META = {
    name: { letter: "B", label: "ชื่อ – นามสกุล", short: "ชื่อ – นามสกุล" },
    postcode: { letter: "C", label: "รหัสไปรษณีย์ปลายทาง", short: "รหัสไปรษณีย์" },
    barcode: { letter: "D", label: "บาร์โค้ด", short: "บาร์โค้ด" },
    weight: { letter: "E", label: "น้ำหนัก (กรัม)", short: "น้ำหนัก" },
    ar: { letter: "G", label: "AR แบบไหน", short: "AR" }
  };
  var FAIL_MSG = {
    postcode: "ไม่มีรหัสไปรษณีย์ด้านบนให้อ้างอิง — กรุณากรอกเอง",
    barcode: "ไม่มีบาร์โค้ดด้านบนให้รันต่อ — กรุณากรอกบาร์โค้ดเอง",
    weight: "ไม่มีน้ำหนักด้านบนให้อ้างอิง — กรุณากรอกเอง",
    ar: "ยังไม่ได้เลือก AR และไม่มีค่าด้านบนให้อ้างอิง"
  };
  var THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  var FIELDS = ["name", "postcode", "barcode", "weight", "ar"];
  var IMPORT_FIELDS = ["postcode", "barcode", "weight", "ar"];
  var DIFF_FIELDS = ["postcode", "barcode", "weight", "ar", "arTracking"];
  var AUTO_CLEAR_FIELDS = ["postcode", "barcode", "weight", "ar", "arTracking"];

  /* ---------------------------------------------------------------------- *
   * Helpers
   * ---------------------------------------------------------------------- */
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function icon(name, cls) {
    return '<svg class="icon' + (cls ? " " + cls : "") + '" aria-hidden="true" focusable="false"><use href="#' + name + '"></use></svg>';
  }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function baht(satang) { return P.formatBaht(satang); }
  function formatTime(d) { return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + " น."; }
  function formatDateShort(d) { return d.getDate() + " " + THAI_MONTHS[d.getMonth()] + " " + (d.getFullYear() + 543); }
  function clockHtml() {
    var d = new Date();
    return "<span>" + formatDateShort(d) + '</span><span class="clock-sep">·</span><span>' + formatTime(d) + "</span>";
  }
  function formatGramNumber(n) {
    var num = Number(n) || 0;
    if (Math.abs(num - Math.round(num)) < 1e-9) return Math.round(num).toLocaleString("en-US");
    return num.toLocaleString("en-US", { maximumFractionDigits: 3 });
  }
  function compactBarcode(raw) {
    var key = raw == null ? "" : String(raw);
    if (Object.prototype.hasOwnProperty.call(compactCache, key)) return compactCache[key];
    var out = B.toEnglishUpper(key).replace(/[^A-Z0-9]/g, "");
    compactCache[key] = out;
    return out;
  }
  function formatBarcode(raw) {
    var compact = compactBarcode(raw);
    if (!compact) return "";
    return /^[A-Z]{2}\d{9}TH$/.test(compact) ? B.formatTrackingCode(compact) : B.toEnglishUpper(raw).trim();
  }
  function renderKeys(combo) {
    return String(combo).split("+").map(function (k) { return "<kbd>" + esc(k) + "</kbd>"; }).join('<span class="kplus">+</span>');
  }
  function isBulkActive() { return !!(mounted && ctx && ctx.isActive && ctx.isActive()); }
  function toast(message, tone) { if (ctx && ctx.toast) ctx.toast(message, tone || "success"); }
  function byId(id) { return document.getElementById(id); }

  function refreshEngine() {
    engine = P.createPricing(window.CA_DATA);
    barcodeEvalCache = {};
    compactCache = {};
    bulkAnalysisCache = null;
    rowFeeCache = {};
    areaCache = {};
    var settings = (ctx && ctx.getSettings && ctx.getSettings()) || {};
    var origin = settings.origin || { postcode: "", areaGroupId: null };
    originGroup = engine.resolveOriginGroup(origin);
    originInfo = { postcode: origin.postcode || "_____", label: engine.describeOrigin(origin) || "" };
  }
  // ข้อความในปุ่มต้นทาง: "ต้นทาง <รหัส>" แล้วต่อ " · <ชื่อพื้นที่>" เฉพาะพื้นที่พิเศษ (พื้นที่ปกติ label ว่าง = ไม่แสดงต่อท้าย)
  function originChipTextHtml() {
    return "ต้นทาง <b>" + esc(originInfo.postcode) + "</b>" + (originInfo.label ? " · " + esc(originInfo.label) : "");
  }
  function areaForPostcode(pc) {
    var k = String(pc == null ? "" : pc);
    if (!Object.prototype.hasOwnProperty.call(areaCache, k)) areaCache[k] = engine.getArea(k);
    return areaCache[k];
  }

  /* ---------------------------------------------------------------------- *
   * Data model
   * ---------------------------------------------------------------------- */
  function cloneCell(c) {
    return {
      v: c.v, auto: c.auto, fromRowId: c.fromRowId, fromBarcode: c.fromBarcode,
      fromSeed: c.fromSeed, failed: c.failed, touched: c.touched,
      failCode: c.failCode || "", failRowNo: c.failRowNo || null, wantCode: c.wantCode || ""
    };
  }
  function cloneRow(r) {
    return {
      id: r.id,
      cells: {
        name: cloneCell(r.cells.name), postcode: cloneCell(r.cells.postcode), barcode: cloneCell(r.cells.barcode),
        weight: cloneCell(r.cells.weight), ar: cloneCell(r.cells.ar), arTracking: cloneCell(r.cells.arTracking || makeCell(""))
      }
    };
  }
  function cloneRows(rows) { return rows.map(cloneRow); }
  function makeCell(v, auto) {
    return {
      v: v == null ? "" : String(v), auto: !!auto,
      fromRowId: null, fromBarcode: null, fromSeed: false,
      failed: false, touched: false,
      failCode: "", failRowNo: null, wantCode: ""
    };
  }
  function makeRow(init) {
    init = init || {};
    rowSeq += 1;
    return {
      id: "br" + rowSeq,
      cells: {
        name: makeCell(init.name || ""), postcode: makeCell(init.postcode || ""),
        barcode: makeCell(init.barcode ? B.toEnglishUpper(init.barcode).trim() : ""),
        weight: makeCell(init.weight || ""), ar: makeCell(init.ar || ""), arTracking: makeCell(init.arTracking || "")
      }
    };
  }
  function makeBlankRows(n) { var a = []; for (var i = 0; i < n; i++) a.push(makeRow()); return a; }
  function createBulkState(rows, hasFilled) {
    return { rows: rows, hasFilled: !!hasFilled, flash: {} };
  }
  function ensureBulkState() {
    if (!bulkState) bulkState = createBulkState(makeBlankRows(BUFFER_BLANKS), false);
    return bulkState;
  }

  /* ---------------------------------------------------------------------- *
   * Bulk draft persistence (ctx.getBulkDraft / ctx.saveBulkDraft → data/bulk-draft.json)
   *   - เก็บเฉพาะแถวที่มีข้อมูล (values + auto flag) — รูปแบบคงที่ { version:1, rows:[{ cells:{field:{v,auto}} }] }
   *   - debounce 500ms · flush ตอนซ่อนแท็บ/ออกจากหน้า (keepalive) · ล้างเมื่อเพิ่มเข้าบิลสำเร็จ/ล้างตาราง/กดออกจากหน้า
   * ---------------------------------------------------------------------- */
  var BULK_DRAFT_FIELDS = ["name", "postcode", "barcode", "weight", "ar", "arTracking"];
  function serializeBulkDraft() {
    var b = ensureBulkState();
    var rows = [];
    b.rows.forEach(function (r) {
      if (!rowHasAnything(r)) return;
      var cells = {};
      BULK_DRAFT_FIELDS.forEach(function (f) {
        var c = r.cells[f] || makeCell("");
        cells[f] = { v: String(c.v == null ? "" : c.v), auto: c.auto === true };
      });
      rows.push({ cells: cells });
    });
    return { version: 1, rows: rows };
  }
  function restoreBulkDraft(draft) {
    if (!draft || typeof draft !== "object" || !Array.isArray(draft.rows) || !draft.rows.length) return null;
    var rows = [];
    draft.rows.slice(0, 5000).forEach(function (row) {
      if (!row || typeof row !== "object" || !row.cells || typeof row.cells !== "object") return;
      var r = makeRow({});
      BULK_DRAFT_FIELDS.forEach(function (f) {
        var c = row.cells[f];
        if (!c || typeof c !== "object") return;
        r.cells[f].v = String(c.v == null ? "" : c.v).slice(0, 500);
        r.cells[f].auto = c.auto === true;
      });
      if (rowHasAnything(r)) rows.push(r);
    });
    return rows.length ? rows : null;
  }
  function flushBulkDraft(keepalive) {
    if (!ctx || typeof ctx.saveBulkDraft !== "function") return;
    if (bulkDraftTimer) { clearTimeout(bulkDraftTimer); bulkDraftTimer = null; }
    if (!bulkDraftDirty) return;
    bulkDraftDirty = false;
    var draft = serializeBulkDraft();
    var payload = draft.rows.length ? draft : null;
    var key = payload ? JSON.stringify(payload) : "null";
    if (key === bulkDraftLastSaved && keepalive !== true) return;
    bulkDraftLastSaved = key;
    ctx.saveBulkDraft(payload, keepalive === true);
  }
  function scheduleBulkDraftSave() {
    if (!mounted || !ctx || typeof ctx.saveBulkDraft !== "function") return;
    bulkDraftDirty = true;
    if (bulkDraftTimer) clearTimeout(bulkDraftTimer);
    bulkDraftTimer = setTimeout(function () { bulkDraftTimer = null; flushBulkDraft(false); }, 500);
  }
  function clearBulkDraft() {
    bulkDraftDirty = false;
    if (bulkDraftTimer) { clearTimeout(bulkDraftTimer); bulkDraftTimer = null; }
    if (ctx && typeof ctx.saveBulkDraft === "function" && bulkDraftLastSaved !== "null") {
      bulkDraftLastSaved = "null";
      ctx.saveBulkDraft(null, false);
    }
  }
  function valuesOf(row) {
    return {
      name: row.cells.name.v, postcode: row.cells.postcode.v, barcode: row.cells.barcode.v,
      weight: row.cells.weight.v, ar: row.cells.ar.v, arTracking: (row.cells.arTracking && row.cells.arTracking.v) || ""
    };
  }
  function arNeedsTracking(arType) { return arType === "EMS" || arType === "TRACKING"; }
  function rowHasAnything(row) { return FIELDS.some(function (k) { return row.cells[k].v !== ""; }); }
  function dataRowIds(rows) {
    var set = {};
    rows.forEach(function (r) { if (rowHasAnything(r)) set[r.id] = true; });
    return set;
  }
  function trailingBlankCount(rows) {
    var n = 0;
    for (var i = rows.length - 1; i >= 0 && !rowHasAnything(rows[i]); i--) n++;
    return n;
  }
  // helpers สำหรับ virtual scroll (เรขาคณิตตาราง)
  function bulkVW() { return window.CAVirtualWindow; }
  function bulkHeaderHeight(wrap) {
    if (wrap) {
      var th = wrap.querySelector("thead");
      if (th) { var h = th.getBoundingClientRect().height; if (h > 0) return h; }
    }
    return BULK_HEADER_H;
  }
  function bulkViewportHeight(wrap) {
    return wrap && wrap.clientHeight > 0 ? wrap.clientHeight : 480;
  }
  function bulkPinnedActiveIndex() {
    var ae = document.activeElement;
    if (!ae || !ae.closest || !ae.closest("#bulkBody")) return -1;
    var tr = ae.closest("tr[data-row-id]");
    return tr ? rowIndexById(tr.getAttribute("data-row-id")) : -1;
  }
  function planBulkWindow(wrap, totalRows, scrollTop, current, pinnedIndex) {
    return bulkVW().computeWindow({
      total: totalRows, scrollTop: scrollTop, viewH: bulkViewportHeight(wrap), rowH: bulkRowHeight,
      overscan: BULK_OVERSCAN, current: current, pinnedIndex: pinnedIndex
    });
  }
  function bulkRenderedIndices(win, totalRows) {
    var list = [];
    for (var i = win.start; i < win.end; i++) list.push(i);
    if (win.pinnedIndex >= 0 && (win.pinnedIndex < win.start || win.pinnedIndex >= win.end) && win.pinnedIndex < totalRows) list.push(win.pinnedIndex);
    list.sort(function (a, b) { return a - b; });
    return list;
  }
  function resetBulkVirtualState() {
    bulkWindow = { start: -1, end: -1, pinnedIndex: -1 };
    bulkPagerCache = "";
  }
  function ensureBufferRows(bulk) {
    var rows = bulk.rows;
    var blanks = trailingBlankCount(rows);
    var ae = document.activeElement;
    var activeRowId = ae && ae.getAttribute && ae.closest && ae.closest("#bulkBody") ? ae.getAttribute("data-row-id") : null;
    while (blanks > BUFFER_BLANKS) {
      var last = rows[rows.length - 1];
      if (activeRowId && last && last.id === activeRowId) break;
      rows.pop(); blanks--;
    }
    while (blanks < BUFFER_BLANKS) { rows.push(makeRow()); blanks++; }
  }
  function findRowById(id) {
    var rows = ensureBulkState().rows;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i];
    return null;
  }
  function rowIndexById(id) {
    var rows = ensureBulkState().rows;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return i;
    return -1;
  }
  function rowNoById(rowId) { var i = rowIndexById(rowId); return i === -1 ? null : i + 1; }

  /* ---------------------------------------------------------------------- *
   * Pricing helpers
   * ---------------------------------------------------------------------- */
  function parseWeight(raw) {
    if (raw == null) return NaN;
    var s = String(raw).replace(/,/g, "").trim();
    if (s === "") return NaN;
    var n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }
  // จำแนกบริการด้วยกฎกลางของแอป (Setting → การจำแนกบาร์โค้ด) — รองรับเฉพาะบริการที่หน้ารับฝากจำนวนมากคิดราคาได้
  function barcodeRouteService(parsed) {
    var supported = ["EMS", "ECOPOST", "PARCEL", "REGISTERED_MAIL"];
    if (typeof B.routeBarcode === "function") {
      var rules = null;
      try {
        var settings = ctx && ctx.getSettings ? ctx.getSettings() : null;
        if (settings && settings.barcodeRules) rules = settings.barcodeRules;
      } catch (e0) { rules = null; }
      if (!rules) { try { rules = B.defaultBarcodeRules ? B.defaultBarcodeRules() : null; } catch (e1) { rules = null; } }
      var rt = null;
      try { rt = B.routeBarcode(parsed, rules); } catch (e2) { rt = null; }
      if (rt) {
        if (rt.type === "service" && supported.indexOf(rt.svc) !== -1) return { svc: rt.svc };
        if (rt.type === "choose" && Array.isArray(rt.candidates)) {
          for (var i = 0; i < rt.candidates.length; i++) if (supported.indexOf(rt.candidates[i]) !== -1) return { svc: rt.candidates[i] };
        }
        return { svc: null, note: rt.type === "reject" ? (rt.note || "") : "" };
      }
    }
    if (parsed.kind === "ems") return { svc: "EMS" };
    if (parsed.kind === "service" && parsed.svc && supported.indexOf(parsed.svc) !== -1) return { svc: parsed.svc };
    return { svc: null };
  }
  function evaluateBarcode(raw) {
    var compact = compactBarcode(raw);
    if (Object.prototype.hasOwnProperty.call(barcodeEvalCache, compact)) return barcodeEvalCache[compact];
    var parsed = B.parseBarcode(compact);
    var out;
    if (!parsed.ok) out = { ok: false, field: "barcode", error: "บาร์โค้ดไม่ถูกต้อง — ต้องเป็น 13 หลักแบบ UPU S10 เช่น PD 3100 1094 1 TH" };
    else {
      var route = barcodeRouteService(parsed);
      out = route.svc
        ? { ok: true, svc: route.svc, parsed: parsed, checkDigitValid: parsed.checkDigitValid }
        : { ok: false, field: "barcode", error: route.note || "ยังไม่รองรับบาร์โค้ดหมวดนี้ในตารางรับฝากจำนวนมาก (รองรับ E / R / O / P)" };
    }
    barcodeEvalCache[compact] = out;
    return out;
  }
  function nextBarcodeFrom(sourceRaw) {
    var src = evaluateBarcode(sourceRaw);
    if (!src.ok) return "";
    var next = B.nextS10Tracking(src.parsed.code);
    return next ? B.formatTrackingCode(next) : "";
  }
  function makeS10Code(prefix, serialNumber) {
    if (!/^[A-Z]{2}$/.test(prefix || "")) return "";
    if (!Number.isInteger(serialNumber) || serialNumber < 0 || serialNumber > 99999999) return "";
    var serial8 = String(serialNumber).padStart(8, "0");
    var check = B.s10CheckDigit(serial8);
    if (check === null) return "";
    return prefix + serial8 + String(check) + "TH";
  }
  function barcodeOrderOf(raw) {
    var ev = evaluateBarcode(raw);
    if (!ev.ok) return null;
    var compact = compactBarcode(raw);
    if (!/^[A-Z]{2}\d{9}TH$/.test(compact)) return null;
    return { prefix: compact.slice(0, 2), serial: Number(compact.slice(2, 10)) };
  }
  function postcodeProblem(raw) {
    var pc = String(raw || "").trim();
    if (!/^\d{5}$/.test(pc)) return "รหัสไปรษณีย์ต้องเป็นเลข 5 หลัก";
    var area = areaForPostcode(pc);
    if (area.kind === "partial") return "รหัสนี้มีพื้นที่ย่อย (เกาะ/พื้นที่พิเศษ) — ต้องเลือกพื้นที่ก่อนคิดราคา";
    return null;
  }
  /* ---------------------------------------------------------------------- *
   * ตัวเลือกองค์ประกอบค่าบริการที่คิดอัตโนมัติ: ไปรษณีย์ / เชื้อเพลิง (ถ้าตั้งแยกแสดง) / ค่าบริการร้านค้า
   * ---------------------------------------------------------------------- */
  var feeFlags = { postal: true, fuel: true, shop: true };
  function feeFuelConfig() {
    var data = window.CA_DATA || {};
    var cfg = (data.surcharges && data.surcharges.fuel) || {};
    var enabled = cfg.enabled !== false;
    var merged = cfg.mergeIntoPostage === true;
    var amountBaht = Number(cfg.amountBaht);
    if (!Number.isFinite(amountBaht) || amountBaht < 0) amountBaht = 0;
    return { enabled: enabled, merged: merged, label: String(cfg.label || "ค่าเชื้อเพลิง"), amountBaht: amountBaht, separateAvailable: enabled && !merged && amountBaht > 0 };
  }
  function feeShopSettings() {
    var s = null;
    try { s = ctx && ctx.getSettings ? (ctx.getSettings() || {}) : null; } catch (e) { s = null; }
    return s && s.priceTables ? s.priceTables : null;
  }
  // เลือกค่าบริการร้าน (สตางค์) ตามขั้นน้ำหนัก: แถวแรกที่ weight <= maxG · เกินแถวสุดท้ายใช้แถวสุดท้าย · ไม่มีน้ำหนักใช้แถวแรก
  function feeShopPickByWeight(rows, weightG, feeField) {
    if (SF) return SF.pickFeeSatangByWeight(rows, weightG, feeField || "shopFeeBaht");
    if (!rows || !rows.length) return 0;
    var sorted = rows.slice().sort(function (a, b) { return Number(a.maxG) - Number(b.maxG); });
    var w = Number(weightG), hit;
    if (Number.isFinite(w) && w > 0) {
      hit = null;
      for (var i = 0; i < sorted.length; i++) { if (w <= Number(sorted[i].maxG)) { hit = sorted[i]; break; } }
      hit = hit || sorted[sorted.length - 1];
    } else hit = sorted[0];
    var raw = hit ? (hit[feeField] !== undefined ? hit[feeField] : hit.shopFee) : 0;
    var n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
  }
  // ค่าบริการร้านแยกตามตารางบริการ (EMS/eCo-Post = คอลัมน์ท้ายขั้นบันได · Parcel/ลงทะเบียน = shopFeeTiers)
  // ใช้ CAShopFee ร่วมกับ app.js (fallback ด้านล่างเผื่อโหลดไฟล์เดี่ยว)
  function feeShopForWeight(service, weightG) {
    var pt = feeShopSettings();
    if (SF) return SF.feeSatangForService(pt, window.CA_DATA && window.CA_DATA.services, service, weightG);
    if (pt) {
      if (service === "EMS" || service === "ECOPOST") {
        var tbl = pt[service];
        return feeShopPickByWeight(tbl && Array.isArray(tbl.brackets) ? tbl.brackets : [], weightG, "shopFeeBaht");
      }
      if (service === "PARCEL" || service === "REGISTERED_MAIL" || service === "ORDINARY_MAIL") {
        var t = pt[service];
        return feeShopPickByWeight(t && Array.isArray(t.shopFeeTiers) ? t.shopFeeTiers : [], weightG, "shopFeeBaht");
      }
      return 0;
    }
    var svc = (window.CA_DATA && window.CA_DATA.services && window.CA_DATA.services[service]) || null;
    if (!svc) return 0;
    if (service === "EMS" || service === "ECOPOST") return feeShopPickByWeight(svc.brackets || [], weightG, "shopFeeBaht");
    return feeShopPickByWeight(svc.shopFeeTiers || [], weightG, "shopFeeBaht");
  }
  function feeNumShort(n) { return String(Math.round(Number(n) * 100) / 100); }

  function computeRowFee(row) {
    var v = valuesOf(row);
    var key = v.postcode + "\u001f" + v.barcode + "\u001f" + v.weight + "\u001f" + v.ar;
    if (Object.prototype.hasOwnProperty.call(rowFeeCache, key)) return rowFeeCache[key];
    var result = computeRowFeeUncached(v);
    rowFeeCache[key] = result;
    return result;
  }
  function computeRowFeeUncached(v) {
    var blanks = IMPORT_FIELDS.filter(function (k) { return v[k] === ""; });
    if (blanks.length) return { status: "pending", missing: blanks };
    var pcErr = postcodeProblem(v.postcode);
    if (pcErr) return { status: "error", field: "postcode", error: pcErr };
    var bc = evaluateBarcode(v.barcode);
    if (!bc.ok) return { status: "error", field: "barcode", error: bc.error };
    var meta = SERVICE_META[bc.svc];
    var weightG = parseWeight(v.weight);
    if (!(weightG > 0)) return { status: "error", field: "weight", error: "น้ำหนักต้องเป็นตัวเลขมากกว่า 0 กรัม" };
    var ar = v.ar;
    if (ar !== "NONE" && meta.ar.indexOf(ar) === -1) {
      return { status: "error", field: "ar", error: "AR แบบนี้ไม่รองรับกับ " + meta.short + ' — เลือกใหม่หรือ "ไม่ใช้ AR"' };
    }
    var area = areaForPostcode(v.postcode);
    if (area.kind === "partial") return { status: "error", field: "postcode", error: "รหัสนี้มีพื้นที่ย่อย (เกาะ/พื้นที่พิเศษ) — ต้องเลือกพื้นที่ก่อนคิดราคา" };
    var destGroupId = area.kind === "full" ? area.groupId : null;
    var arParam = ar === "NONE" ? "" : ar;
    var q;
    try {
      if (bc.svc === "EMS") q = engine.calcWeightService("EMS", { weightG: weightG, destGroupId: destGroupId, destPostcode: v.postcode, originGroupId: originGroup, arType: arParam });
      else if (bc.svc === "ECOPOST") q = engine.calcWeightService("ECOPOST", { weightG: weightG, destGroupId: destGroupId, destPostcode: v.postcode, originGroupId: originGroup, arType: arParam });
      else if (bc.svc === "PARCEL") q = engine.calcParcel({ weightG: weightG, arType: arParam });
      else if (bc.svc === "REGISTERED_MAIL") q = engine.calcRegisteredMail({ baseType: "ENVELOPE", weightG: weightG, arType: arParam });
      else q = { ok: false, error: "ยังไม่รองรับบริการนี้" };
    } catch (err) { q = { ok: false, error: "คิดค่าบริการไม่ได้" }; }
    if (!q || !q.ok) {
      var fld = q && q.field ? q.field : "barcode";
      if (fld !== "postcode" && fld !== "barcode" && fld !== "weight" && fld !== "ar") fld = "weight";
      return { status: "error", field: fld, error: (q && q.error) || "คิดค่าบริการไม่ได้" };
    }
    // ---- แยกองค์ประกอบค่าบริการ: ไปรษณีย์ / เชื้อเพลิง (ถ้าตั้งแยกแสดง) / ค่าบริการร้านค้า ----
    var fuelCfg = feeFuelConfig();
    var rawLines = (q.lines || []).map(function (l) { return { label: l.label, amountSatang: l.amountSatang }; });
    var fuelApplies = !!(q.fuel && q.fuel.applies && q.fuel.amountSatang > 0);
    var fuelSatang = 0;
    var postalLines = rawLines.slice();
    if (fuelCfg.separateAvailable && fuelApplies) {
      fuelSatang = q.fuel.amountSatang;
      var foundFuelLine = false, stripped = [];
      rawLines.forEach(function (l) {
        if (!foundFuelLine && l.label === fuelCfg.label && l.amountSatang === fuelSatang) { foundFuelLine = true; return; }
        stripped.push(l);
      });
      postalLines = stripped;
    }
    var postalSatang = Math.max(0, q.totalSatang - fuelSatang);
    var plSum = postalLines.reduce(function (s, l) { return s + l.amountSatang; }, 0);
    if (plSum !== postalSatang) postalLines = [{ label: "ค่าบริการไปรษณีย์", amountSatang: postalSatang }];
    var shopSatang = feeShopForWeight(bc.svc, weightG);
    var outLines = [];
    if (feeFlags.postal) postalLines.forEach(function (l) { outLines.push(l); });
    if (feeFlags.fuel && fuelCfg.separateAvailable && fuelSatang > 0) outLines.push({ label: fuelCfg.label, amountSatang: fuelSatang });
    if (feeFlags.shop && shopSatang > 0) outLines.push({ label: "ค่าบริการร้าน", amountSatang: shopSatang });
    var totalSatang = outLines.reduce(function (s, l) { return s + l.amountSatang; }, 0);
    var qOut = {};
    Object.keys(q).forEach(function (k) { qOut[k] = q[k]; });
    qOut.lines = outLines;
    qOut.totalSatang = totalSatang;
    var comp = {
      postal: feeFlags.postal ? postalSatang : 0, postalFull: postalSatang,
      fuel: (feeFlags.fuel && fuelCfg.separateAvailable && fuelSatang > 0) ? fuelSatang : 0,
      fuelFull: (fuelCfg.separateAvailable && fuelSatang > 0) ? fuelSatang : 0,
      fuelSeparate: !!(fuelCfg.separateAvailable && fuelSatang > 0),
      fuelMerged: !!(fuelCfg.enabled && fuelCfg.merged),
      fuelEnabled: fuelCfg.enabled,
      shop: feeFlags.shop ? shopSatang : 0, shopFull: shopSatang
    };
    return {
      status: "ok", satang: totalSatang, svc: bc.svc, meta: meta, quote: qOut,
      weightG: weightG, area: area, ar: ar, parsed: bc.parsed, checkDigitValid: bc.checkDigitValid,
      components: comp
    };
  }

  /* ---------------------------------------------------------------------- *
   * Fill simulation + AR pair rules + analyze
   * ---------------------------------------------------------------------- */
  // เงื่อนไขไปรษณีย์ไทย: เลขติดตามใบตอบรับ (AR tracking) ต้องต่อเนื่องเป็นคู่กับบาร์โค้ดหลักทุกบริการ
  function arRequiresConsecutivePair(arType) { return arNeedsTracking(arType); }
  function arFailMessage(at) {
    if (!at) return "สร้างเลขติดตาม AR ไม่ได้ — ตรวจสอบบาร์โค้ดหลักหรือเลขลำดับของ prefix นี้";
    var codeStr = at.wantCode ? formatBarcode(at.wantCode) : "";
    if (at.failCode === "pair-taken-main" || at.failCode === "pair-taken-ar") {
      return "เลข " + (codeStr || "ถัดไป") + " ต้องเป็นเลขติดตาม AR คู่กับบาร์โค้ดหลัก (ต่อเนื่องกัน 1 ลำดับ) แต่ถูกใช้เป็น" +
        (at.failCode === "pair-taken-main" ? "บาร์โค้ดหลัก" : "เลขติดตาม AR") +
        (at.failRowNo ? "ของแถว " + at.failRowNo : "ของอีกแถว") +
        " — แก้บาร์โค้ดหลักให้ตรงชุดคู่ AR หรือเปลี่ยน AR ของแถวนี้";
    }
    if (at.failCode === "pair-overflow") return "สร้างเลขติดตาม AR คู่กับบาร์โค้ดหลักไม่ได้ — เลขลำดับของ prefix นี้เต็มแล้ว";
    return "สร้างเลขติดตาม AR ไม่ได้ — ตรวจสอบบาร์โค้ดหลักหรือเลขลำดับของ prefix นี้";
  }

  function simulateFill(rows) {
    var dataIds = dataRowIds(rows);
    var simRows = cloneRows(rows);
    var lastManual = { postcode: null, weight: null, ar: null };
    var prevBc = null;
    var failed = 0;

    simRows.forEach(function (row) {
      if (!dataIds[row.id]) return;
      AUTO_CLEAR_FIELDS.forEach(function (k) {
        var c = row.cells[k];
        if (!c) return;
        if (c.auto) { c.v = ""; c.auto = false; c.fromRowId = null; c.fromBarcode = null; c.fromSeed = false; }
        c.failed = false;
        if (k === "arTracking") { c.failCode = ""; c.failRowNo = null; c.wantCode = ""; }
      });
    });
    simRows.forEach(function (row) {
      if (!dataIds[row.id]) return;
      ["postcode", "weight", "ar"].forEach(function (k) {
        var c = row.cells[k];
        if (c.v !== "") lastManual[k] = { v: c.v, rowId: row.id };
        else if (lastManual[k]) { c.v = lastManual[k].v; c.auto = true; c.fromRowId = lastManual[k].rowId; }
        else if (k === "ar") { c.v = "NONE"; c.auto = true; c.fromRowId = null; }
        else { c.failed = true; failed += 1; }
      });
    });

    var reserved = {};
    function reserveSerial(prefix, serial) {
      if (!prefix || !Number.isInteger(serial) || serial < 0 || serial > 99999999) return;
      if (!reserved[prefix]) reserved[prefix] = {};
      reserved[prefix][serial] = true;
    }
    function isReservedSerial(prefix, serial) { return !!(reserved[prefix] && reserved[prefix][serial]); }
    simRows.forEach(function (row) {
      if (!dataIds[row.id]) return;
      var raw = row.cells.barcode.v;
      if (raw === "") return;
      var ord = barcodeOrderOf(raw);
      if (!ord) return;
      reserveSerial(ord.prefix, ord.serial);
      if (arRequiresConsecutivePair(row.cells.ar.v)) reserveSerial(ord.prefix, ord.serial + 1);
    });

    simRows.forEach(function (row) {
      if (!dataIds[row.id]) return;
      var bc = row.cells.barcode;
      if (bc.v !== "") { prevBc = { code: compactBarcode(bc.v), rowId: row.id }; return; }
      var source = prevBc || { code: "", rowId: null };
      var srcOrd = source.code ? barcodeOrderOf(source.code) : null;
      var assigned = "";
      if (srcOrd) {
        var prefix = srcOrd.prefix;
        var serial = srcOrd.serial + 1;
        while (serial <= 99999999) {
          if (isReservedSerial(prefix, serial)) { serial++; continue; }
          var candCode = makeS10Code(prefix, serial);
          if (!candCode) break;
          var candPaired = arRequiresConsecutivePair(row.cells.ar.v);
          if (candPaired) {
            if (serial + 1 > 99999999) break;
            if (isReservedSerial(prefix, serial + 1)) { serial++; continue; }
          }
          reserveSerial(prefix, serial);
          if (candPaired) reserveSerial(prefix, serial + 1);
          assigned = B.formatTrackingCode(candCode);
          break;
        }
      }
      if (assigned) {
        bc.v = assigned; bc.auto = true;
        bc.fromBarcode = source.code; bc.fromRowId = source.rowId; bc.fromSeed = false;
        prevBc = { code: compactBarcode(assigned), rowId: row.id };
      } else {
        bc.failed = true; failed += 1;
        prevBc = source.code ? { code: source.code, rowId: source.rowId } : null;
      }
    });

    var mainOwner = {};
    simRows.forEach(function (row, idx) {
      if (!dataIds[row.id]) return;
      var compact = compactBarcode(row.cells.barcode.v);
      if (!compact) return;
      var ev = evaluateBarcode(row.cells.barcode.v);
      if (!ev || !ev.ok) return;
      if (!mainOwner[compact]) mainOwner[compact] = { rowId: row.id, idx: idx };
    });
    var arOwner = {};
    var arFailed = 0;
    simRows.forEach(function (row, idx) {
      if (!dataIds[row.id]) return;
      var at = row.cells.arTracking;
      at.v = ""; at.auto = false; at.failed = false; at.failCode = ""; at.failRowNo = null; at.wantCode = "";
      var ar = row.cells.ar.v;
      if (!arNeedsTracking(ar)) return;
      var ord = barcodeOrderOf(row.cells.barcode.v);
      if (!ord) { at.failed = true; at.failCode = "no-barcode"; arFailed += 1; return; }
      var arSerial = ord.serial + 1;
      if (arSerial > 99999999) { at.failed = true; at.failCode = "pair-overflow"; arFailed += 1; return; }
      var code = makeS10Code(ord.prefix, arSerial);
      if (!code) { at.failed = true; at.failCode = "no-code"; arFailed += 1; return; }
      var wantDisplay = B.formatTrackingCode(code);
      var compactAr = compactBarcode(code);
      if (mainOwner[compactAr]) {
        at.failed = true; at.failCode = "pair-taken-main"; at.failRowNo = mainOwner[compactAr].idx + 1; at.wantCode = wantDisplay; arFailed += 1; return;
      }
      if (arOwner[compactAr]) {
        at.failed = true; at.failCode = "pair-taken-ar"; at.failRowNo = arOwner[compactAr].idx + 1; at.wantCode = wantDisplay; arFailed += 1; return;
      }
      at.v = wantDisplay; at.auto = true;
      arOwner[compactAr] = { rowId: row.id, idx: idx };
    });
    return { rows: simRows, failed: failed, arFailed: arFailed, dataIds: dataIds };
  }

  function diffRows(rows, simRows, dataIds) {
    var diffKeys = {}, valueKeys = {}, diffCount = 0, valueCount = 0;
    rows.forEach(function (r, i) {
      if (!dataIds[r.id]) return;
      var s = simRows[i];
      DIFF_FIELDS.forEach(function (k) {
        var a = r.cells[k] || makeCell(""), b = s.cells[k] || makeCell("");
        // เปรียบเทียบค่า + สถานะ auto/failed เท่านั้น (ไม่เทียบ fromRowId/fromBarcode เพราะ draft ที่กู้คืนไม่ได้เก็บ id ต้นทาง)
        var valDiff = a.v !== b.v;
        var srcDiff = a.auto !== b.auto;
        var failDiff = a.failed !== b.failed;
        var key = r.id + ":" + k;
        if (valDiff) { valueKeys[key] = true; valueCount += 1; }
        if (valDiff || srcDiff || failDiff) { diffKeys[key] = true; diffCount += 1; }
      });
    });
    return { diffKeys: diffKeys, valueKeys: valueKeys, diffCount: diffCount, valueCount: valueCount };
  }

  function analyzeBulk(bulk) {
    var rows = bulk.rows;
    var dataIds = dataRowIds(rows);
    var sim = simulateFill(rows);
    var diff = diffRows(rows, sim.rows, dataIds);
    var previewById = {};
    sim.rows.forEach(function (r) { previewById[r.id] = r; });
    var rowFees = {}, feeErrorVisible = {}, rowReadyMap = {};
    var issues = [], issueByKey = {}, dataRows = [];
    var readyCount = 0, totalFee = 0, totalWeight = 0, unfilledRows = 0;
    var arOwner = {};
    rows.forEach(function (row, idx) {
      if (!dataIds[row.id]) return;
      var at = row.cells.arTracking;
      if (at && at.v) {
        var ak = compactBarcode(at.v);
        if (ak && !arOwner[ak]) arOwner[ak] = { rowId: row.id, rowIdx: idx, value: at.v };
      }
    });
    var seenMain = {};
    rows.forEach(function (row, idx) {
      if (!dataIds[row.id]) return;
      dataRows.push(row);
      var vals = valuesOf(row);
      var pvSimRow = previewById[row.id] || null;
      var fee = computeRowFee(row);
      rowFees[row.id] = fee;
      var weightNum = parseWeight(vals.weight);
      if (weightNum > 0) totalWeight += weightNum;
      var problems = [];
      function addProblem(field, message, type, forced) {
        problems.push({ rowId: row.id, rowIdx: idx, field: field, message: message, type: type, forced: !!forced, key: row.id + ":" + field });
      }
      if (vals.name.trim() === "") addProblem("name", "ยังไม่ได้กรอกชื่อ – นามสกุล", "error", false);
      IMPORT_FIELDS.forEach(function (k) {
        if (vals[k] === "" && row.cells[k].failed) addProblem(k, FAIL_MSG[k], "missing", true);
      });
      if (vals.postcode !== "") {
        var pcErr = postcodeProblem(vals.postcode);
        if (pcErr) addProblem("postcode", pcErr, "error", false);
      }
      var bcEval = vals.barcode !== "" ? evaluateBarcode(vals.barcode) : null;
      if (bcEval && !bcEval.ok) addProblem("barcode", bcEval.error, "error", false);
      if (bcEval && bcEval.ok) {
        var bcCompact = compactBarcode(vals.barcode);
        // ตรวจ Check Digit (UPU S10 Weighted Modulus 11) — หลักที่ 11 ต้องตรงกับผลคำนวณจาก 8 หลักกลาง
        // ไม่ตรง = คีย์เลขผิด/สแกนเพี้ยน/ใส่เลขมั่ว → ต้องแก้ก่อนยืนยัน (แถวจะไม่นับเป็น "พร้อม")
        if (bcEval.checkDigitValid === false) {
          var cdExp = bcEval.parsed ? bcEval.parsed.expectedCheckDigit : "?";
          var cdGot = bcEval.parsed ? bcEval.parsed.checkDigit : "?";
          addProblem("barcode", "Check Digit ไม่ตรง — หลักที่ 11 ควรเป็น " + cdExp + " แต่ได้ " + cdGot + " (ตรวจสอบเลขติดตามอีกครั้ง — อาจคีย์ผิดหรือสแกนเพี้ยน)", "error", false);
        }
        if (arOwner[bcCompact]) {
          var own = arOwner[bcCompact];
          var who = own.rowId === row.id ? "ของแถวนี้เอง" : "ของแถว " + (own.rowIdx + 1);
          addProblem("barcode", "บาร์โค้ดหลักนี้ตรงกับเลขติดตาม AR " + who + " — ตรวจสอบว่าสแกนผิดชิ้นหรือไม่ (เลข AR นี้เป็นคู่ของบาร์โค้ดหลักแถวนั้น ต้องไม่ถูกใช้เป็นบาร์โค้ดหลักของอีกแถว)", "warn", false);
        }
        if (seenMain[bcCompact]) addProblem("barcode", "บาร์โค้ดหลักซ้ำกับแถว " + (seenMain[bcCompact].rowIdx + 1) + " — ตรวจสอบว่าสแกนซ้ำหรือไม่", "error", false);
        else seenMain[bcCompact] = { rowId: row.id, rowIdx: idx };
        if (vals.ar !== "" && vals.ar !== "NONE" && SERVICE_META[bcEval.svc].ar.indexOf(vals.ar) === -1) {
          addProblem("ar", "AR แบบนี้ไม่รองรับกับ " + SERVICE_META[bcEval.svc].short + ' — เลือกใหม่หรือ "ไม่ใช้ AR"', "error", false);
        }
      }
      var pvAt = pvSimRow && pvSimRow.cells ? pvSimRow.cells.arTracking : null;
      if (arNeedsTracking(vals.ar) && pvAt && pvAt.failed) addProblem("barcode", arFailMessage(pvAt), "error", false);
      if (vals.weight !== "") {
        var wCheck = parseWeight(vals.weight);
        if (!(wCheck > 0)) addProblem("weight", "น้ำหนักต้องเป็นตัวเลขมากกว่า 0 กรัม", "error", false);
      }
      if (fee.status === "error") {
        var feeField = fee.field || "barcode";
        if (!problems.some(function (p) { return p.field === feeField; })) addProblem(feeField, fee.error || "คิดค่าบริการไม่ได้", "error", false);
      }
      problems.forEach(function (p) {
        var visible = p.forced || p.type === "missing" || (row.cells[p.field] && row.cells[p.field].touched);
        if (!visible) return;
        if (!issueByKey[p.key]) {
          var item = { rowId: p.rowId, rowIdx: p.rowIdx, field: p.field, message: p.message, type: p.type, key: p.key };
          issueByKey[p.key] = item; issues.push(item);
        }
      });
      feeErrorVisible[row.id] = !!(fee.status === "error" && fee.field && row.cells[fee.field] && row.cells[fee.field].touched);
      var needsAr = arNeedsTracking(vals.ar);
      var arOk = !needsAr || (vals.arTracking !== "" && row.cells.arTracking && !row.cells.arTracking.failed);
      var ready = vals.name.trim() !== "" && fee.status === "ok" && problems.length === 0 && arOk;
      rowReadyMap[row.id] = ready;
      if (ready) { readyCount += 1; totalFee += fee.satang; }
      if (IMPORT_FIELDS.some(function (k) { return vals[k] === ""; }) || (needsAr && !vals.arTracking)) unfilledRows += 1;
    });
    var dataCount = dataRows.length;
    var pendingCount = dataCount - readyCount;
    var needsRefill = diff.diffCount > 0;
    return {
      dataRows: dataRows, dataIds: dataIds, dataCount: dataCount, readyCount: readyCount, pendingCount: pendingCount,
      allReady: dataCount > 0 && pendingCount === 0 && !needsRefill, needsRefill: needsRefill,
      totalFee: totalFee, totalWeight: totalWeight, unfilledRows: unfilledRows,
      sim: sim, previewById: previewById, diff: diff, rowFees: rowFees, feeErrorVisible: feeErrorVisible,
      rowReadyMap: rowReadyMap, issues: issues, issueByKey: issueByKey, failedCount: sim.failed
    };
  }

  // cache ผล analyzeBulk ล่าสุด: ตอนเลื่อนตาราง (scroll) ข้อมูลไม่เปลี่ยน → ใช้ผลเดิมได้เลย ไม่ต้อง clone/simulate/คิดค่าบริการใหม่ทั้ง 1,000 แถว
  // ทุกจุดที่แก้ข้อมูลในตารางต้องเรียก invalidateBulkAnalysis() (หรือเรียก refreshBulkNow/renderBulk ซึ่งคำนวณใหม่และอัปเดต cache ให้เอง)
  function invalidateBulkAnalysis() { bulkAnalysisCache = null; }
  function getBulkAnalysis(bulk) {
    if (bulkAnalysisCache && bulkAnalysisCache.bulk === bulk) return bulkAnalysisCache.analysis;
    var analysis = analyzeBulk(bulk);
    bulkAnalysisCache = { bulk: bulk, analysis: analysis };
    return analysis;
  }
  function setBulkAnalysisCache(bulk, analysis) {
    bulkAnalysisCache = { bulk: bulk, analysis: analysis };
  }

  /* ---------------------------------------------------------------------- *
   * AR cycle (click / Alt+A) — all AR tracking rows require consecutive pair
   * ---------------------------------------------------------------------- */
  function arServiceOf(row, pvRow) {
    var bcRaw = row.cells.barcode.v;
    if (bcRaw === "" && pvRow && pvRow.cells && pvRow.cells.barcode) bcRaw = pvRow.cells.barcode.v || "";
    if (bcRaw === "") return null;
    var ev = evaluateBarcode(bcRaw);
    return ev && ev.ok ? ev.svc : null;
  }
  function arCycleAllowed(row, pvRow) {
    var svc = arServiceOf(row, pvRow);
    if (svc) return SERVICE_META[svc].ar.slice();
    return ["STANDARD", "TRACKING"];
  }
  function arCycleLoop(row, pvRow) { return [DEFAULT_AR].concat(arCycleAllowed(row, pvRow)); }
  function arEffectiveValue(row, pvRow) {
    var c = row.cells.ar;
    if (c.v !== "") return c.v;
    var pvCell = pvRow && pvRow.cells ? pvRow.cells.ar : null;
    if (pvCell && pvCell.v !== "" && pvCell.auto && pvCell.fromRowId) return pvCell.v;
    return "NONE";
  }
  function arNextValue(loop, current) {
    var i = loop.indexOf(current);
    return i === -1 ? loop[0] : loop[(i + 1) % loop.length];
  }
  function arLoopHint(loop) {
    var names = loop.map(function (v) { return AR_OPTIONS[v] ? AR_OPTIONS[v].short : v; });
    return "คลิก หรือกด Alt+A เพื่อวนค่า: " + names.join(" → ") + " → " + names[0];
  }
  function cycleArRow(rowId, opts) {
    opts = opts || {};
    if (!isBulkActive()) return false;
    var bulk = ensureBulkState();
    var row = findRowById(rowId);
    if (!row) return false;
    var analysis = getBulkAnalysis(bulk);
    var pvRow = analysis.previewById[row.id] || null;
    var loop = arCycleLoop(row, pvRow);
    var next = arNextValue(loop, arEffectiveValue(row, pvRow));
    var c = row.cells.ar;
    c.v = next; c.auto = false; c.fromRowId = null; c.failed = false; c.touched = true;
    invalidateBulkAnalysis();
    ensureBufferRows(bulk);
    refreshBulkNow();
    if (opts.focusAr) focusCell(row.id, "ar", { select: false });
    return true;
  }

  /* ---------------------------------------------------------------------- *
   * Multi-cell range selection (drag)
   *   - AR: ลากได้เฉพาะแถวบริการเดียวกัน (ติดกัน) แล้วตั้ง AR ทั้งชุดได้ทันที
   *   - ชื่อ / รหัสไปรษณีย์ / บาร์โค้ด / น้ำหนัก: ลากคลุมแล้วพิมพ์ครั้งเดียวกรอกทุกช่อง
   * ---------------------------------------------------------------------- */
  var RANGE_TEXT_FIELDS = ["name", "postcode", "barcode", "weight"];
  var rangeSel = null;     // { mode:"ar"|"type", field, anchorRowId, rowIds:[], service? }
  var rangeDrag = null;    // กำลังลาก: { pointerId, field, anchorRowId, startX, startY, active, hoverRowId, preview, analysis, lastY }
  var rangeScrollRaf = null;
  var suppressRangeClick = false, suppressRangeTimer = null;
  var rangeBarCache = "";

  function isRangeTextField(field) { return RANGE_TEXT_FIELDS.indexOf(field) !== -1; }
  function rangeFieldOfTd(td) {
    if (!td || !td.classList) return null;
    if (td.classList.contains("cell-ar")) return "ar";
    if (td.classList.contains("cell-name")) return "name";
    if (td.classList.contains("cell-postcode")) return "postcode";
    if (td.classList.contains("cell-barcode")) return "barcode";
    if (td.classList.contains("cell-weight")) return "weight";
    return null;
  }
  // แปลงตำแหน่งเมาส์เป็น rowId ใต้ตำแหน่งนั้นด้วยเรขาคณิตของ virtual scroll (ไม่พึ่ง DOM ที่เรนเดอร์เฉพาะช่วง)
  // → ลากคลุมข้ามแถว/ข้ามหน้าจอได้ทั่วตาราง (แถวที่อยู่นอกจอจะถูกเลือกผ่าน rowId ใน state)
  function rangeRowIdAtY(clientY) {
    var wrap = byId("bulkSheetWrap");
    if (!wrap) return null;
    var rows = ensureBulkState().rows;
    if (!rows.length) return null;
    var rect = wrap.getBoundingClientRect();
    var idx = bulkVW().indexAtY({
      clientY: clientY, viewportTop: rect.top, scrollTop: wrap.scrollTop,
      headerH: bulkHeaderHeight(wrap), rowH: bulkRowHeight, total: rows.length
    });
    return idx >= 0 && rows[idx] ? rows[idx].id : null;
  }
  function buildRangeSelection(field, anchorRowId, hoverRowId, analysis) {
    var bulk = ensureBulkState(), rows = bulk.rows;
    var ai = rowIndexById(anchorRowId), hi = rowIndexById(hoverRowId);
    if (ai === -1 || hi === -1) return null;
    if (field === "ar") {
      var svc = arServiceOf(rows[ai], analysis.previewById[anchorRowId] || null);
      if (!svc) return null;
      // ขยายได้เฉพาะบล็อกแถวบริการเดียวกันที่ติดกันกับแถวต้นทาง — เจอคนละบริการหยุดตรงนั้น
      var segLo = ai, segHi = ai;
      while (segLo - 1 >= 0 && arServiceOf(rows[segLo - 1], analysis.previewById[rows[segLo - 1].id] || null) === svc) segLo--;
      while (segHi + 1 < rows.length && arServiceOf(rows[segHi + 1], analysis.previewById[rows[segHi + 1].id] || null) === svc) segHi++;
      var lo = ai, up = ai;
      if (hi > ai) up = Math.min(hi, segHi);
      else if (hi < ai) lo = Math.max(hi, segLo);
      var ids = [];
      for (var k = lo; k <= up; k++) ids.push(rows[k].id);
      return { mode: "ar", field: "ar", anchorRowId: anchorRowId, rowIds: ids, service: svc };
    }
    if (!isRangeTextField(field)) return null;
    var a = Math.min(ai, hi), b = Math.max(ai, hi), ids2 = [];
    for (var j = a; j <= b; j++) ids2.push(rows[j].id);
    return { mode: "type", field: field, anchorRowId: anchorRowId, rowIds: ids2 };
  }
  function paintRangeHighlight(range) {
    var body = byId("bulkBody");
    if (!body) return;
    Array.prototype.forEach.call(body.querySelectorAll("td.is-range-sel, td.is-range-anchor"), function (td) {
      td.classList.remove("is-range-sel", "is-range-anchor");
    });
    if (!range) return;
    var want = {};
    range.rowIds.forEach(function (rid) { want[rid] = true; });
    var cls = "cell-" + range.field;
    // วนเฉพาะแถวที่เรนเดอร์อยู่ใน DOM (แถวที่เลือกแต่อยู่นอกจอจะถูกทาสีเมื่อเลื่อนเข้ามา)
    Array.prototype.forEach.call(body.querySelectorAll("tr[data-row-id]"), function (tr) {
      var rid = tr.getAttribute("data-row-id");
      if (!want[rid]) return;
      var td = tr.querySelector("td." + cls);
      if (!td) return;
      td.classList.add("is-range-sel");
      if (rid === range.anchorRowId) td.classList.add("is-range-anchor");
    });
  }
  function ensureRangeValid(analysis) {
    if (!rangeSel) return;
    var field = rangeSel.field;
    if (rangeSel.mode === "ar") {
      var svc = rangeSel.service, aidx = rowIndexById(rangeSel.anchorRowId);
      if (aidx === -1) { rangeSel = null; return; }
      var rows = ensureBulkState().rows;
      var svcAt = function (idx) { return arServiceOf(rows[idx], analysis.previewById[rows[idx].id] || null); };
      if (svcAt(aidx) !== svc) { rangeSel = null; return; }
      var segLo = aidx, segHi = aidx;
      while (segLo - 1 >= 0 && svcAt(segLo - 1) === svc) segLo--;
      while (segHi + 1 < rows.length && svcAt(segHi + 1) === svc) segHi++;
      var keep = {}, oldIds = rangeSel.rowIds;
      for (var i = segLo; i <= segHi; i++) keep[rows[i].id] = true;
      var nextIds = oldIds.filter(function (rid) { return !!keep[rid]; });
      if (nextIds.length < 2) { rangeSel = null; return; }
      rangeSel.rowIds = nextIds;
    } else {
      var ids = rangeSel.rowIds.filter(function (rid) {
        var r = findRowById(rid);
        return !!(r && r.cells[field]);
      });
      if (ids.indexOf(rangeSel.anchorRowId) === -1 || ids.length < 2) { rangeSel = null; return; }
      rangeSel.rowIds = ids;
    }
  }
  function rangeBarHtml(analysis) {
    var r = rangeSel;
    if (r.mode === "ar") {
      var meta = SERVICE_META[r.service] || { title: r.service, short: r.service };
      var vals = [DEFAULT_AR].concat(meta.ar || []);
      var common = null, mixed = false;
      r.rowIds.forEach(function (rid, i) {
        var row = findRowById(rid);
        if (!row) return;
        var v = arEffectiveValue(row, analysis.previewById[rid] || null);
        if (i === 0) common = v; else if (v !== common) mixed = true;
      });
      return '<div class="range-bar-main">' + icon("i-table") +
          '<b>เลือก AR ' + r.rowIds.length + ' แถว</b>' +
          '<span class="range-bar-sub">บริการเดียวกัน · ' + esc(meta.title) + (mixed ? ' · ค่าปัจจุบันต่างกัน' : '') + ' · ตั้งเป็น:</span>' +
        '</div>' +
        '<div class="range-bar-actions" role="group" aria-label="ตั้งค่า AR ให้ทุกแถวที่เลือก">' +
          vals.map(function (v) {
            var label = AR_OPTIONS[v] ? AR_OPTIONS[v].full : v;
            var on = !mixed && common === v;
            return '<button type="button" class="range-ar-opt' + (on ? ' is-current' : '') + (v === DEFAULT_AR ? ' is-none' : '') + '" data-range-action="set-ar" data-ar-value="' + esc(v) + '" aria-pressed="' + (on ? "true" : "false") + '" title="ตั้งทุกแถวที่เลือกเป็น ' + esc(label) + '">' + esc(label) + '</button>';
          }).join("") +
        '</div>' +
        '<button type="button" class="range-clear" data-range-action="clear" title="ล้างการเลือก">' + icon("i-x") + '<span>ล้างการเลือก</span></button>';
    }
    var fm = FIELD_META[r.field] || { label: r.field };
    var tips = {
      postcode: "พิมพ์รหัสไปรษณีย์ 5 หลัก → ทุกช่องที่เลือกเปลี่ยนตาม",
      weight: "พิมพ์น้ำหนัก (กรัม) → ทุกช่องที่เลือกเปลี่ยนตาม",
      barcode: "พิมพ์/ยิงบาร์โค้ด → ทุกช่องที่เลือกได้ค่าเดียวกัน",
      name: "พิมพ์ชื่อ – นามสกุล → ทุกช่องที่เลือกเปลี่ยนตาม"
    };
    return '<div class="range-bar-main">' + icon("i-table") +
        '<b>เลือก ' + r.rowIds.length + ' ช่อง · ' + esc(fm.label) + '</b>' +
        '<span class="range-bar-sub">' + esc(tips[r.field] || "พิมพ์ค่าที่ต้องการเพื่อกรอกทุกช่องที่เลือกพร้อมกัน") + ' · Enter หรือคลิกที่อื่นเพื่อจบ</span>' +
      '</div>' +
      '<button type="button" class="range-clear" data-range-action="clear" title="ล้างการเลือก">' + icon("i-x") + '<span>ล้างการเลือก</span></button>';
  }
  function paintRangeBar(analysis) {
    var bar = byId("bulkRangeBar");
    if (bar) {
      if (!rangeSel) {
        if (!bar.hidden) bar.hidden = true;
        if (rangeBarCache !== "") { bar.innerHTML = ""; rangeBarCache = ""; }
      } else {
        var html = rangeBarHtml(analysis || getBulkAnalysis(ensureBulkState()));
        if (html !== rangeBarCache) { bar.innerHTML = html; rangeBarCache = html; }
        if (bar.hidden) bar.hidden = false;
      }
    }
  }
  function clearRangeSelection(opts) {
    opts = opts || {};
    var had = !!rangeSel;
    rangeSel = null;
    paintRangeHighlight(null);
    var bar = byId("bulkRangeBar");
    if (bar) { if (!bar.hidden) bar.hidden = true; if (rangeBarCache !== "") { bar.innerHTML = ""; rangeBarCache = ""; } }
    if (had && opts.render && isBulkActive()) renderBulk({ preserveFocus: true });
    return had;
  }
  function resetRangeState() {
    if (suppressRangeTimer) { clearTimeout(suppressRangeTimer); suppressRangeTimer = null; }
    if (rangeScrollRaf) { try { cancelAnimationFrame(rangeScrollRaf); } catch (err) { /* noop */ } rangeScrollRaf = null; }
    suppressRangeClick = false;
    rangeDrag = null;
    rangeSel = null;
    rangeBarCache = "";
    if (rootEl) rootEl.classList.remove("is-bulk-ranging");
  }
  function applyArToSelection(value) {
    if (!rangeSel || rangeSel.mode !== "ar") return false;
    var svc = rangeSel.service, meta = SERVICE_META[svc];
    if (value !== DEFAULT_AR && !(meta && meta.ar.indexOf(value) !== -1)) {
      toast("AR แบบนี้ไม่รองรับกับบริการ " + (meta ? meta.short : svc), "warn");
      return false;
    }
    var bulk = ensureBulkState();
    var rows = rangeSel.rowIds.map(findRowById).filter(function (r) { return !!r; });
    if (!rows.length) { clearRangeSelection({}); return false; }
    rows.forEach(function (row) {
      var c = row.cells.ar;
      c.v = value; c.auto = false; c.fromRowId = null; c.failed = false; c.touched = true;
    });
    invalidateBulkAnalysis();
    ensureBufferRows(bulk);
    refreshBulkNow();
    return true;
  }
  function cycleArSelection(baseRowId, opts) {
    opts = opts || {};
    if (!rangeSel || rangeSel.mode !== "ar") return false;
    var bulk = ensureBulkState();
    var baseRow = findRowById(baseRowId) || findRowById(rangeSel.anchorRowId);
    if (!baseRow) return false;
    var analysis = getBulkAnalysis(bulk);
    var pvRow = analysis.previewById[baseRow.id] || null;
    var loop = arCycleLoop(baseRow, pvRow);
    var next = arNextValue(loop, arEffectiveValue(baseRow, pvRow));
    var meta = SERVICE_META[rangeSel.service];
    if (next !== DEFAULT_AR && !(meta && meta.ar.indexOf(next) !== -1)) return false;
    rangeSel.rowIds.forEach(function (rid) {
      var row = findRowById(rid);
      if (!row) return;
      var c = row.cells.ar;
      c.v = next; c.auto = false; c.fromRowId = null; c.failed = false; c.touched = true;
    });
    invalidateBulkAnalysis();
    ensureBufferRows(bulk);
    refreshBulkNow();
    if (opts.focusAr) focusCell(baseRow.id, "ar", { select: false });
    return true;
  }
  function handleRangeAction(el) {
    if (!el) return;
    var act = el.getAttribute("data-range-action");
    if (act === "clear") {
      if (!rangeSel) return;
      var anchorId = rangeSel.anchorRowId, fld = rangeSel.field;
      clearRangeSelection({});
      focusCell(anchorId, fld, { select: false });
      return;
    }
    if (act === "set-ar") {
      var val = el.getAttribute("data-ar-value") || DEFAULT_AR;
      if (applyArToSelection(val)) {
        var nb = document.querySelector('#bulkRangeBar [data-range-action="set-ar"][data-ar-value="' + val + '"]');
        if (nb) { try { nb.focus({ preventScroll: true }); } catch (err) { nb.focus(); } }
      }
    }
  }

  /* ---------------------------------------------------------------------- *
   * Page shell HTML
   * ---------------------------------------------------------------------- */
  function feeFlagsHtml() {
    var fuel = feeFuelConfig();
    var fuelDisabled = !fuel.separateAvailable;
    var fuelTitle = !fuel.enabled
      ? "ปิดอยู่ในหน้าตั้งค่า → ค่าเชื้อเพลิง"
      : (fuel.merged ? "รวมอยู่ในค่าบริการไปรษณีย์แล้ว (ตั้งค่าในหน้าตั้งค่า → รวมในค่าบริการไปรษณีย์)" : (fuel.separateAvailable ? "เปิด/ปิดการคิดค่าเชื้อเพลิงแยกต่างหาก (ตามการตั้งค่า)" : "ตั้งค่าเชื้อเพลิงเป็น 0 บาทในหน้าตั้งค่า"));
    var fuelSuffix = fuel.separateAvailable ? " (+฿" + feeNumShort(fuel.amountBaht) + ")" : (fuel.enabled && fuel.merged ? " (รวมในค่าบริการไปรษณีย์)" : (!fuel.enabled ? " (ปิดในหน้าตั้งค่า)" : ""));
    var fuelChecked = fuel.separateAvailable ? feeFlags.fuel : (fuel.enabled && fuel.merged);
    return '<div class="bulk-fee-flags" role="group" aria-label="ตัวเลือกองค์ประกอบค่าบริการที่คิดอัตโนมัติ">' +
      '<span class="bulk-fee-flags-label">' + icon("i-cash") + "คิดค่าบริการรวม</span>" +
      '<label class="fee-flag" title="เปิด/ปิดการคิดค่าบริการไปรษณีย์ (รวม AR และพื้นที่พิเศษ)"><input type="checkbox" data-fee-flag="postal"' + (feeFlags.postal ? " checked" : "") + '><span>ค่าบริการไปรษณีย์</span></label>' +
      '<label class="fee-flag' + (fuelDisabled ? " is-disabled" : "") + '" title="' + esc(fuelTitle) + '"><input type="checkbox" data-fee-flag="fuel"' + (fuelChecked ? " checked" : "") + (fuelDisabled ? " disabled" : "") + '><span>ค่าเชื้อเพลิง' + esc(fuelSuffix) + "</span></label>" +
      '<label class="fee-flag" title="เปิด/ปิดการคิดค่าบริการร้านค้าตามขั้นน้ำหนัก"><input type="checkbox" data-fee-flag="shop"' + (feeFlags.shop ? " checked" : "") + '><span>ค่าบริการร้านค้า</span></label>' +
      '<span class="bulk-fee-flags-note">สลับได้ · ยอดในตาราง/ใบฝากรวมอัปเดตทันที</span>' +
    "</div>";
  }
  function headHtml() {
    return '<div class="bulk-legend">' +
      '<span class="bulk-legend-item"><i class="lg-swatch is-manual" aria-hidden="true"></i>กรอกเอง</span>' +
      '<span class="bulk-legend-item"><i class="lg-swatch is-inherit" aria-hidden="true">↳</i>ดึงค่าล่าสุดในคอลัมน์ (3, 5, 7)</span>' +
      '<span class="bulk-legend-item"><i class="lg-swatch is-run" aria-hidden="true">↻</i>บาร์โค้ดรันลำดับต่อ (4)</span>' +
      '<span class="bulk-legend-item"><i class="lg-swatch is-missing" aria-hidden="true">!</i>ยังขาด / ต้องแก้</span>' +
      '<span class="bulk-legend-tip" aria-label="คีย์ลัดสำหรับกรอกตาราง">' +
        '<span class="tip-key"><kbd>Tab</kbd> ขวา</span>' +
        '<span class="tip-key"><kbd>Shift</kbd>+<kbd>Tab</kbd> ซ้าย</span>' +
        '<span class="tip-key"><kbd>Enter</kbd> ลง</span>' +
        '<span class="tip-key"><kbd>Shift</kbd>+<kbd>Enter</kbd> ขึ้น</span>' +
        '<span class="tip-key"><kbd>Alt</kbd>+<kbd>A</kbd> วน AR</span>' +
      '</span>' +
      '<span class="bulk-mobile-hint">ตารางเลื่อนซ้าย–ขวาได้ →</span>' +
    '</div>';
  }

  function renderBulkPageHtml() {
    var bulk = ensureBulkState();
    return '<div class="bulk-page" id="bulkPage" aria-label="พื้นที่ทำงานรับฝากจำนวนมาก">' +
      '<header class="bulk-top">' +
        '<div class="bulk-top-left">' +
          '<span class="bulk-brand-mark" aria-hidden="true">' + icon("i-table") + '</span>' +
          '<div class="bulk-title-wrap"><h1 id="bulkTitle">ใบฝากรวม</h1>' +
          '<p>กรอก/นำเข้ารายการ · เติมข้อมูลอัตโนมัติ · คิดค่าบริการทันที · ยืนยันแล้วเปิดใบฝากรวมพร้อมพิมพ์ A4</p></div>' +
          // ปุ่มวิธีใช้แบบไอคอนสำหรับจอแคบ (จอกว้างใช้ปุ่ม “วิธีใช้” ในแถบเครื่องมือ)
          '<button type="button" class="icon-btn bulk-help-icon-btn" id="bulkHelpIconBtn" data-bulk-action="help" aria-haspopup="dialog" aria-label="วิธีใช้ — ใบฝากรวม" title="วิธีใช้">' + icon("i-help") + '</button>' +
        '</div>' +
        '<div class="bulk-top-right">' +
          '<div class="bulk-top-actions" id="bulkTopActions">' + (ctx && ctx.topActionsHtml ? ctx.topActionsHtml : "") + '</div>' +
          '<span class="origin-chip" title="ต้นทางที่ใช้คิดราคา (แก้ได้ในหน้าตั้งค่า)">' + icon("i-pin") + '<span class="origin-text" id="bulkOriginText">' + originChipTextHtml() + '</span></span>' +
          '<div class="pos-clock" aria-label="วันและเวลาปัจจุบัน">' + clockHtml() + '</div>' +
        '</div>' +
      '</header>' +
      '<main class="bulk-main">' +
        '<section class="bulk-board" aria-label="ตารางรับฝากจำนวนมาก">' +
          '<div class="bulk-toolbar">' +
            '<div class="bulk-tool-left">' +
              '<button type="button" class="btn btn-primary bulk-fill-btn" id="bulkFillBtn" data-bulk-action="fill" aria-keyshortcuts="Alt+F" title="เติมช่อง 3, 4, 5, 7 ที่เว้นว่างไว้ให้อัตโนมัติ (Alt+F)">' +
                icon("i-sparkles") + '<span>กรอกส่วนที่ขาด</span><span class="bulk-fill-count" id="bulkFillBadge" hidden></span><span class="btn-key" aria-hidden="true">' + renderKeys("Alt+F") + '</span>' +
              '</button>' +
              '<button type="button" class="btn btn-ghost bulk-import-btn" id="bulkImportBtn" data-bulk-action="import" aria-keyshortcuts="Alt+I" title="นำเข้าไฟล์รูปภาพ / PDF / Excel / CSV / Word — เติมเฉพาะชื่อผู้รับและรหัสไปรษณีย์ · Excel/CSV ต้องมีหัวตาราง ชื่อผู้รับ + รหัสไปรษณีย์ (หรือที่อยู่) · มีไฟล์ต้นแบบให้ดาวน์โหลด (Alt+I)">' + icon("i-upload") + '<span>นำเข้าไฟล์</span><span class="btn-key" aria-hidden="true">' + renderKeys("Alt+I") + '</span></button>' +
              '<button type="button" class="btn btn-danger-outline bulk-clear-btn" id="bulkClearAllBtn" data-bulk-action="clear-all" aria-keyshortcuts="Alt+Shift+C" aria-label="ล้างข้อมูลทั้งหมด (All clear)" title="All clear — ล้างข้อมูลทั้งหมดในตาราง แล้วเริ่มตารางใหม่ (Alt+Shift+C)" disabled>' + icon("i-trash") + '<span>ล้างทั้งหมด</span><span class="btn-key" aria-hidden="true">' + renderKeys("Alt+Shift+C") + '</span></button>' +
              '<span class="bulk-status" id="bulkStatus"></span>' +
            '</div>' +
            '<button type="button" class="btn btn-ghost bulk-help-btn" id="bulkHelpBtn" data-bulk-action="help" aria-haspopup="dialog" title="วิธีใช้และคีย์ลัดของหน้ารับฝากจำนวนมาก">' + icon("i-help") + '<span>วิธีใช้</span></button>' +
          '</div>' +
          '<div id="bulkFeeFlags">' + feeFlagsHtml() + '</div>' +
          headHtml() +
          '<div class="bulk-sheet-zone">' +
          '<div class="bulk-sheet-wrap" id="bulkSheetWrap" tabindex="0" role="region" aria-label="ตารางรายการรับฝากจำนวนมาก เลื่อนดูได้ทั้งแนวตั้งและแนวนอน">' +
            '<table class="bulk-table">' +
              '<caption class="sr-only">ตารางรับฝากจำนวนมาก: ลำดับ ชื่อ–นามสกุล รหัสไปรษณีย์ปลายทาง บาร์โค้ด น้ำหนักหน่วยกรัม ค่าบริการ และ AR แบบไหน — ช่อง 3, 4, 5, 7 เว้นว่างได้ ระบบจะเติมให้เมื่อกดกรอกส่วนที่ขาด</caption>' +
              '<colgroup><col class="col-a"><col class="col-b"><col class="col-c"><col class="col-d"><col class="col-e"><col class="col-f"><col class="col-g"><col class="col-h"></colgroup>' +
              '<thead>' +
                '<tr class="xl-letters" aria-hidden="true"><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th><th>F</th><th>G</th><th></th></tr>' +
                '<tr class="xl-head">' +
                  '<th scope="col"><div class="h-top"><span class="h-num">1</span><span class="h-label">ลำดับ</span></div></th>' +
                  '<th scope="col"><div class="h-top"><span class="h-num">2</span><span class="h-label">ชื่อ – นามสกุล <span class="req" aria-hidden="true">*</span></span></div><span class="h-sub">กรอกเองทุกแถว</span></th>' +
                  '<th scope="col"><div class="h-top"><span class="h-num">3</span><span class="h-label">รหัสไปรษณีย์ปลายทาง</span></div><span class="h-sub is-inherit">ว่าง = ใช้ค่าด้านบน</span></th>' +
                  '<th scope="col"><div class="h-top"><span class="h-num">4</span><span class="h-label">บาร์โค้ด</span></div><span class="h-sub is-run">ว่าง = รันต่อจากด้านบน</span></th>' +
                  '<th scope="col"><div class="h-top"><span class="h-num">5</span><span class="h-label">น้ำหนัก (กรัม)</span></div><span class="h-sub is-inherit">ว่าง = ใช้ค่าด้านบน</span></th>' +
                  '<th scope="col"><div class="h-top"><span class="h-num">6</span><span class="h-label">ค่าบริการ</span></div><span class="h-sub is-auto">คิดอัตโนมัติ</span></th>' +
                  '<th scope="col"><div class="h-top"><span class="h-num">7</span><span class="h-label">AR แบบไหน</span></div><span class="h-sub is-inherit">ว่าง = ใช้ด้านบน · คลิก/Alt+A</span></th>' +
                  '<th scope="col"><span class="sr-only">จัดการแถว</span></th>' +
                '</tr>' +
              '</thead>' +
              '<tbody id="bulkBody"></tbody>' +
            '</table>' +
          '</div>' +
          // การ์ดเริ่มต้น 3 ขั้นตอน — แสดงเฉพาะตอนยังไม่มีรายการ (ซ่อนอัตโนมัติเมื่อมีข้อมูลแถวแรก)
          '<div class="bulk-empty" id="bulkEmpty" hidden>' +
            '<div class="bulk-empty-card" role="region" aria-label="เริ่มต้นใช้งานรับฝากจำนวนมาก">' +
              '<div class="bulk-empty-head">' +
                '<span class="bulk-empty-ic" aria-hidden="true">' + icon("i-sparkles") + '</span>' +
                '<div><strong class="bulk-empty-title">เริ่มต้นทำใบฝากรวมใน 3 ขั้นตอน</strong>' +
                '<span class="bulk-empty-sub">พิมพ์แค่ชื่อผู้รับก่อน — ที่เหลือระบบช่วยเติมให้</span></div>' +
              '</div>' +
              '<ol class="bulk-steps">' +
                '<li class="bulk-step is-current"><span class="bulk-step-no">1</span><div><b>กรอกชื่อ–นามสกุล</b><span class="bulk-step-desc">พิมพ์ในคอลัมน์ B (แถวแรกกรอกให้ครบ) — หรือนำเข้าไฟล์ Excel / CSV / รูป / PDF</span></div></li>' +
                '<li class="bulk-step"><span class="bulk-step-no">2</span><div><b>กด “กรอกส่วนที่ขาด”</b><span class="bulk-step-desc">ระบบเติมรหัสไปรษณีย์ · บาร์โค้ด · น้ำหนัก · AR ให้ช่อง 3, 4, 5, 7 ที่เว้นว่าง</span></div></li>' +
                '<li class="bulk-step"><span class="bulk-step-no">3</span><div><b>ตรวจแล้วกด “ยืนยัน · ใบฝากรวม”</b><span class="bulk-step-desc">แก้ช่องสีเหลือง (ถ้ามี) แล้วยืนยันเพื่อเปิดใบฝากรวมพร้อมพิมพ์กระดาษ A4</span></div></li>' +
              '</ol>' +
              '<div class="bulk-empty-actions">' +
                '<button type="button" class="btn btn-primary" data-bulk-action="start-first">' + icon("i-edit") + '<span>เริ่มกรอกแถวแรก</span></button>' +
                '<button type="button" class="btn btn-ghost" data-bulk-action="import">' + icon("i-upload") + '<span>นำเข้าไฟล์</span><span class="btn-key" aria-hidden="true">' + renderKeys("Alt+I") + '</span></button>' +
                '<button type="button" class="bulk-empty-help" data-bulk-action="help">' + icon("i-help") + '<span>ดูวิธีใช้ทั้งหมด</span></button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '</div>' +
          '<div class="bulk-pager" id="bulkPager" aria-label="สถานะการเลื่อนตาราง" aria-live="off" hidden></div>' +
          '<div class="bulk-issues" id="bulkIssues" aria-label="รายการที่ต้องตรวจแก้" hidden></div>' +
          '<div class="bulk-range-bar" id="bulkRangeBar" role="region" aria-label="จัดการหลายช่องที่เลือก" hidden></div>' +
          '<footer class="bulk-foot">' +
            '<div class="bulk-stats" id="bulkStats"></div>' +
            '<div class="bulk-foot-actions" id="bulkFootActions"></div>' +
          '</footer>' +
        '</section>' +
      '</main>' +
      '<dialog id="bulkClearDialog" class="modal bulk-clear-modal" aria-labelledby="bulkClearTitle"></dialog>' +
      '<dialog id="bulkLeaveDialog" class="modal bulk-leave-modal" aria-labelledby="bulkLeaveTitle"></dialog>' +
      '<dialog id="bulkConfirmDialog" class="modal modal-confirm bulk-confirm-modal" aria-labelledby="bulkConfirmTitle"></dialog>' +
      '<dialog id="bulkImportDialog" class="modal modal-import-mock" aria-labelledby="importTitle"></dialog>' +
      '<dialog id="bulkHelpDialog" class="modal bulk-help-modal" aria-labelledby="bulkHelpTitle"></dialog>' +
    '</div>';
  }

  /* ---------------------------------------------------------------------- *
   * Bulk page render
   * ---------------------------------------------------------------------- */
  function inheritedTitle(c, field) {
    var src = c.fromRowId && rowNoById(c.fromRowId) ? "จากแถว " + rowNoById(c.fromRowId) : "จากด้านบน";
    return "ดึงค่าล่าสุดในคอลัมน์นี้" + src + " · พิมพ์ทับเพื่อกำหนดเอง";
  }
  function barcodeAutoTitle(c) {
    var sourceText;
    if (c.fromRowId && rowNoById(c.fromRowId)) sourceText = "บาร์โค้ดแถว " + rowNoById(c.fromRowId);
    else sourceText = "บาร์โค้ดด้านบน";
    var srcCode = c.fromBarcode ? formatBarcode(c.fromBarcode) : "";
    return "รันลำดับอัตโนมัติต่อจาก" + sourceText + (srcCode ? " (" + srcCode + ")" : "") + " · พิมพ์ทับเพื่อกำหนดเอง";
  }
  function cellMarkHtml(kind) {
    if (!kind) return "";
    var name = kind === "alert" ? "i-alert" : kind === "run" ? "i-run" : "i-bend";
    if (name === "i-run") name = "i-run"; // symbols from index.html: i-run/i-bend may be absent → fallback below
    return '<span class="cell-mark" aria-hidden="true">' + icon(name) + "</span>";
  }
  function arTrackingLineHtml(row, field, pvRow) {
    if (field !== "barcode") return "";
    var actual = row.cells.arTracking || null;
    var pv = pvRow && pvRow.cells.arTracking ? pvRow.cells.arTracking : null;
    var hasActual = !!(actual && actual.v !== "");
    var hasPreview = !!(pv && pv.v !== "");
    var failed = !!(actual && actual.failed) || !!(pv && pv.failed);
    if (hasActual) return '<div class="ar-line is-auto" title="เลขติดตามใบตอบรับ (AR) ที่ระบบสร้างอัตโนมัติ — ไม่สามารถแก้เองได้"><span class="ar-star" aria-hidden="true">*</span><span class="ar-code">' + esc(actual.v) + '</span><span class="sr-only"> เลขติดตามใบตอบรับ AR</span></div>';
    if (hasPreview) return '<div class="ar-line is-preview" title="เลขติดตามใบตอบรับ (AR) ที่ระบบจะสร้างให้เมื่อกด “กรอกส่วนที่ขาด”"><span class="ar-star" aria-hidden="true">*</span><span class="ar-code">' + esc(pv.v) + '</span><span class="sr-only"> ตัวอย่างเลขติดตามใบตอบรับ AR</span></div>';
    if (failed) {
      var failCell = (pv && pv.failed) ? pv : actual;
      return '<div class="ar-line is-failed" title="' + esc(arFailMessage(failCell)) + '"><span class="ar-star" aria-hidden="true">*</span><span class="ar-code">สร้างไม่ได้</span></div>';
    }
    return "";
  }
  function textCellHtml(row, idx, field, analysis, isData, pvRow) {
    var c = row.cells[field];
    var issue = analysis.issueByKey[row.id + ":" + field];
    var classes = ["bulk-cell", "cell-" + field];
    var mark = "", title = "", ariaInvalid = false, describedBy = "", placeholder = "";
    var inputValue = c.v;
    if (issue) {
      classes.push(issue.type === "missing" ? "is-failed" : issue.type === "warn" ? "is-warn" : "is-invalid");
      mark = "alert"; ariaInvalid = true; describedBy = "cell-err-" + row.id + "-" + field; title = issue.message;
    } else if (c.auto && c.v !== "") {
      if (field === "barcode") { classes.push("is-run"); mark = "run"; title = barcodeAutoTitle(c); }
      else { classes.push("is-inherit"); mark = "bend"; title = inheritedTitle(c, field); }
    }
    if (c.v === "") {
      var pvCell = pvRow ? pvRow.cells[field] : null;
      if (issue && issue.type === "missing") placeholder = "ต้องกรอกก่อน";
      else if (c.failed) { classes.push("is-failed"); placeholder = "ต้องกรอกก่อน"; }
      else if (pvCell && pvCell.v !== "") {
        if (field === "barcode") {
          classes.push("is-preview-run"); placeholder = "↻ " + pvCell.v;
          title = "เว้นว่างไว้ แล้วกด “กรอกส่วนที่ขาด” เพื่อรันบาร์โค้ดลำดับถัดไปอัตโนมัติ";
        } else {
          classes.push("is-preview-inherit"); placeholder = "↳ " + pvCell.v;
          title = "เว้นว่างไว้ แล้วกด “กรอกส่วนที่ขาด” เพื่อดึงค่าล่าสุดในคอลัมน์นี้จากด้านบน";
        }
      } else {
        placeholder = field === "postcode" ? "5 หลัก" : field === "barcode" ? "ยิงบาร์โค้ด หรือเว้นว่าง" : field === "weight" ? "เช่น 500" : "ชื่อ – นามสกุลผู้รับ";
      }
    }
    if (mark) classes.push("has-mark");
    var arHtml = field === "barcode" ? arTrackingLineHtml(row, field, pvRow) : "";
    if (arHtml) classes.push("has-ar");
    var attrs = 'class="bulk-input" type="text" data-row-id="' + row.id + '" data-field="' + field + '" value="' + esc(inputValue) + '" placeholder="' + esc(placeholder) + '" autocomplete="off" aria-label="แถว ' + (idx + 1) + " " + FIELD_META[field].label + '"';
    if (field === "postcode") attrs += ' inputmode="numeric" maxlength="5"';
    if (field === "weight") attrs += ' inputmode="decimal" maxlength="8"';
    if (field === "barcode") attrs += ' inputmode="text" maxlength="22" autocapitalize="characters" spellcheck="false"';
    if (field === "name") attrs += ' maxlength="80" required';
    attrs += ' enterkeyhint="next"';
    if (ariaInvalid) attrs += ' aria-invalid="true" aria-describedby="' + describedBy + '"';
    if (title) attrs += ' title="' + esc(title) + '"';
    return '<td class="' + classes.join(" ") + '">' + cellMarkHtml(mark) + "<input " + attrs + ">" + arHtml +
      (issue ? '<span class="sr-only" id="' + describedBy + '">' + esc(issue.message) + "</span>" : "") + "</td>";
  }
  function arCellHtml(row, idx, analysis, isData, pvRow) {
    var c = row.cells.ar;
    var issue = analysis.issueByKey[row.id + ":ar"];
    var classes = ["bulk-cell", "cell-ar"];
    var mark = "", title = "";
    var pvCell = pvRow ? pvRow.cells.ar : null;
    var allowed = arCycleAllowed(row, pvRow);
    var loop = [DEFAULT_AR].concat(allowed);
    var isDefaultActual = c.auto && c.v === "NONE" && !c.fromRowId && !issue;
    var pvIsInherited = !!(pvCell && pvCell.v !== "" && pvCell.auto && pvCell.fromRowId);
    var useDefaultNone = false, shownText = "";
    if (issue) {
      classes.push(issue.type === "missing" ? "is-failed" : issue.type === "warn" ? "is-warn" : "is-invalid");
      mark = "alert"; title = issue.message;
    } else if (c.auto && c.v !== "" && c.fromRowId) {
      classes.push("is-inherit"); mark = "bend"; title = inheritedTitle(c, "ar") + " (เลือกใหม่เพื่อกำหนดเอง)";
    } else if (isDefaultActual) title = "ค่าเริ่มต้น: ไม่ใช้ AR";
    var incompatible = c.v !== "" && c.v !== "NONE" && allowed.indexOf(c.v) === -1;
    if (c.v !== "") shownText = (AR_OPTIONS[c.v] ? AR_OPTIONS[c.v].full : c.v) + (incompatible ? " · ไม่รองรับ" : "");
    else if (issue && issue.type === "missing") shownText = "⚠ ต้องเลือกเอง";
    else if (c.failed) { classes.push("is-failed"); shownText = "⚠ ต้องเลือกเอง"; }
    else if (pvIsInherited) {
      classes.push("is-preview-inherit");
      shownText = "↳ " + (AR_OPTIONS[pvCell.v] ? AR_OPTIONS[pvCell.v].full : pvCell.v);
      title = "เว้นว่างไว้ แล้วกด “กรอกส่วนที่ขาด” เพื่อดึงค่า AR ล่าสุดจากด้านบน (" + (AR_OPTIONS[pvCell.v] ? AR_OPTIONS[pvCell.v].short : pvCell.v) + ")";
    } else {
      useDefaultNone = true; shownText = AR_OPTIONS.NONE.full; title = "ค่าเริ่มต้น: ไม่ใช้ AR";
    }
    var nextVal = arNextValue(loop, arEffectiveValue(row, pvRow));
    var nextShort = AR_OPTIONS[nextVal] ? AR_OPTIONS[nextVal].short : nextVal;
    title = (title ? title + " · " : "") + arLoopHint(loop);
    if (mark) classes.push("has-mark");
    var btnClass = "bulk-select ar-cycle";
    if (issue) btnClass += " is-invalid";
    var aria = "แถว " + (idx + 1) + " AR แบบไหน: " + shownText.replace(/^↳\s*/, "") + " — คลิกหรือกด Alt+A เพื่อเปลี่ยนเป็น " + nextShort;
    var selectedValue = useDefaultNone ? "NONE" : c.v;
    var attrs = 'type="button" class="' + btnClass + '" value="' + esc(selectedValue) + '" data-ar-value="' + esc(c.v) + '" data-row-id="' + row.id + '" data-field="ar" data-bulk-action="cycle-ar" aria-keyshortcuts="Alt+A" aria-label="' + esc(aria) + '"';
    if (issue) attrs += ' aria-invalid="true" aria-describedby="cell-err-' + row.id + '-ar"';
    if (title) attrs += ' title="' + esc(title) + '"';
    return '<td class="' + classes.join(" ") + '">' + cellMarkHtml(mark) + "<button " + attrs + ">" + esc(shownText) + "</button>" +
      (issue ? '<span class="sr-only" id="cell-err-' + row.id + '-ar">' + esc(issue.message) + "</span>" : "") + "</td>";
  }
  function feeTitle(fee) {
    var parts = (fee.quote.lines || []).map(function (l) { return l.label + " " + P.formatBaht(l.amountSatang); });
    if (fee.parsed && fee.checkDigitValid === false) parts.push("Check Digit ไม่ตรง (ควรเป็น " + fee.parsed.expectedCheckDigit + ")");
    return parts.join(" · ");
  }
  function feeShortNote(fee) {
    if (fee.field === "weight") return "ตรวจน้ำหนัก";
    if (fee.field === "ar") return "ตรวจ AR";
    if (fee.field === "postcode") return "ตรวจรหัส ปณ.";
    return "ตรวจบาร์โค้ด";
  }
  function feeCellHtml(row, analysis, isData) {
    if (!isData) return '<td class="bulk-cell cell-fee"><div class="fee-box"><span class="fee-value fee-empty">—</span></div></td>';
    var fee = analysis.rowFees[row.id];
    if (fee && fee.status === "ok") {
      return '<td class="bulk-cell cell-fee"><div class="fee-box" title="' + esc(feeTitle(fee)) + '"><span class="fee-value">' + baht(fee.satang) + '</span><span class="fee-tag tone-' + fee.meta.tone + '">' + esc(fee.meta.short) + "</span></div></td>";
    }
    if (fee && fee.status === "error" && analysis.feeErrorVisible[row.id]) {
      return '<td class="bulk-cell cell-fee"><div class="fee-box is-error" title="' + esc(fee.error) + '"><span class="fee-value">—</span><span class="fee-note">' + esc(feeShortNote(fee)) + "</span></div></td>";
    }
    return '<td class="bulk-cell cell-fee"><div class="fee-box is-pending"><span class="fee-value">—</span><span class="fee-note">รอเติมข้อมูล</span></div></td>';
  }
  function bulkCellStateKey(c) {
    if (!c) return "";
    return [c.v, c.auto ? 1 : 0, c.fromRowId || "", c.fromBarcode || "", c.fromSeed ? 1 : 0, c.failed ? 1 : 0, c.touched ? 1 : 0, c.failCode || "", c.failRowNo == null ? "" : c.failRowNo, c.wantCode || ""].join("\u001e");
  }
  // คีย์ระบุว่าแถวนี้ต้องสร้าง HTML ใหม่หรือไม่ (ใช้ข้ามการสร้าง HTML ของแถวที่ไม่เปลี่ยนตอน patch)
  function bulkRowKey(row, idx, analysis, isData, pvRow) {
    var parts = [isData ? 1 : 0, idx, "r"];
    var keys = ["name", "postcode", "barcode", "weight", "ar", "arTracking"];
    for (var i = 0; i < keys.length; i++) parts.push(bulkCellStateKey(row.cells[keys[i]]));
    parts.push("p");
    for (var j = 0; j < keys.length; j++) parts.push(pvRow && pvRow.cells ? bulkCellStateKey(pvRow.cells[keys[j]]) : "");
    parts.push("i");
    var issueFields = ["name", "postcode", "barcode", "weight", "ar"];
    for (var k = 0; k < issueFields.length; k++) {
      var iss = analysis.issueByKey[row.id + ":" + issueFields[k]];
      parts.push(iss ? (iss.type + ":" + iss.message) : "");
    }
    parts.push(analysis.feeErrorVisible[row.id] ? 1 : 0);
    return parts.join("\u001f");
  }
  function renderBulkRowHtml(row, idx, analysis, isData, pvRow) {
    var rowClasses = "bulk-row" + (isData ? "" : " is-placeholder-row");
    var cells = {
      name: textCellHtml(row, idx, "name", analysis, isData, pvRow),
      postcode: textCellHtml(row, idx, "postcode", analysis, isData, pvRow),
      barcode: textCellHtml(row, idx, "barcode", analysis, isData, pvRow),
      weight: textCellHtml(row, idx, "weight", analysis, isData, pvRow),
      fee: feeCellHtml(row, analysis, isData),
      ar: arCellHtml(row, idx, analysis, isData, pvRow)
    };
    bulkCellCache[row.id + ":name"] = cells.name;
    bulkCellCache[row.id + ":postcode"] = cells.postcode;
    bulkCellCache[row.id + ":barcode"] = cells.barcode;
    bulkCellCache[row.id + ":weight"] = cells.weight;
    bulkCellCache[row.id + ":fee"] = cells.fee;
    bulkCellCache[row.id + ":ar"] = cells.ar;
    bulkRowRenderKey[row.id] = bulkRowKey(row, idx, analysis, isData, pvRow);
    return '<tr class="' + rowClasses + '" data-row-id="' + row.id + '">' +
      '<th scope="row" class="rowno">' + (idx + 1) + "</th>" +
      cells.name + cells.postcode + cells.barcode + cells.weight + cells.fee + cells.ar +
      '<td class="bulk-cell cell-del"><button type="button" class="row-del" tabindex="-1" data-bulk-action="del-row" data-row-id="' + row.id + '" aria-label="ลบแถวที่ ' + (idx + 1) + '" title="ลบแถวที่ ' + (idx + 1) + '">' + icon("i-trash") + "</button></td>" +
    "</tr>";
  }
  function renderBulkBody(analysis, win) {
    bulkCellCache = {};
    bulkRowRenderKey = {};
    var rows = ensureBulkState().rows;
    var layout = bulkVW().buildLayout({ total: rows.length, start: win.start, end: win.end, pinnedIndex: win.pinnedIndex });
    var html = "";
    for (var i = 0; i < layout.length; i++) {
      var item = layout[i];
      if (item.type === "gap") {
        if (item.rows > 0) {
          // แถว spacer สูงเท่ากับจำนวนแถวที่ไม่ถูกเรนเดอร์ (rows × ความสูงแถวคงที่) → scrollbar ตรงกับจำนวนแถวจริงทั้งหมด
          html += '<tr class="bulk-spacer-row" aria-hidden="true"><td colspan="8" class="bulk-spacer-cell" style="height:' + (item.rows * bulkRowHeight) + 'px"></td></tr>';
        }
      } else if (item.type === "row") {
        var idx = item.index;
        var row = rows[idx];
        if (!row) continue;
        html += renderBulkRowHtml(row, idx, analysis, !!analysis.dataIds[row.id], analysis.previewById[row.id] || null);
      }
    }
    return html;
  }
  // อัปเดตเฉพาะเซลล์ที่เปลี่ยน (แทนการสร้าง tbody ใหม่ทั้งช่วงที่เรนเดอร์) — คืน false ถ้าโครงสร้างไม่ตรงจนต้อง renderBulk เต็ม
  function patchBulkDom(analysis, win) {
    var body = byId("bulkBody");
    if (!body) return false;
    var rows = ensureBulkState().rows;
    var indices = bulkRenderedIndices(win, rows.length);
    var liveTrs = Array.prototype.slice.call(body.querySelectorAll("tr[data-row-id]"));
    if (liveTrs.length !== indices.length) return false;
    for (var p = 0; p < liveTrs.length; p++) {
      if (liveTrs[p].getAttribute("data-row-id") !== rows[indices[p]].id) return false;
    }
    var ae = document.activeElement;
    var activeInputRow = "", activeInputField = "";
    if (ae && ae.tagName === "INPUT" && ae.closest && ae.closest("#bulkBody") && ae.getAttribute("data-row-id") && ae.getAttribute("data-field")) {
      activeInputRow = ae.getAttribute("data-row-id");
      activeInputField = ae.getAttribute("data-field");
    }
    var FIELDS_PATCH = ["name", "postcode", "barcode", "weight", "fee", "ar"];
    for (var li = 0; li < indices.length; li++) {
      var idx = indices[li];
      var row = rows[idx];
      var tr = liveTrs[li];
      if (!row || !tr) return false;
      var isData = !!analysis.dataIds[row.id];
      var wantClass = "bulk-row" + (isData ? "" : " is-placeholder-row");
      if (tr.className !== wantClass) tr.className = wantClass;
      var pvRow = analysis.previewById[row.id] || null;
      var nextKey = bulkRowKey(row, idx, analysis, isData, pvRow);
      if (bulkRowRenderKey[row.id] === nextKey) continue;
      var cellHtml = {
        name: textCellHtml(row, idx, "name", analysis, isData, pvRow),
        postcode: textCellHtml(row, idx, "postcode", analysis, isData, pvRow),
        barcode: textCellHtml(row, idx, "barcode", analysis, isData, pvRow),
        weight: textCellHtml(row, idx, "weight", analysis, isData, pvRow),
        fee: feeCellHtml(row, analysis, isData),
        ar: arCellHtml(row, idx, analysis, isData, pvRow)
      };
      var skippedActive = false;
      for (var f = 0; f < FIELDS_PATCH.length; f++) {
        var field = FIELDS_PATCH[f];
        var cacheKey = row.id + ":" + field;
        var nextHtml = cellHtml[field];
        if (bulkCellCache[cacheKey] === nextHtml) continue;
        // ห้ามแทนที่เซลล์อินพุตที่กำลังโฟกัส/พิมพ์อยู่ (กัน caret กระโดด/IME หลุด) — เก็บ key เดิมไว้ให้รอบหลังหลังเบลอค่อยอัปเดต
        if (row.id === activeInputRow && field === activeInputField) { skippedActive = true; continue; }
        var td = tr.querySelector("td.cell-" + field);
        if (!td) return false;
        td.outerHTML = nextHtml;
        bulkCellCache[cacheKey] = nextHtml;
      }
      if (!skippedActive) bulkRowRenderKey[row.id] = nextKey;
    }
    return true;
  }
  function restoreCapturedFocus(focus) {
    if (!focus) return;
    var sel = '#bulkBody [data-row-id="' + focus.rowId + '"][data-field="' + focus.field + '"]';
    var el = document.querySelector(sel);
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
    if (focus.selStart !== null && typeof el.setSelectionRange === "function") {
      try { var len = el.value.length; el.setSelectionRange(Math.min(focus.selStart, len), Math.min(focus.selEnd, len)); } catch (err2) { /* noop */ }
    }
  }
  function renderBulkWindow(analysis, win, opts) {
    opts = opts || {};
    var body = byId("bulkBody"), wrap = byId("bulkSheetWrap");
    if (!body || !wrap) return;
    bulkRendering = true;
    try { body.innerHTML = renderBulkBody(analysis, win); } finally { bulkRendering = false; }
    bulkWindow = { start: win.start, end: win.end, pinnedIndex: win.pinnedIndex };
    wrap.scrollTop = opts.scrollTop != null ? opts.scrollTop : wrap.scrollTop;
    wrap.scrollLeft = opts.scrollLeft != null ? opts.scrollLeft : wrap.scrollLeft;
    if (opts.useFlash) applyFlashToBody(ensureBulkState().flash || {});
    if (opts.restoreFocus) restoreCapturedFocus(opts.restoreFocus);
  }
  function refreshBulkNow(opts) {
    opts = opts || {};
    if (!isBulkActive()) return;
    cancelBulkRefresh();
    var wrap = byId("bulkSheetWrap"), body = byId("bulkBody");
    if (!wrap || !body) return;
    var bulk = ensureBulkState();
    ensureBufferRows(bulk);
    var analysis = analyzeBulk(bulk);
    setBulkAnalysisCache(bulk, analysis);
    var captured = opts.resetScroll ? null : captureSheetState();
    var scrollTop = opts.resetScroll ? 0 : wrap.scrollTop;
    var scrollLeft = opts.resetScroll ? 0 : wrap.scrollLeft;
    var pinned = bulkPinnedActiveIndex();
    if (pinned === -1 && captured && captured.focus) pinned = rowIndexById(captured.focus.rowId);
    var cur = opts.resetScroll ? null : bulkWindow;
    var win = planBulkWindow(wrap, bulk.rows.length, scrollTop, cur, pinned);
    var sameWindow = !!cur && !win.changed && cur.start === win.start && cur.end === win.end;
    var ok = false;
    if (sameWindow) {
      bulkRendering = true;
      try { ok = patchBulkDom(analysis, win); } finally { bulkRendering = false; }
    }
    if (!ok) {
      renderBulkWindow(analysis, win, { scrollTop: scrollTop, scrollLeft: scrollLeft, useFlash: opts.useFlash, restoreFocus: captured ? captured.focus : null });
      if (opts.resetScroll) { wrap.scrollTop = 0; wrap.scrollLeft = 0; }
    }
    ensureRangeValid(analysis);
    paintRangeHighlight(rangeDrag && rangeDrag.preview ? rangeDrag.preview : rangeSel);
    paintStatus(analysis);
    paintIssues(analysis);
    paintPager(bulk.rows.length, analysis.dataCount);
    paintStatsAndActions(analysis);
    paintRangeBar(analysis);
    // วัดพื้นที่หลังวาด footer/แถบอื่นครบแล้ว (ความสูงจริงของโซนตาราง) เพื่อเลือกรูปแบบการ์ดเริ่มต้น
    paintOnboard(analysis);
    // ถ้าตารางเปลี่ยน (เพิ่ม/แก้/ลบ/นำเข้า) → บันทึกร่างลงไฟล์แบบ debounce
    scheduleBulkDraftSave();
    // ถ้าตำแหน่งเลื่อนถูกบีบกลับ (เช่นลบแถวจนตารางสั้นลง) ให้ซิงก์หน้าต่างในเฟรมถัดไป
    if (!opts.resetScroll && Math.abs(wrap.scrollTop - scrollTop) > 1) scheduleBulkWindowSync();
  }
  // ซิงก์ช่วงแถวที่เรนเดอร์ตามการเลื่อน (scroll) — เรียกผ่าน requestAnimationFrame เพื่อไม่ให้กระตุก
  function scheduleBulkWindowSync() {
    if (bulkScrollRaf) return;
    bulkScrollRaf = requestAnimationFrame(function () {
      bulkScrollRaf = null;
      syncBulkWindowToScroll();
    });
  }
  function syncBulkWindowToScroll() {
    if (!isBulkActive()) return;
    var wrap = byId("bulkSheetWrap"), body = byId("bulkBody");
    if (!wrap || !body || !bulkWindow || bulkWindow.start < 0) return;
    var bulk = ensureBulkState();
    var pinned = bulkPinnedActiveIndex();
    var win = planBulkWindow(wrap, bulk.rows.length, wrap.scrollTop, bulkWindow, pinned);
    if (!win.changed && win.start === bulkWindow.start && win.end === bulkWindow.end) {
      paintPager(bulk.rows.length, bulkLastDataCount);
      if (rangeDrag && rangeDrag.active && rangeDrag.preview) paintRangeHighlight(rangeDrag.preview);
      return;
    }
    var captured = captureSheetState();
    // ใช้ผลวิเคราะห์ล่าสุดจาก cache — การเลื่อนตารางไม่ได้แก้ข้อมูล จึงไม่ต้อง simulate/คิดค่าบริการใหม่ทั้งตาราง
    var analysis = getBulkAnalysis(bulk);
    renderBulkWindow(analysis, win, { scrollTop: wrap.scrollTop, scrollLeft: wrap.scrollLeft, restoreFocus: captured.focus });
    ensureRangeValid(analysis);
    paintRangeHighlight(rangeDrag && rangeDrag.preview ? rangeDrag.preview : rangeSel);
    paintPager(bulk.rows.length, analysis.dataCount);
    paintIssues(analysis);
    paintStatsAndActions(analysis);
    paintRangeBar(analysis);
    paintOnboard(analysis);
  }
  function scheduleBulkRefresh(delay) {
    if (!isBulkActive()) return;
    if (bulkRefreshTimer) clearTimeout(bulkRefreshTimer);
    bulkRefreshTimer = setTimeout(function () {
      bulkRefreshTimer = null;
      if (!isBulkActive()) return;
      refreshBulkNow();
    }, delay == null ? 70 : delay);
  }
  function cancelBulkRefresh() {
    if (bulkRefreshTimer) { clearTimeout(bulkRefreshTimer); bulkRefreshTimer = null; }
  }
  function applyFlashToBody(flashed) {
    if (!flashed || !Object.keys(flashed).length) return;
    Array.prototype.forEach.call(document.querySelectorAll("#bulkBody .bulk-cell"), function (td) {
      var input = td.querySelector("[data-field]");
      if (!input) return;
      var rid = input.getAttribute("data-row-id"), fld = input.getAttribute("data-field");
      if (flashed[rid + ":" + fld] || (fld === "barcode" && flashed[rid + ":arTracking"])) td.classList.add("is-new");
    });
  }
  function paintStatus(analysis) {
    var fillBtn = byId("bulkFillBtn"), badge = byId("bulkFillBadge"), statusEl = byId("bulkStatus");
    if (!fillBtn || !statusEl) return;
    var valueCount = analysis.diff.valueCount, diffCount = analysis.diff.diffCount;
    if (badge) {
      if (valueCount > 0) { badge.hidden = false; badge.textContent = String(valueCount); }
      else if (diffCount > 0) { badge.hidden = false; badge.textContent = "•"; }
      else { badge.hidden = true; badge.textContent = ""; }
    }
    var tone = "info", text;
    if (!analysis.dataCount) { tone = "info"; text = "ยังไม่มีรายการ — เริ่มกรอกที่คอลัมน์ชื่อ – นามสกุล"; }
    else if (diffCount > 0) {
      if (!ensureBulkState().hasFilled) {
        if (valueCount > 0) { tone = "info"; text = "พร้อมเติม " + valueCount + " ช่อง"; }
        else { tone = "warn"; text = "มีบางช่องต้องกรอกเอง — กดเพื่อตรวจสอบ"; }
      } else { tone = "warn"; text = valueCount > 0 ? "มีการแก้ไข — ควรอัปเดตอีก " + valueCount + " ช่อง" : "มีการแก้ไข — กดกรอกส่วนที่ขาดเพื่ออัปเดต"; }
    } else if (analysis.failedCount > 0) { tone = "warn"; text = "ยังขาดอีก " + analysis.failedCount + " ช่องที่ต้องกรอกเอง"; }
    else if (analysis.issues.length > 0) { tone = "warn"; text = "ต้องตรวจแก้อีก " + analysis.issues.length + " จุด"; }
    else if (analysis.unfilledRows > 0) { tone = "info"; text = "ยังมีช่องว่างที่ยังไม่ถูกเติม"; }
    else if (analysis.allReady) { tone = "ok"; text = "ครบถ้วนพร้อมยืนยัน"; }
    else { tone = "info"; text = "รอตรวจสอบ"; }
    statusEl.className = "bulk-status is-" + tone;
    statusEl.innerHTML = '<span class="dot" aria-hidden="true"></span><span>' + esc(text) + "</span>";
  }
  function paintIssues(analysis) {
    var el = byId("bulkIssues");
    if (!el) return;
    if (!analysis.issues.length) { el.hidden = true; el.innerHTML = ""; return; }
    el.hidden = false;
    el.innerHTML = '<div class="bulk-issues-head">' + icon("i-alert") + "<span>ต้องตรวจแก้ " + analysis.issues.length + " จุด</span></div>" +
      '<div class="bulk-issues-list">' + analysis.issues.map(function (iss) {
        var fm = FIELD_META[iss.field];
        return '<button type="button" class="issue-chip ' + (iss.type === "missing" ? "is-missing" : iss.type === "warn" ? "is-warn" : "is-error") + '" data-bulk-action="focus-issue" data-row-id="' + iss.rowId + '" data-field="' + iss.field + '" title="คลิกเพื่อไปยังช่องนี้: ' + esc(iss.message) + '">' +
          '<span class="issue-where">แถว ' + (iss.rowIdx + 1) + " · " + fm.letter + " " + esc(fm.short) + "</span>" +
          '<span class="issue-msg">' + esc(iss.message) + "</span></button>";
      }).join("") + "</div>";
  }
  // แสดงข้อมูลการเลื่อน (ไม่มีการแบ่งหน้า) — แถวที่มองเห็นในช่วงปัจจุบันคำนวณจากเรขาคณิต virtual scroll
  function paintPager(totalRows, dataCount) {
    if (Number.isFinite(dataCount)) bulkLastDataCount = dataCount;
    var el = byId("bulkPager");
    if (!el) return;
    var wrap = byId("bulkSheetWrap");
    var html = "";
    if (totalRows > 20) {
      var info = bulkVW().visibleInfo({ total: totalRows, scrollTop: wrap ? wrap.scrollTop : 0, viewH: bulkViewportHeight(wrap), rowH: bulkRowHeight });
      html = '<span class="bulk-pager-info">แสดงแถว <b>' + info.first.toLocaleString("en-US") + "–" + info.last.toLocaleString("en-US") + "</b> จาก " + totalRows.toLocaleString("en-US") + " แถว" +
        (Number.isFinite(dataCount) ? " · " + dataCount.toLocaleString("en-US") + " รายการ" : "") +
        ' <span class="bulk-pager-hint">· เลื่อนดูได้ตลอดทั้งตาราง (ไม่แบ่งหน้า) — ลากคลุมช่องเพื่อเลือก/กรอกข้ามแถวได้</span></span>';
    }
    if (html === bulkPagerCache && el.hidden === !html) return;
    bulkPagerCache = html;
    el.hidden = !html;
    el.innerHTML = html;
  }
  /* ---- คำแนะนำตามสถานะ (next step): บอกตลอดว่าตอนนี้อยู่ขั้นไหนและต้องทำอะไรต่อ ---- */
  function firstFailedCellOf(analysis) {
    var bulk = ensureBulkState(), ids = analysis.dataIds;
    for (var i = 0; i < bulk.rows.length; i++) {
      var r = bulk.rows[i];
      if (!ids[r.id]) continue;
      for (var j = 0; j < IMPORT_FIELDS.length; j++) {
        var k = IMPORT_FIELDS[j];
        if (r.cells[k] && r.cells[k].failed && r.cells[k].v === "") return { rowId: r.id, field: k };
      }
      if (r.cells.arTracking && r.cells.arTracking.failed) return { rowId: r.id, field: "barcode" };
    }
    return null;
  }
  function firstPendingRowIdOf(analysis) {
    var rows = analysis.dataRows || [];
    for (var i = 0; i < rows.length; i++) {
      if (!analysis.rowReadyMap[rows[i].id]) return rows[i].id;
    }
    return null;
  }
  // คืนข้อมูล "ขั้นถัดไป" ของหน้ารับฝากจำนวนมาก จากผลวิเคราะห์ล่าสุด (ไม่แก้ข้อมูลเอง)
  function nextStepFor(analysis) {
    var n = analysis.dataCount;
    if (!n) {
      return {
        key: "empty", stepLabel: "ขั้นที่ 1", tone: "info",
        note: "พิมพ์ชื่อผู้รับในคอลัมน์ B",
        cta: "เริ่มกรอกแถวแรก", ctaIcon: "i-edit", ctaKey: "",
        ctaTitle: "ไปที่ช่องชื่อ – นามสกุล แถวแรก (คอลัมน์ B)"
      };
    }
    if (analysis.allReady) {
      return { key: "ready", stepLabel: "", tone: "ok", note: "พร้อมออกใบฝากรวม " + n + " รายการ", cta: "" };
    }
    var hasFilled = !!ensureBulkState().hasFilled;
    var vc = analysis.diff.valueCount, dc = analysis.diff.diffCount;
    if (dc > 0) {
      var fillTitle = "เติมช่อง 3, 4, 5, 7 ที่เว้นว่างให้อัตโนมัติ (Alt+F)";
      if (!hasFilled) {
        if (vc > 0) return { key: "fill", stepLabel: "ขั้นที่ 2", tone: "info", note: "เติมอีก " + vc + " ช่องอัตโนมัติ", cta: "กรอกส่วนที่ขาด", ctaCount: vc, ctaIcon: "i-sparkles", ctaKey: "Alt+F", ctaTitle: fillTitle };
        // ยังไม่ได้กดกรอกส่วนที่ขาด แต่ไม่มีค่าให้เติม (เช่น เพิ่งนำเข้าไฟล์) → ขั้นถัดไปคือไฮไลต์ช่องที่ต้องกรอกเอง
        return { key: "fill", stepLabel: "ขั้นที่ 2", tone: "warn", note: "มีบางช่องที่ต้องกรอกเอง", cta: "ตรวจช่องที่ต้องกรอก", ctaIcon: "i-edit", ctaKey: "", ctaTitle: "ไฮไลต์ช่องที่ต้องกรอกเองและไปยังช่องแรกให้ (Alt+F)" };
      }
      return vc > 0
        ? { key: "fill", stepLabel: "ขั้นที่ 2", tone: "warn", note: "มีการแก้ไข — ควรอัปเดตอีก " + vc + " ช่อง", cta: "อัปเดตช่องอัตโนมัติ", ctaCount: vc, ctaIcon: "i-sparkles", ctaKey: "Alt+F", ctaTitle: "อัปเดตช่องอ้างอิงอัตโนมัติให้ตรงกับตารางล่าสุด (Alt+F)" }
        : { key: "fill", stepLabel: "ขั้นที่ 2", tone: "warn", note: "มีการแก้ไข — ต้องอัปเดตช่องอ้างอิงอัตโนมัติ", cta: "กรอกส่วนที่ขาด", ctaIcon: "i-sparkles", ctaKey: "Alt+F", ctaTitle: "อัปเดตช่องอ้างอิงอัตโนมัติให้ตรงกับตารางล่าสุด (Alt+F)" };
    }
    if (analysis.failedCount > 0) {
      return { key: "missing", stepLabel: "ขั้นที่ 2", tone: "warn", note: "ยังขาดอีก " + analysis.failedCount + " ช่องที่ต้องกรอกเอง", cta: "ไปช่องที่ต้องกรอก", ctaIcon: "i-edit", ctaKey: "", ctaTitle: "ไปยังช่องแรกที่ต้องกรอกเอง" };
    }
    if (analysis.issues.length > 0) {
      return { key: "issues", stepLabel: "ขั้นที่ 3", tone: "warn", note: "เหลืออีก " + analysis.issues.length + " จุดต้องตรวจแก้", cta: "ไปจุดที่ต้องแก้", ctaIcon: "i-alert", ctaKey: "", ctaTitle: "ไปยังช่องแรกที่ต้องตรวจแก้" };
    }
    return { key: "pending", stepLabel: "ขั้นที่ 3", tone: "warn", note: "ยังมีอีก " + analysis.pendingCount + " แถวที่ยังไม่พร้อม", cta: "ไปแถวที่ยังไม่พร้อม", ctaIcon: "i-arrow-right", ctaKey: "", ctaTitle: "ไปยังแถวแรกที่ยังไม่พร้อมยืนยัน" };
  }
  // การ์ดเริ่มต้น 3 ขั้นตอนแสดงเฉพาะตอนยังไม่มีรายการในตาราง
  // - ถ้าพื้นที่ว่างใต้แถวว่างพอ → ลอยอยู่เหนือ footer (ไม่ทับแถว)
  // - ถ้าไม่พอ (จอเตี้ย/แคบ) → วางเหนือตารางในโฟลว์ (is-flow)
  // - ถ้ายังไม่พออีก → ซ่อนการ์ด เหลือข้อความขั้นถัดไป + ปุ่มใน footer แทน
  function paintOnboard(analysis) {
    var zone = rootEl && rootEl.querySelector(".bulk-sheet-zone");
    var empty = byId("bulkEmpty");
    if (!zone || !empty) return;
    if (analysis.dataCount > 0) {
      if (!empty.hidden) empty.hidden = true;
      zone.classList.remove("is-flow");
      return;
    }
    if (empty.hidden) empty.hidden = false;
    zone.classList.remove("is-flow");
    var card = empty.querySelector(".bulk-empty-card");
    var wrap = byId("bulkSheetWrap");
    var table = wrap && wrap.querySelector("table.bulk-table");
    var cardH = card ? card.offsetHeight : 0;
    var zoneH = zone.clientHeight;
    var tableH = table ? table.offsetHeight : 0;
    if (zoneH - tableH - cardH < 22) {
      if (zoneH - cardH - 10 < 150) {
        empty.hidden = true;
        return;
      }
      zone.classList.add("is-flow");
    }
  }
  function paintStatsAndActions(analysis) {
    var statsEl = byId("bulkStats"), actionsEl = byId("bulkFootActions");
    if (!statsEl || !actionsEl) return;
    var n = analysis.dataCount, pending = analysis.pendingCount, ready = analysis.readyCount;
    var clearAllBtn = byId("bulkClearAllBtn");
    if (clearAllBtn) {
      clearAllBtn.disabled = n === 0;
      clearAllBtn.title = n === 0
        ? "ไม่มีข้อมูลในตารางให้ล้าง (Alt+Shift+C)"
        : "All clear — ล้างข้อมูลทั้งหมดในตาราง แล้วเริ่มตารางใหม่ (Alt+Shift+C)";
    }
    var itemSub = !n ? "ยังไม่มีรายการ" : pending > 0 ? "รอเติม/แก้ " + pending + " แถว" : "พร้อมคิดค่าบริการทั้งหมด";
    var feeSub = !n ? "ยังไม่มีรายการ" : pending > 0 ? "คิดแล้ว " + ready + "/" + n + " แถว" : "คิดครบ " + n + " แถว";
    statsEl.innerHTML =
      '<div class="bstat"><span class="bstat-label">รายการ</span><span class="bstat-line"><strong>' + n + '</strong><span class="bstat-unit">แถว</span></span><span class="bstat-sub ' + (pending > 0 ? "is-warn" : (n ? "is-ok" : "")) + '">' + esc(itemSub) + "</span></div>" +
      '<div class="bstat"><span class="bstat-label">น้ำหนักรวม</span><span class="bstat-line"><strong>' + formatGramNumber(analysis.totalWeight) + '</strong><span class="bstat-unit">กรัม</span></span><span class="bstat-sub">จากน้ำหนักที่กรอก/เติมแล้ว</span></div>' +
      '<div class="bstat bstat-total"><span class="bstat-label">ค่าบริการรวม</span><span class="bstat-amount">' + baht(analysis.totalFee) + '</span><span class="bstat-sub ' + (pending > 0 && n ? "is-warn" : (n ? "is-ok" : "")) + '">' + esc(feeSub) + "</span></div>";
    var allReady = !!analysis.allReady;
    var ns = nextStepFor(analysis);
    // ลำดับความสำคัญของปุ่มในแถบเครื่องมือ: “กรอกส่วนที่ขาด” เป็นสีหลักเฉพาะตอนที่มีช่องให้เติมอัตโนมัติจริง
    var fillBtn = byId("bulkFillBtn");
    if (fillBtn) {
      var emphasizeFill = ns.key === "fill";
      fillBtn.classList.toggle("btn-primary", emphasizeFill);
      fillBtn.classList.toggle("btn-ghost", !emphasizeFill);
    }
    var noteClass = allReady ? "is-ok" : (ns.tone === "info" ? "is-info" : "is-warn");
    var noteIcon = allReady ? icon("i-check") : (ns.tone === "info" ? icon("i-info") : icon("i-alert"));
    var noteHtml = '<span class="bfoot-note ' + noteClass + '">' + noteIcon +
      (ns.stepLabel ? '<span class="bfoot-step">' + esc(ns.stepLabel) + "</span>" : "") +
      "<span>" + esc(ns.note) + "</span></span>";
    var ctaHtml = "";
    if (ns.cta) {
      ctaHtml = '<button type="button" class="btn btn-primary bfoot-next-btn" id="bulkNextStepBtn" data-bulk-action="next-step" title="' + esc(ns.ctaTitle || ns.cta) + '">' +
        icon(ns.ctaIcon || "i-arrow-right") + "<span>" + esc(ns.cta) + "</span>" +
        (ns.ctaCount ? '<span class="bfoot-next-count">' + ns.ctaCount.toLocaleString("en-US") + "</span>" : "") +
        (ns.ctaKey ? '<span class="btn-key" aria-hidden="true">' + renderKeys(ns.ctaKey) + "</span>" : "") +
      "</button>";
    }
    var disTitle = ns.key === "empty" ? "ยังไม่มีรายการ — เริ่มพิมพ์ชื่อผู้รับในคอลัมน์ B ก่อน"
      : (ns.key === "fill" ? "ยังมีช่องที่ต้องเติมหรือตรวจสอบก่อนจึงจะยืนยันได้"
      : (ns.key === "missing" ? "ยังขาดช่องที่ต้องกรอกเองก่อนจึงจะยืนยันได้"
      : (ns.key === "issues" ? "ต้องตรวจแก้รายการที่ไฮไลต์ก่อนจึงจะยืนยันได้" : "ยังมีแถวที่ยังไม่พร้อมก่อนจึงจะยืนยันได้")));
    // ปุ่มยืนยัน: ใช้ aria-disabled แทน disabled เพื่อให้คลิก/กด Enter แล้วพาไปขั้นถัดไปได้ (ไม่เงียบใส่ผู้ใช้)
    var confirmAttrs = 'type="button" id="bulkConfirmBtn" class="btn btn-primary bulk-confirm-btn' + (allReady ? "" : " is-locked") + '" data-bulk-action="confirm" aria-disabled="' + (allReady ? "false" : "true") + '" aria-label="ยืนยันสร้างใบฝากรวม' + (n ? " " + n + " รายการ" : "") + '"';
    if (!allReady) confirmAttrs += ' title="' + esc(disTitle) + ' · คลิกหรือกด Enter เพื่อไปขั้นถัดไป"';
    else confirmAttrs += ' title="ตรวจสอบสรุปรายการก่อนยืนยันและเปิดใบฝากรวม (Alt+Enter)"';
    actionsEl.innerHTML = noteHtml + ctaHtml +
      "<button " + confirmAttrs + ">" + icon("i-check") + "<span>ยืนยัน · ใบฝากรวม" + (n ? " · " + n.toLocaleString("en-US") + " รายการ" : "") + "</span>" +
      '<span class="btn-key" aria-hidden="true">' + renderKeys("Alt+Enter") + "</span></button>";
  }
  function pulseFillButtons() {
    if (!isBulkActive()) return;
    var els = [byId("bulkFillBtn"), byId("bulkNextStepBtn")];
    els.forEach(function (el) { if (el) el.classList.add("is-attention"); });
    if (bulkAttentionTimer) clearTimeout(bulkAttentionTimer);
    bulkAttentionTimer = setTimeout(function () {
      bulkAttentionTimer = null;
      els.forEach(function (el) { if (el) el.classList.remove("is-attention"); });
      if (rootEl) Array.prototype.forEach.call(rootEl.querySelectorAll(".is-attention"), function (nd) { nd.classList.remove("is-attention"); });
    }, 1500);
  }
  function focusFillControl() {
    var fb = byId("bulkFillBtn");
    if (!fb) return;
    try { fb.focus({ preventScroll: true }); } catch (e) { try { fb.focus(); } catch (e2) { /* noop */ } }
  }
  function startFirstRow() {
    if (!isBulkActive()) return;
    focusFirstBlankCell();
    toast("พิมพ์ชื่อผู้รับในคอลัมน์ B แถวแรกได้เลย — หรือกด “นำเข้าไฟล์” (Alt+I)", "info");
  }
  // ตอนกดยืนยันทั้งที่ยังไม่ครบ: ไม่เงียบ → บอกว่าติดอะไรและพาไปจุดที่ต้องทำต่อทันที
  function guideBlockedConfirm(analysis) {
    var ns = nextStepFor(analysis);
    if (ns.key === "empty") {
      focusFirstBlankCell();
      toast("ยังไม่มีรายการให้ยืนยัน — เริ่มพิมพ์ชื่อผู้รับในคอลัมน์ B แถวแรกก่อน (หรือกด “นำเข้าไฟล์” Alt+I)", "warn");
      return;
    }
    if (ns.key === "fill") {
      var vc = analysis.diff.valueCount, hasFilled = !!ensureBulkState().hasFilled;
      // ไม่มีค่าให้เติมอัตโนมัติ (เช่น เพิ่งนำเข้าไฟล์) → ไฮไลต์ช่องที่ต้องกรอกเองและพาไปช่องแรกทันที
      if (!hasFilled && vc === 0) { fillMissing(); return; }
      var msg = (!hasFilled && vc > 0) ? "ยังมีอีก " + vc + " ช่องที่กรอกอัตโนมัติได้ — กด “กรอกส่วนที่ขาด” (Alt+F) ก่อนยืนยัน"
        : (vc > 0 ? "มีการแก้ไข — ควรอัปเดตอีก " + vc + " ช่องก่อนยืนยัน (Alt+F)"
        : "มีการแก้ไข — กด “กรอกส่วนที่ขาด” (Alt+F) เพื่ออัปเดตช่องอ้างอิงก่อนยืนยัน");
      toast(msg, "warn");
      pulseFillButtons();
      focusFillControl();
      return;
    }
    var target = null, msg2 = "";
    if (ns.key === "missing") {
      target = firstFailedCellOf(analysis) || (analysis.issues[0] ? { rowId: analysis.issues[0].rowId, field: analysis.issues[0].field } : null);
      msg2 = "ยังขาดอีก " + analysis.failedCount + " ช่องที่ต้องกรอกเอง — ไปยังช่องแรกที่ต้องกรอกให้แล้ว";
    } else if (ns.key === "issues") {
      var iss = analysis.issues[0];
      target = iss ? { rowId: iss.rowId, field: iss.field } : null;
      msg2 = "เหลืออีก " + analysis.issues.length + " จุดต้องตรวจแก้ — ไปยังจุดแรกให้แล้ว";
    } else {
      var rid = firstPendingRowIdOf(analysis);
      target = rid ? { rowId: rid, field: "name" } : null;
      msg2 = "ยังมีอีก " + analysis.pendingCount + " แถวที่ยังไม่พร้อม — ไปยังแถวแรกที่ต้องแก้ให้แล้ว";
    }
    toast(msg2, "warn");
    if (target) focusCell(target.rowId, target.field, { select: false });
  }
  // ปุ่ม CTA “ขั้นถัดไป” ใน footer — ทำต่อทันทีตามสถานะ
  function runNextStep() {
    if (!isBulkActive()) return;
    var analysis = getBulkAnalysis(ensureBulkState());
    var ns = nextStepFor(analysis);
    if (ns.key === "empty") { startFirstRow(); return; }
    if (ns.key === "fill") {
      fillMissing();
      // เติมจนครบแล้วปุ่มใน footer ถูกวาดใหม่ (โฟกัสหลุด) → พาโฟกัสไปปุ่มขั้นถัดไปให้กดต่อได้ทันที
      var ae = document.activeElement;
      if (!ae || ae === document.body) {
        var after = getBulkAnalysis(ensureBulkState());
        var nb = after.allReady ? byId("bulkConfirmBtn") : byId("bulkNextStepBtn");
        if (nb) { try { nb.focus({ preventScroll: true }); } catch (e) { /* noop */ } }
      }
      return;
    }
    guideBlockedConfirm(analysis);
  }
  function captureSheetState() {
    var wrap = byId("bulkSheetWrap");
    var out = { scrollTop: wrap ? wrap.scrollTop : 0, scrollLeft: wrap ? wrap.scrollLeft : 0, focus: null };
    var ae = document.activeElement;
    if (ae && ae.closest && ae.closest("#bulkBody") && ae.getAttribute("data-row-id") && ae.getAttribute("data-field")) {
      var f = { rowId: ae.getAttribute("data-row-id"), field: ae.getAttribute("data-field"), selStart: null, selEnd: null };
      try { if (typeof ae.selectionStart === "number") { f.selStart = ae.selectionStart; f.selEnd = ae.selectionEnd; } } catch (err) { /* noop */ }
      out.focus = f;
    }
    return out;
  }
  var bulkRendering = false;
  function renderBulk(opts) {
    opts = opts || {};
    if (!isBulkActive()) return;
    cancelBulkRefresh();
    var wrap = byId("bulkSheetWrap"), body = byId("bulkBody");
    if (!wrap || !body) return;
    var bulk = ensureBulkState();
    var captured = opts.resetScroll ? null : captureSheetState();
    var targetTop = opts.resetScroll ? 0 : (opts.scrollTop != null ? opts.scrollTop : (captured ? captured.scrollTop : wrap.scrollTop));
    var targetLeft = opts.resetScroll ? 0 : (opts.scrollLeft != null ? opts.scrollLeft : (captured ? captured.scrollLeft : wrap.scrollLeft));
    ensureBufferRows(bulk);
    var analysis = analyzeBulk(bulk);
    setBulkAnalysisCache(bulk, analysis);
    var pinned = opts.pinnedIndex != null ? opts.pinnedIndex : (captured && captured.focus ? rowIndexById(captured.focus.rowId) : bulkPinnedActiveIndex());
    var win = planBulkWindow(wrap, bulk.rows.length, targetTop, null, pinned);
    renderBulkWindow(analysis, win, { scrollTop: targetTop, scrollLeft: targetLeft, useFlash: opts.useFlash, restoreFocus: opts.preserveFocus && captured ? captured.focus : null });
    if (opts.resetScroll) { wrap.scrollTop = 0; wrap.scrollLeft = 0; }
    // วัดความสูงแถวจริงหลังเรนเดอร์แรก (กัน CSS คลาดเคลื่อนเล็กน้อย) — ถ้าไม่ตรงกับค่าที่ใช้คำนวณ spacer ให้ปรับและวาดใหม่หนึ่งครั้ง
    var firstRow = body.querySelector("tr.bulk-row");
    if (firstRow) {
      var measured = firstRow.getBoundingClientRect().height;
      if (measured > 0 && Math.abs(measured - bulkRowHeight) > 0.6) {
        bulkRowHeight = Math.round(measured * 100) / 100;
        var topNow = wrap.scrollTop, leftNow = wrap.scrollLeft;
        var win2 = planBulkWindow(wrap, bulk.rows.length, topNow, null, pinned);
        renderBulkWindow(analysis, win2, { scrollTop: topNow, scrollLeft: leftNow, useFlash: opts.useFlash, restoreFocus: opts.preserveFocus && captured ? captured.focus : null });
      }
    }
    ensureRangeValid(analysis);
    paintRangeHighlight(rangeDrag && rangeDrag.preview ? rangeDrag.preview : rangeSel);
    paintStatus(analysis);
    paintIssues(analysis);
    paintPager(bulk.rows.length, analysis.dataCount);
    paintStatsAndActions(analysis);
    paintRangeBar(analysis);
    paintOnboard(analysis);
  }

  /* ---------------------------------------------------------------------- *
   * Focus + keyboard navigation
   * ---------------------------------------------------------------------- */
  function focusCell(rowId, field, opts) {
    opts = opts || {};
    var sel = '#bulkBody [data-row-id="' + rowId + '"][data-field="' + field + '"]';
    var el = document.querySelector(sel);
    if (!isBulkActive()) return false;
    var ridx = rowIndexById(rowId);
    // แถวอยู่นอกช่วงที่เรนเดอร์ (virtual scroll) → เลื่อนตารางไปแถวนั้นแล้ววาดใหม่ก่อนโฟกัส
    if (!el && ridx !== -1) {
      var wrap0 = byId("bulkSheetWrap");
      var targetTop = wrap0 ? bulkVW().scrollTopForIndex(ridx, { rowH: bulkRowHeight, viewH: bulkViewportHeight(wrap0), headerH: bulkHeaderHeight(wrap0), scrollTop: wrap0.scrollTop, total: ensureBulkState().rows.length }) : 0;
      renderBulk({ scrollTop: targetTop, scrollLeft: wrap0 ? wrap0.scrollLeft : 0, preserveFocus: false, pinnedIndex: ridx });
      el = document.querySelector(sel);
    }
    if (!el) return false;
    try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
    var wrap = byId("bulkSheetWrap");
    if (wrap && ridx !== -1) {
      var wantTop = bulkVW().scrollTopForIndex(ridx, { rowH: bulkRowHeight, viewH: bulkViewportHeight(wrap), headerH: bulkHeaderHeight(wrap), scrollTop: wrap.scrollTop, total: ensureBulkState().rows.length });
      if (Math.abs(wantTop - wrap.scrollTop) > 1) {
        wrap.scrollTop = wantTop;
        syncBulkWindowToScroll();
      }
    }
    if (opts.select && typeof el.select === "function") { try { el.select(); } catch (err3) { /* noop */ } }
    return true;
  }
  function isBulkGridControl(t) {
    return !!(t && t.classList && (t.classList.contains("bulk-input") || t.classList.contains("bulk-select")) && t.closest && t.closest("#bulkBody"));
  }
  function moveGridHorizontal(t, dir) {
    var bulk = ensureBulkState(), rows = bulk.rows;
    var rIdx = rowIndexById(t.getAttribute("data-row-id")), fIdx = FIELDS.indexOf(t.getAttribute("data-field"));
    var total = rows.length * FIELDS.length;
    if (rIdx === -1 || fIdx === -1 || !total) return false;
    var pos = (((rIdx * FIELDS.length + fIdx + dir) % total) + total) % total;
    return focusCell(rows[Math.floor(pos / FIELDS.length)].id, FIELDS[pos % FIELDS.length], { select: true });
  }
  function moveGridVertical(t, dir) {
    var bulk = ensureBulkState(), rows = bulk.rows;
    var rIdx = rowIndexById(t.getAttribute("data-row-id")), field = t.getAttribute("data-field");
    if (rIdx === -1 || FIELDS.indexOf(field) === -1) return false;
    var ni = rIdx + dir;
    if (ni < 0 || ni >= rows.length) return false;
    return focusCell(rows[ni].id, field, { select: true });
  }
  function focusFirstBlankCell() {
    var rows = ensureBulkState().rows;
    for (var i = 0; i < rows.length; i++) {
      for (var j = 0; j < FIELDS.length; j++) {
        if (rows[i].cells[FIELDS[j]].v === "" && focusCell(rows[i].id, FIELDS[j], { select: false })) return true;
      }
    }
    return false;
  }

  function isAltLetter(e, letter, extraThai) {
    if (!e || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    var L = String(letter || "").toUpperCase();
    if (!/^[A-Z]$/.test(L)) return false;
    if (e.code === "Key" + L) return true;
    var vk = L.charCodeAt(0);
    if (e.keyCode === vk || e.which === vk) return true;
    var k = String(e.key || "");
    if (k.length === 1) {
      if (k.toUpperCase() === L) return true;
      if (extraThai && extraThai.indexOf(k) !== -1) return true;
    }
    return B.keyCharToLatin(k) === L;
  }
  // Alt+Shift+ตัวอักษร (ใช้กับ Alt+Shift+C = All clear) — รองรับแป้นไทย/อังกฤษ และ CapsLock ค้าง
  function isAltShiftLetter(e, letter, extraThai) {
    if (!e || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
    var L = String(letter || "").toUpperCase();
    if (!/^[A-Z]$/.test(L)) return false;
    if (e.code === "Key" + L) return true;
    var vk = L.charCodeAt(0);
    if (e.keyCode === vk || e.which === vk) return true;
    var k = String(e.key || "");
    if (k.length === 1) {
      if (k.toUpperCase() === L) return true;
      if (extraThai && extraThai.indexOf(k) !== -1) return true;
    }
    return B.keyCharToLatin(k) === L;
  }
  function isAltShiftC(e) { return isAltShiftLetter(e, "C", ["แ", "ฉ"]); }

  /* ---------------------------------------------------------------------- *
   * Actions: fill / delete / input / blur
   * ---------------------------------------------------------------------- */
  var sheetPointerDown = false, pendingBlurRender = false;
  function fillMissing() {
    if (!isBulkActive()) return;
    clearRangeSelection({});
    var bulk = ensureBulkState();
    var ids = dataRowIds(bulk.rows);
    var idList = Object.keys(ids);
    if (!idList.length) {
      toast("ยังไม่มีข้อมูลในตาราง — เริ่มกรอกชื่อ – นามสกุลในแถวแรกก่อน", "warn");
      if (bulk.rows[0]) focusCell(bulk.rows[0].id, "name", { select: false });
      return;
    }
    var sim = simulateFill(bulk.rows);
    var diff = diffRows(bulk.rows, sim.rows, ids);
    var valueCount = diff.valueCount, failed = sim.failed;
    bulk.rows = sim.rows;
    bulk.rows.forEach(function (r) {
      if (!ids[r.id]) return;
      FIELDS.forEach(function (k) { r.cells[k].touched = true; });
    });
    bulk.hasFilled = true;
    bulk.flash = diff.valueKeys;
    invalidateBulkAnalysis();
    ensureBufferRows(bulk);
    refreshBulkNow({ useFlash: true });
    // refreshBulkNow เพิ่งวิเคราะห์และเก็บ cache ไว้ → ใช้ผลนั้นต่อ (ไม่ต้อง analyzeBulk ซ้ำอีกรอบ)
    var after = getBulkAnalysis(bulk);
    var firstFailed = null;
    if (failed > 0) {
      for (var i = 0; i < bulk.rows.length && !firstFailed; i++) {
        var r = bulk.rows[i];
        if (!ids[r.id]) continue;
        for (var j = 0; j < IMPORT_FIELDS.length; j++) {
          if (r.cells[IMPORT_FIELDS[j]].failed) { firstFailed = { rowId: r.id, field: IMPORT_FIELDS[j] }; break; }
        }
        if (!firstFailed && r.cells.arTracking && r.cells.arTracking.failed) firstFailed = { rowId: r.id, field: "barcode" };
      }
    }
    if (!firstFailed && after.issues.length) firstFailed = { rowId: after.issues[0].rowId, field: after.issues[0].field };
    if (firstFailed) focusCell(firstFailed.rowId, firstFailed.field, { select: false });
    if (valueCount > 0) {
      if (failed > 0) toast("เติมอัตโนมัติ " + valueCount + " ช่อง · ยังขาดอีก " + failed + " ช่องที่ต้องกรอกเอง", "warn");
      else if (after.issues.length > 0) toast("เติมอัตโนมัติ " + valueCount + " ช่อง แต่ยังมีอีก " + after.issues.length + " จุดที่ต้องตรวจแก้", "warn");
      else toast("เติมอัตโนมัติ " + valueCount + " ช่องเรียบร้อย — ตรวจสอบยอดค่าบริการแล้วกด “ยืนยัน · ใบฝากรวม”", "success");
    } else if (failed > 0) toast("ยังขาดอีก " + failed + " ช่องที่ต้องกรอกเอง — ระบบไฮไลต์ช่องสีเหลืองไว้ให้แล้ว", "warn");
    else if (after.issues.length > 0) toast("ยังมีอีก " + after.issues.length + " จุดที่ต้องตรวจแก้ — ดูแถบ “ต้องตรวจแก้” ด้านล่างตาราง", "warn");
    else toast("ทุกช่องครบถ้วนแล้ว — ไม่มีส่วนที่ขาดให้เติม", "success");
    setTimeout(function () {
      if (bulkState) bulkState.flash = {};
      Array.prototype.forEach.call(document.querySelectorAll("#bulkBody .bulk-cell.is-new"), function (el) { el.classList.remove("is-new"); });
    }, 1250);
  }
  function deleteRow(rowId) {
    clearRangeSelection({});
    var bulk = ensureBulkState(), rows = bulk.rows;
    var idx = rowIndexById(rowId);
    if (idx === -1) return;
    var wasData = rowHasAnything(rows[idx]);
    var rowNo = idx + 1;
    rows.splice(idx, 1);
    if (!rows.length) rows.push(makeRow());
    ensureBufferRows(bulk);
    var target = rows[Math.min(idx, rows.length - 1)];
    renderBulk({ preserveFocus: false });
    if (target) focusCell(target.id, "name", { select: false });
    if (wasData) toast("ลบแถวที่ " + rowNo + " แล้ว — กด “กรอกส่วนที่ขาด” เพื่ออัปเดตช่องที่อ้างอิงแถวนั้น", "warn");
  }
  function filterChars(raw, caret, allow) {
    var out = "";
    for (var i = 0; i < raw.length; i++) { var ch = raw[i]; if (allow(ch, out)) out += ch; }
    var pos = Math.max(0, Math.min(caret == null ? raw.length : caret, raw.length));
    var kept = 0, built = "";
    for (var j = 0; j < pos; j++) { var c2 = raw[j]; if (allow(c2, built)) { built += c2; kept += 1; } }
    return { value: out, caret: kept };
  }
  function handleBulkInput(input) {
    if (!isBulkActive() || !input) return;
    var bulk = ensureBulkState();
    var row = findRowById(input.getAttribute("data-row-id"));
    var field = input.getAttribute("data-field");
    if (!row || !field || !row.cells[field]) return;
    var raw = input.value, caret = input.selectionStart == null ? raw.length : input.selectionStart, newVal = raw;
    if (field === "postcode") {
      var fp = filterChars(raw, caret, function (ch, out) { return /\d/.test(ch) && out.length < 5; });
      newVal = fp.value;
      if (newVal !== raw) { input.value = newVal; try { input.setSelectionRange(fp.caret, fp.caret); } catch (e) { /* noop */ } }
    } else if (field === "weight") {
      var fw = filterChars(raw, caret, function (ch, out) { return out.length < 8 && (/\d/.test(ch) || (ch === "." && out.indexOf(".") === -1 && out.length > 0)); });
      newVal = fw.value;
      if (newVal !== raw) { input.value = newVal; try { input.setSelectionRange(fw.caret, fw.caret); } catch (e2) { /* noop */ } }
    } else if (field === "barcode") {
      var upper = B.toEnglishUpper(raw);
      var fb = filterChars(upper, caret, function (ch, out) { return /[A-Z0-9 ]/.test(ch) && out.length < 22; });
      newVal = fb.value;
      if (newVal !== input.value) { input.value = newVal; try { input.setSelectionRange(fb.caret, fb.caret); } catch (e3) { /* noop */ } }
    } else if (field === "name") newVal = raw.slice(0, 80);
    else return;
    var c = row.cells[field];
    if (rangeSel && rangeSel.mode === "type" && rangeSel.field === field && rangeSel.rowIds.indexOf(row.id) !== -1) {
      // ลากคลุมหลายช่องไว้: ค่าที่พิมพ์ช่องเดียวเปลี่ยนทุกช่องที่เลือกพร้อมกัน
      rangeSel.rowIds.forEach(function (rid) {
        var rr = findRowById(rid);
        if (!rr || !rr.cells[field]) return;
        var cc = rr.cells[field];
        cc.v = newVal; cc.auto = false; cc.fromRowId = null; cc.fromBarcode = null; cc.fromSeed = false; cc.failed = false; cc.touched = false;
      });
    } else {
      c.v = newVal; c.auto = false; c.fromRowId = null; c.fromBarcode = null; c.fromSeed = false; c.failed = false; c.touched = false;
    }
    invalidateBulkAnalysis();
    ensureBufferRows(bulk);
    scheduleBulkRefresh(70);
  }
  function scheduleBlurRender() {
    if (sheetPointerDown) { pendingBlurRender = true; return; }
    scheduleBulkRefresh(25);
  }
  function endSheetPointer() {
    if (!sheetPointerDown) return;
    sheetPointerDown = false;
    if (pendingBlurRender) {
      pendingBlurRender = false;
      scheduleBulkRefresh(25);
    }
  }
  function normalizeCellOnBlur(field, c) {
    var changed = false;
    if (!c.touched) { c.touched = true; changed = true; }
    if (field === "barcode" && c.v.trim() !== "") {
      var compact = compactBarcode(c.v); var parsed = B.parseBarcode(compact);
      var formatted = parsed.ok ? B.formatTrackingCode(parsed.code) : B.toEnglishUpper(c.v).trim();
      if (formatted !== c.v) { c.v = formatted; changed = true; }
    } else if (field === "weight" && c.v !== "") {
      var normRaw = c.v.replace(/\.$/, ""); var wNorm = Number(normRaw);
      if (normRaw !== "" && Number.isFinite(wNorm) && String(wNorm) !== c.v) { c.v = String(wNorm); changed = true; }
    } else if (field === "name" && c.v !== c.v.trim()) { c.v = c.v.trim(); changed = true; }
    return changed;
  }
  function commitRangeOnBlur(rowId, field) {
    if (!rangeSel || rangeSel.mode !== "type" || rangeSel.field !== field) return false;
    if (rangeSel.rowIds.indexOf(rowId) === -1) return false;
    var ids = rangeSel.rowIds.slice();
    rangeSel = null;
    ids.forEach(function (rid) {
      var rr = findRowById(rid);
      if (!rr || !rr.cells[field]) return;
      normalizeCellOnBlur(field, rr.cells[field]);
    });
    invalidateBulkAnalysis();
    paintRangeHighlight(null);
    var bar = byId("bulkRangeBar");
    if (bar) { bar.hidden = true; bar.innerHTML = ""; rangeBarCache = ""; }
    scheduleBlurRender();
    return true;
  }
  function handleCellBlur(el) {
    if (!isBulkActive() || !el) return;
    if (bulkRendering || !el.isConnected) return;
    var row = findRowById(el.getAttribute("data-row-id")), field = el.getAttribute("data-field");
    if (!row || !field || !row.cells[field]) return;
    if (commitRangeOnBlur(row.id, field)) return;
    if (normalizeCellOnBlur(field, row.cells[field])) { invalidateBulkAnalysis(); scheduleBlurRender(); }
  }
  /* ---------------------------------------------------------------------- *
   * Confirm deposit -> add to main app bill
   * ---------------------------------------------------------------------- */
  function bulkSpecsFromAnalysis(analysis) {
    return analysis.dataRows.map(function (row) {
      var vals = valuesOf(row), fee = analysis.rowFees[row.id], meta = fee.meta;
      var arText = fee.ar === "NONE" ? "" : " · " + AR_OPTIONS[fee.ar].short;
      var weightText = formatGramNumber(fee.weightG) + " กรัม";
      var lines = (fee.quote && fee.quote.lines ? fee.quote.lines : []).map(function (l) { return { label: l.label, amountSatang: l.amountSatang }; });
      var destText = vals.postcode + (fee.area && fee.area.label ? " · " + fee.area.label : "");
      return {
        serviceId: meta.svc, title: meta.billTitle,
        subtitle: weightText + " · " + vals.postcode + arText,
        priceSatang: fee.satang, lines: lines,
        info: {
          recipient: vals.name.trim(), recipientLabel: "ผู้รับ",
          tracking: formatBarcode(vals.barcode), arTracking: vals.arTracking || "",
          showTracking: true, weightText: weightText, destinationText: destText, typeText: ""
        },
        // ข้อมูลสำหรับพิมพ์ใบเสร็จแบบย่อ (รวมช่วงบาร์โค้ด) + ใบรับฝากรวม A4 — เก็บติดไปกับรายการในบิล/ใบเสร็จ
        bulk: {
          barcode: compactBarcode(vals.barcode),
          name: vals.name.trim(),
          postcode: vals.postcode,
          weightG: fee.weightG,
          ar: fee.ar,
          arTracking: compactBarcode(vals.arTracking || "")
        }
      };
    });
  }
  /* ---------------------------------------------------------------------- *
   * All clear (ล้างข้อมูลทั้งหมดในตาราง) — ปุ่ม / Alt+Shift+C
   * ---------------------------------------------------------------------- */
  function openClearAllDialog() {
    if (!isBulkActive() || !bulkClearDialog || bulkClearDialog.open) return;
    if (anyBulkDialogOpen()) return;
    var bulk = ensureBulkState();
    var analysis = getBulkAnalysis(bulk);
    var n = analysis.dataCount;
    if (n === 0) { toast("ไม่มีข้อมูลในตารางให้ล้าง — ตารางว่างอยู่แล้ว", "warn"); return; }
    var ae = document.activeElement;
    clearReturnFocus = null;
    if (ae && ae.closest && ae.closest("#bulkBody") && ae.getAttribute("data-row-id") && ae.getAttribute("data-field")) {
      clearReturnFocus = { kind: "grid", rowId: ae.getAttribute("data-row-id"), field: ae.getAttribute("data-field") };
    } else if (ae && ae.closest && rootEl && ae.closest("#bulkPage") && ae !== document.body) {
      clearReturnFocus = { kind: "el", el: ae };
    }
    clearRangeSelection({});
    pendingBlurRender = false;
    clearCtx = { count: n, weight: analysis.totalWeight };
    bulkClearDialog.innerHTML =
      '<div class="modal-head"><h2 id="bulkClearTitle" class="modal-title">ล้างข้อมูลทั้งหมด?</h2>' +
        '<button type="button" class="icon-btn" data-clear-close aria-label="ปิด" title="กลับไปแก้ไข (Esc)">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body">' +
        '<p class="modal-lead">ลบข้อมูลทุกช่องในตาราง <strong>' + n + " รายการ</strong> แล้วเริ่มตารางใหม่ (" + BUFFER_BLANKS + " แถวว่าง) — รายการที่ยังไม่ยืนยันจะหายไป</p>" +
        '<div class="bulk-confirm-sum">' +
          '<div class="sum-row"><span>รายการที่จะลบ</span><span>' + n + " รายการ</span></div>" +
          '<div class="sum-row"><span>น้ำหนักรวม</span><span>' + formatGramNumber(analysis.totalWeight) + " กรัม</span></div>" +
        "</div>" +
        '<div class="bulk-mock-note">' + icon("i-alert") + "<span>ลบแล้วกู้คืนไม่ได้ · ตัวเลือกการคิดค่าบริการ (ไปรษณีย์ / เชื้อเพลิง / ร้านค้า) ไม่เปลี่ยน</span></div>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-clear-close><span>กลับไปแก้ไข</span><span class="btn-key">' + renderKeys("Esc") + "</span></button>" +
          '<button type="button" class="btn btn-danger" data-clear-accept><span>' + icon("i-trash") + "ล้างทั้งหมด</span>" +
            '<span class="btn-key" aria-hidden="true">' + renderKeys("Enter") + "</span></button>" +
        "</div>" +
      "</div>";
    // ไม่ล็อกโฟกัสที่ปุ่มใด ๆ: Enter = ยืนยันล้างทั้งหมด, Esc = กลับไปแก้ไข
    bulkClearDialog.setAttribute("tabindex", "-1");
    bulkClearDialog.returnValue = "";
    bulkClearDialog.showModal();
    try { bulkClearDialog.focus({ preventScroll: true }); } catch (e) { try { bulkClearDialog.focus(); } catch (e2) { /* noop */ } }
  }
  function restoreClearFocus(backTo) {
    if (!isBulkActive()) return;
    var restored = false;
    if (backTo && backTo.kind === "grid" && findRowById(backTo.rowId)) restored = focusCell(backTo.rowId, backTo.field, { select: false });
    else if (backTo && backTo.kind === "el" && backTo.el && backTo.el.isConnected) { try { backTo.el.focus({ preventScroll: true }); restored = true; } catch (e1) { /* noop */ } }
    if (!restored) {
      var cb = byId("bulkClearAllBtn");
      if (cb && !cb.disabled) { try { cb.focus({ preventScroll: true }); restored = true; } catch (e2) { /* noop */ } }
    }
    if (!restored) focusFirstBlankCell();
  }
  function applyClearAll(cc) {
    if (!isBulkActive()) return;
    pendingBlurRender = false;
    resetRangeState();
    bulkState = createBulkState(makeBlankRows(BUFFER_BLANKS), false);
    clearBulkDraft();
    ensureBufferRows(bulkState);
    resetBulkVirtualState();
    renderBulk({ resetScroll: true, preserveFocus: false });
    focusFirstBlankCell();
    toast("ล้างข้อมูลทั้งหมดแล้ว — เริ่มตารางใหม่ " + BUFFER_BLANKS + " แถวว่าง", "success");
  }

  function openConfirmDialog() {
    if (!isBulkActive() || bulkConfirmDialog.open) return;
    var analysis = getBulkAnalysis(ensureBulkState());
    if (!analysis.allReady) {
      guideBlockedConfirm(analysis);
      return;
    }
    var items = bulkSpecsFromAnalysis(analysis);
    // เพดานรายการต่อใบฝากรวม (กันเอกสารยาวเกินไป/เบราว์เซอร์ค้าง)
    var DOC_ITEMS_MAX = 2000;
    if (items.length > DOC_ITEMS_MAX) {
      toast("มี " + items.length.toLocaleString("en-US") + " รายการ เกินกำหนดสูงสุด " + DOC_ITEMS_MAX.toLocaleString("en-US") +
        " รายการต่อใบฝากรวม — กรุณาแบ่งเป็นหลายใบฝากรวม", "error");
      return;
    }
    confirmCtx = { items: items, total: analysis.totalFee, weight: analysis.totalWeight };
    bulkConfirmDialog.innerHTML =
      '<div class="modal-head"><h2 id="bulkConfirmTitle" class="modal-title">ยืนยันสร้างใบฝากรวม?</h2>' +
        '<button type="button" class="icon-btn" data-confirm-close aria-label="ปิด">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body">' +
        '<p class="modal-lead">รายการด้านล่างจะถูกบันทึกเป็นใบฝากรวม <strong>' + items.length + " รายการ</strong> · รวมค่าบริการ <strong>" + baht(analysis.totalFee) + "</strong> — กดยืนยันแล้วระบบจะเปิดหน้าใบฝากรวมสำหรับพิมพ์กระดาษ A4 ทันที</p>" +
        '<ul class="bulk-confirm-list" aria-label="รายการในใบฝากรวม">' + items.slice(0, 200).map(function (it, i) {
          var sub = (it.info && it.info.weightText ? it.info.weightText : "") + (it.info && it.info.destinationText ? " · " + it.info.destinationText : "") + (it.info && it.info.arTracking ? " · AR " + it.info.arTracking : "");
          return '<li class="bulk-confirm-item"><span class="ci-num">' + (i + 1) + '</span><div class="ci-body"><div class="ci-name">' + esc(it.info.recipient) + '</div><div class="ci-sub">' + esc(sub) + '</div></div><span class="ci-price">' + baht(it.priceSatang) + "</span></li>";
        }).join("") + "</ul>" +
        (items.length > 200 ? '<p class="hint bulk-confirm-more">' + icon("i-info") + "<span>แสดงตัวอย่าง " + Math.min(200, items.length).toLocaleString("en-US") + " รายการแรกจากทั้งหมด " + items.length.toLocaleString("en-US") + " รายการ — รายการที่เหลือจะแสดงครบในใบฝากรวม</span></p>" : "") +
        '<div class="bulk-confirm-sum">' +
          '<div class="sum-row"><span>จำนวนรายการ</span><span>' + items.length + " รายการ</span></div>" +
          '<div class="sum-row"><span>น้ำหนักรวม</span><span>' + formatGramNumber(analysis.totalWeight) + " กรัม</span></div>" +
          '<div class="sum-due"><span>ค่าบริการรวม</span><strong>' + baht(analysis.totalFee) + "</strong></div>" +
        "</div>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-confirm-close><span>กลับไปแก้ไข</span><span class="btn-key">' + renderKeys("Esc") + "</span></button>" +
          '<button type="button" class="btn btn-primary" data-confirm-accept><span>' + icon("i-check") + "ยืนยัน · เปิดใบฝากรวม</span>" +
            '<span class="btn-key" aria-hidden="true">' + renderKeys("Enter") + "</span></button>" +
        "</div>" +
      "</div>";
    // ไม่ล็อกโฟกัสที่ปุ่มใด ๆ: Enter = ยืนยันเปิดใบฝากรวม, Esc = กลับไปแก้ไข; ถ้า Tab ไปโฟกัสปุ่มเองค่อยใช้ปุ่มนั้น
    var ae = document.activeElement;
    confirmReturnFocus = null;
    if (ae && ae.closest && ae.closest("#bulkBody") && ae.getAttribute("data-row-id") && ae.getAttribute("data-field")) {
      confirmReturnFocus = { kind: "grid", rowId: ae.getAttribute("data-row-id"), field: ae.getAttribute("data-field") };
    } else if (ae && ae.closest && rootEl && ae.closest("#bulkPage") && ae !== document.body) {
      confirmReturnFocus = { kind: "el", el: ae };
    }
    bulkConfirmDialog.setAttribute("tabindex", "-1");
    bulkConfirmDialog.returnValue = "";
    bulkConfirmDialog.showModal();
    try { bulkConfirmDialog.focus({ preventScroll: true }); } catch (e) { try { bulkConfirmDialog.focus(); } catch (e2) { /* noop */ } }
  }
  function applyConfirm(confirm) {
    if (!confirm || !confirm.items) return;
    clearRangeSelection({});
    // 23BULK POST: ไม่มีการเพิ่มเข้าบิล/คิดเงิน — ส่งรายการให้ app เปิดหน้าตัวอย่างใบฝากรวมสำหรับพิมพ์ A4
    // เก็บข้อมูลในตารางและร่างไว้ก่อน เผื่อผู้ใช้กลับมาแก้หรือพิมพ์ซ้ำ
    if (ctx && typeof ctx.confirmBulk === "function") ctx.confirmBulk(confirm);
  }

  /* ---------------------------------------------------------------------- *
   * Leave confirmation (Esc / back / browser back / hash guard)
   * ---------------------------------------------------------------------- */
  function requestLeave() {
    if (!isBulkActive() || !bulkLeaveDialog || bulkLeaveDialog.open || (bulkClearDialog && bulkClearDialog.open)) return;
    pendingBlurRender = false;
    var analysis = getBulkAnalysis(ensureBulkState());
    var n = analysis.dataCount;
    var ae = document.activeElement;
    leaveReturnFocus = null;
    if (ae && ae.closest && ae.closest("#bulkBody") && ae.getAttribute("data-row-id") && ae.getAttribute("data-field")) {
      leaveReturnFocus = { kind: "grid", rowId: ae.getAttribute("data-row-id"), field: ae.getAttribute("data-field") };
    } else if (ae && ae.closest && ae.closest("#bulkPage") && ae !== document.body) {
      leaveReturnFocus = { kind: "el", el: ae };
    }
    var note = n > 0
      ? "ในตารางมี <b>" + n + " รายการ</b> ที่ยังไม่ได้ยืนยันรับฝาก — ถ้าออกตอนนี้ข้อมูลในตารางจะหายไปและไม่ถูกเพิ่มเข้าบิล"
      : "ยังไม่มีรายการในตาราง — ถ้าออกตอนนี้จะกลับไปหน้า CA POS";
    bulkLeaveDialog.innerHTML =
      '<div class="modal-head"><h2 id="bulkLeaveTitle" class="modal-title">ออกจากหน้ารับฝากจำนวนมาก?</h2>' +
        '<button type="button" class="icon-btn" data-leave-action="stay" aria-label="อยู่ต่อ (ปิดหน้าต่าง)" title="อยู่ต่อ (Esc)">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body">' +
        '<p class="modal-lead">หน้านี้ใช้สำหรับกรอกรับฝากหลายรายการในครั้งเดียว — โปรดยืนยันว่าต้องการออกจากหน้านี้จริง ๆ</p>' +
        '<div class="bulk-mock-note">' + icon("i-alert") + "<span>" + note + "</span></div>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-leave-action="stay"><span>อยู่ต่อ</span><span class="btn-key">' + renderKeys("Esc") + "</span></button>" +
          '<button type="button" class="btn btn-danger" data-leave-action="leave"><span>' + icon("i-arrow-left") + "ออกจากหน้านี้</span></button>" +
        "</div>" +
      "</div>";
    bulkLeaveDialog.returnValue = "";
    bulkLeaveDialog.showModal();
    var stayBtn = bulkLeaveDialog.querySelector(".modal-actions [data-leave-action='stay']");
    if (stayBtn) { try { stayBtn.focus({ preventScroll: true }); } catch (e) { try { stayBtn.focus(); } catch (e2) { /* noop */ } } }
  }
  function restoreLeaveFocus(backTo) {
    if (!isBulkActive()) return;
    var restored = false;
    if (backTo && backTo.kind === "grid" && findRowById(backTo.rowId)) {
      restored = focusCell(backTo.rowId, backTo.field, { select: false });
    } else if (backTo && backTo.kind === "el" && backTo.el && backTo.el.isConnected) {
      try { backTo.el.focus({ preventScroll: true }); restored = true; } catch (e1) { try { backTo.el.focus(); restored = true; } catch (e2) { /* noop */ } }
    }
    if (!restored && rootEl) {
      var fb = rootEl.querySelector('.bulk-top [data-bulk-action="back"]');
      if (fb) { try { fb.focus({ preventScroll: true }); } catch (e3) { /* noop */ } }
    }
  }
  function closeLeaveDialog(rv) {
    if (bulkLeaveDialog && bulkLeaveDialog.open) bulkLeaveDialog.close(rv || "stay");
  }

  /* ---------------------------------------------------------------------- *
   * Import module (universal: local Excel/CSV/Word · Gemini for image/PDF)
   * ---------------------------------------------------------------------- */
  var importCtx = null, importSeq = 0, importLibPromises = {}, zipEngine = null;
  var IMPORT_KEY_STORAGE = "caBulk.geminiApiKey";
  var IMPORT_ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,.xlsx,.xls,.csv,.docx,.doc,image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword";
  var IMPORT_TEMPLATE_FALLBACK = "ชื่อผู้รับ,รหัสไปรษณีย์\r\nสมชาย ใจดี,10110\r\nสมหญิง ใจดี,10250\r\nณัฐพล ใจดี,50000\r\n";
  function makeImportErr(kind, message) { var e = new Error(message || "เกิดข้อผิดพลาด"); e.kind = kind || "error"; return e; }
  function loadScriptOnce(src) {
    if (importLibPromises[src]) return importLibPromises[src];
    importLibPromises[src] = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src; s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { delete importLibPromises[src]; try { s.remove(); } catch (e) { /* noop */ } reject(makeImportErr("lib_load", "โหลดตัวช่วย (" + src + ") ไม่สำเร็จ")); };
      document.head.appendChild(s);
    });
    return importLibPromises[src];
  }
  async function ensureImportLib(which) {
    if (which === "core") { if (!window.CABulkImport) await loadScriptOnce("assets/js/bulk-import-core.js"); return; }
    if (which === "zipcode") {
      if (!window.CA_ZIPCODE_DB) await loadScriptOnce("assets/js/zipcode-db.js");
      if (!window.CAZipcode) await loadScriptOnce("assets/js/zipcode.js");
      return;
    }
    if (which === "xlsx") { if (!window.XLSX) await loadScriptOnce("assets/js/vendor/xlsx.full.min.js"); return; }
    if (which === "mammoth") { if (!window.mammoth) await loadScriptOnce("assets/js/vendor/mammoth.browser.min.js"); }
  }
  function readFileBuffer(file) {
    if (file && typeof file.arrayBuffer === "function") return file.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(makeImportErr("read_error", "อ่านไฟล์จากเครื่องไม่สำเร็จ")); };
      fr.readAsArrayBuffer(file);
    });
  }
  function imageMimeOf(name, type) {
    var m = String(type || "").toLowerCase(); if (m === "image/jpg") m = "image/jpeg";
    if (/^image\/(jpeg|png|webp|heic|heif)$/.test(m)) return m;
    var ext = ((/\.([a-z0-9]+)$/i.exec(String(name || "")) || [])[1] || "").toLowerCase();
    return ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" })[ext] || "image/jpeg";
  }
  async function maybeDownscaleImage(file, buffer) {
    var mime = imageMimeOf(file && file.name, file && file.type);
    if (mime === "image/heic" || mime === "image/heif") return { buffer: buffer, mime: mime };
    if (typeof createImageBitmap !== "function" || typeof document.createElement !== "function") return { buffer: buffer, mime: mime };
    var MAX_SIDE = 1800;
    try {
      var blob = new Blob([buffer], { type: mime });
      var bmp = await createImageBitmap(blob);
      var w = bmp.width, h = bmp.height;
      if (Math.max(w, h) <= 2000 && (buffer.byteLength || 0) <= 2.5 * 1024 * 1024) { try { bmp.close(); } catch (e0) { /* noop */ } return { buffer: buffer, mime: mime }; }
      var scale = Math.min(1, MAX_SIDE / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      var canvas = document.createElement("canvas"); canvas.width = cw; canvas.height = ch;
      var g = canvas.getContext("2d"); if (!g) return { buffer: buffer, mime: mime };
      g.fillStyle = "#ffffff"; g.fillRect(0, 0, cw, ch); g.drawImage(bmp, 0, 0, cw, ch);
      try { bmp.close(); } catch (e1) { /* noop */ }
      var outBlob = await new Promise(function (resolve) { canvas.toBlob(function (b) { resolve(b); }, "image/jpeg", 0.9); });
      if (outBlob && outBlob.size > 0) {
        var outBuf = await outBlob.arrayBuffer();
        if (outBuf.byteLength < (buffer.byteLength || 0) || Math.max(w, h) > MAX_SIDE) return { buffer: outBuf, mime: "image/jpeg" };
      }
    } catch (err) { /* noop */ }
    return { buffer: buffer, mime: mime };
  }
  function maskKey(k) { var s = String(k || ""); if (!s) return "—"; return s.length <= 4 ? "••••" : "••••••••" + s.slice(-4); }
  async function resolveGeminiCred() {
    var own = "";
    try { own = String(localStorage.getItem(IMPORT_KEY_STORAGE) || "").trim(); } catch (e) { /* noop */ }
    if (own) return { key: own, source: "own", label: "คีย์ที่บันทึกในหน้านี้" };
    var k = "";
    try { k = ctx && ctx.getGeminiKey ? String(ctx.getGeminiKey() || "").trim() : ""; } catch (e2) { /* noop */ }
    if (k) return { key: k, source: "app", label: "Setting ของแอป (Gemini API Key)" };
    return { key: "", source: "none", label: "" };
  }
  function getZipEngine() {
    if (zipEngine) return zipEngine;
    try { if (window.CAZipcode && window.CA_ZIPCODE_DB) zipEngine = window.CAZipcode.createZipcode(window.CA_ZIPCODE_DB); } catch (e) { zipEngine = null; }
    return zipEngine;
  }
  function getProvinces() { return (window.CA_ZIPCODE_DB && window.CA_ZIPCODE_DB.provinces) || []; }
  function isCurrentImport(c) { return !!(c && c === importCtx && c.token === importSeq && bulkImportDialog && bulkImportDialog.open); }
  function importKindLabel(kind) { return ({ image: "รูปภาพ", pdf: "PDF", excel: "Excel", csv: "CSV", docx: "Word (.docx)" })[kind] || "ไฟล์"; }
  function importFileSizeText(bytes) {
    var n = Number(bytes) || 0; if (!n) return "";
    if (n < 1024) return n + " B"; if (n < 1048576) return Math.round(n / 1024) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }
  function importCounts(records) {
    var c = { total: records.length, ok: 0, warn: 0, bad: 0, selectable: 0, selected: 0 };
    records.forEach(function (r) {
      if (r.status === "ok") c.ok += 1; else if (r.status === "warn") c.warn += 1; else c.bad += 1;
      if (r.selectable) c.selectable += 1; if (r.selectable && r.selected) c.selected += 1;
    });
    return c;
  }
  function makeImportCtx() {
    return {
      token: ++importSeq, file: null, fileName: "", fileSize: 0,
      kind: "", mimeType: "", buffer: null, stage: "pick", progress: { message: "", sub: "" },
      pending: null, cred: null, consentChecked: false, keyError: "", records: [], meta: null,
      errorKind: "", errorInfo: "", retryKind: "", abort: null, busy: false, zip: null, provinces: []
    };
  }
  // เปิดหน้าต่างนำเข้า (ขั้นแรก: คำแนะนำโครงสร้างไฟล์ + ดาวน์โหลดไฟล์ต้นแบบ + เลือกไฟล์)
  function openImportIntro() {
    if (!isBulkActive() || !bulkImportDialog) return;
    if (importCtx || bulkImportDialog.open) resetImportUi();
    importCtx = makeImportCtx();
    paintImportDialog();
  }
  function pickImportFileFromDialog() {
    var input = byId("impPickFile");
    if (!input) return;
    try { input.value = ""; } catch (e) { /* noop */ }
    input.click();
  }
  async function downloadImportTemplate() {
    try { await ensureImportLib("core"); } catch (e) { /* ใช้ข้อความสำรองด้านล่าง */ }
    var CI = window.CABulkImport;
    var csv = CI && typeof CI.buildTemplateCsv === "function" ? CI.buildTemplateCsv() : IMPORT_TEMPLATE_FALLBACK;
    var filename = (CI && CI.TEMPLATE_FILENAME) || "CA-POST-import-template.csv";
    try {
      var blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = filename; a.rel = "noopener"; a.style.display = "none";
      document.body.appendChild(a);
      try { a.click(); } finally { a.remove(); }
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { /* noop */ } }, 2000);
      toast("ดาวน์โหลดไฟล์ต้นแบบแล้ว — เปิดใน Excel แล้วเพิ่มรายชื่อต่อท้ายได้เลย", "success");
    } catch (e) {
      toast("ดาวน์โหลดไฟล์ต้นแบบไม่สำเร็จ — ลองใหม่อีกครั้ง", "warn");
    }
  }
  function importTemplateBoxHtml() {
    return '<div class="imp-template">' +
      '<div class="imp-template-info">' +
        '<div class="imp-template-title">ยังไม่มีไฟล์? เริ่มจากไฟล์ต้นแบบ</div>' +
        '<div class="imp-template-sub">หัวตาราง <code>ชื่อผู้รับ,รหัสไปรษณีย์</code> พร้อมตัวอย่าง 3 แถว — เปิดใน Excel แล้วเพิ่ม/แทนที่ด้วยรายชื่อของคุณ บันทึกเป็น .csv หรือ .xlsx ก็ได้</div>' +
      '</div>' +
      '<button type="button" class="btn btn-ghost imp-template-btn" data-import-action="download-template">' + icon("i-download") + '<span>ดาวน์โหลดไฟล์ต้นแบบ (CSV)</span></button>' +
    '</div>';
  }
  function handleImportFilePicked(input) {
    var file = input && input.files && input.files[0];
    try { if (input) input.value = ""; } catch (e) { /* noop */ }
    if (file) startImportFlow(file);
  }
  function startImportFlow(file) {
    if (importCtx || (bulkImportDialog && bulkImportDialog.open)) resetImportUi();
    var c = makeImportCtx();
    c.file = file; c.fileName = file.name || "file"; c.fileSize = file.size || 0;
    c.stage = "working"; c.progress = { message: "กำลังเตรียมไฟล์…", sub: "" };
    importCtx = c;
    paintImportDialog();
    runImportPrepare(c);
  }
  function updateImportProgress(c, message, sub) {
    if (!isCurrentImport(c)) return;
    c.progress = { message: message || "", sub: sub == null ? "" : sub };
    if (c.stage === "working") {
      var t = byId("impProgressText"), s = byId("impProgressSub");
      if (t) { t.textContent = c.progress.message; if (s) s.textContent = c.progress.sub; return; }
    }
    paintImportDialog();
  }
  async function runImportPrepare(c) {
    try {
      await ensureImportLib("core");
      if (!isCurrentImport(c)) return;
      var CI = window.CABulkImport;
      var kind = CI.detectKind(c.fileName, c.file.type);
      c.kind = kind;
      if (kind === "legacy_doc") throw makeImportErr("legacy_doc", CI.describeImportError({ kind: "legacy_doc" }));
      if (kind === "unsupported_image") throw makeImportErr("unsupported_image", CI.describeImportError({ kind: "unsupported_image" }));
      if (kind === "unsupported") throw makeImportErr("unsupported", "ยังไม่รองรับไฟล์ประเภทนี้ — รองรับรูปภาพ (JPG/PNG/WEBP/HEIC), PDF, Excel (.xlsx/.xls), CSV และ Word (.docx)");
      var limits = { image: CI.LIMITS.imageBytes, pdf: CI.LIMITS.pdfBytes, docx: CI.LIMITS.docxBytes, excel: CI.LIMITS.spreadsheetBytes, csv: CI.LIMITS.csvBytes };
      if (limits[kind] && c.fileSize > limits[kind]) throw makeImportErr("too_large", "ไฟล์มีขนาดใหญ่เกินกำหนด (" + Math.round(limits[kind] / 1048576) + " MB) — ลดขนาดหรือแบ่งไฟล์ก่อนนำเข้า");
      updateImportProgress(c, "กำลังโหลดตัวช่วยในเครื่อง…", "โหลดเฉพาะที่ไฟล์นี้ต้องใช้");
      await ensureImportLib("zipcode");
      if (!isCurrentImport(c)) return;
      if (kind === "excel") { updateImportProgress(c, "กำลังโหลดตัวอ่าน Excel…", "อ่านในเครื่อง ไม่ส่งไฟล์ออก"); await ensureImportLib("xlsx"); }
      else if (kind === "docx") { updateImportProgress(c, "กำลังโหลดตัวอ่าน Word…", "อ่านในเครื่อง ไม่ส่งไฟล์ออก"); await ensureImportLib("mammoth"); }
      if (!isCurrentImport(c)) return;
      updateImportProgress(c, "กำลังอ่านไฟล์จากเครื่อง…", "ยังไม่ส่งข้อมูลออกจากเครื่อง");
      c.buffer = await readFileBuffer(c.file);
      if (!isCurrentImport(c)) return;
      if (kind === "image") {
        updateImportProgress(c, "กำลังปรับขนาดรูปภาพในเครื่อง…", "ลดขนาดก่อนส่งเพื่อประหยัดเวลาและโควตา");
        var shrunk = await maybeDownscaleImage(c.file, c.buffer);
        if (!isCurrentImport(c)) return;
        c.buffer = shrunk.buffer; c.mimeType = shrunk.mime;
      } else if (kind === "pdf") c.mimeType = "application/pdf";
      await runImportLocalAnalyze(c);
    } catch (err) {
      if (!isCurrentImport(c)) return;
      if (err && err.kind === "gemini_required") { c.pending = { mode: (err.meta && err.meta.mode) || "file" }; await enterImportKeyStage(c); return; }
      if (err && err.kind === "cancelled") return;
      if (err && typeof err === "object" && isRetryableImportKind(err.kind)) err.retry = "prepare";
      enterImportError(c, err);
    }
  }
  function isRetryableImportKind(kind) { return kind === "lib_load" || kind === "read_error" || kind === "parse_error" || kind === "network" || kind === "timeout" || kind === "api_error"; }
  async function runImportLocalAnalyze(c) {
    if (!isCurrentImport(c)) return;
    var CI = window.CABulkImport;
    c.stage = "working"; c.errorKind = ""; c.errorInfo = ""; c.retryKind = "";
    c.progress = { message: c.kind === "docx" ? "กำลังอ่านเอกสาร Word ในเครื่อง…" : "กำลังอ่านตารางในเครื่อง…", sub: "ประมวลผลในเครื่อง · ยังไม่ส่งข้อมูลออก" };
    paintImportDialog();
    try {
      var res = await CI.analyzeSource({
        fileName: c.fileName, kind: c.kind, mimeType: c.mimeType, buffer: c.buffer,
        apiKey: "", allowGemini: false, XLSX: window.XLSX, mammoth: window.mammoth,
        onProgress: function (p) { updateImportProgress(c, p.message, "ประมวลผลในเครื่อง · ยังไม่ส่งข้อมูลออก"); }
      });
      if (!isCurrentImport(c)) return;
      openImportPreview(c, res);
    } catch (err) {
      if (!isCurrentImport(c)) return;
      if (err && err.kind === "gemini_required") { c.pending = { mode: (err.meta && err.meta.mode) || "file" }; await enterImportKeyStage(c); return; }
      if (err && err.kind === "cancelled") return;
      if (err && typeof err === "object" && !err.retry && isRetryableImportKind(err.kind)) err.retry = "prepare";
      enterImportError(c, err);
    }
  }
  function openImportPreview(c, res) {
    if (!isCurrentImport(c)) return;
    var CI = window.CABulkImport;
    c.buffer = null; c.meta = res.meta || {};
    c.zip = getZipEngine(); c.provinces = getProvinces();
    c.records = CI.prepareRecords(res.records || [], { zipcode: c.zip, provinces: c.provinces });
    (res.records || []).forEach(function (r) { if (r) r.address = ""; });
    if (!c.records.length) { enterImportError(c, makeImportErr("empty", "ไม่พบรายชื่อผู้รับที่อ่านได้จากไฟล์นี้")); return; }
    c.stage = "preview";
    paintImportDialog();
  }
  async function enterImportKeyStage(c) {
    if (!isCurrentImport(c)) return;
    c.stage = "working";
    c.progress = { message: "ไฟล์นี้ต้องใช้ Gemini — กำลังตรวจสอบคีย์…", sub: (c.pending && c.pending.mode === "file") ? "รูปภาพ/PDF ต้องให้ AI อ่าน" : "หัวตารางไม่ชัด ต้องให้ AI ช่วยจัดfield" };
    paintImportDialog();
    var cred = await resolveGeminiCred();
    if (!isCurrentImport(c)) return;
    c.cred = cred; c.keyError = "";
    if (cred && cred.key) { c.stage = "consent"; c.consentChecked = false; } else c.stage = "need_key";
    paintImportDialog();
  }
  function enterImportError(c, err) {
    var CI = window.CABulkImport;
    c.stage = "error"; c.errorKind = (err && err.kind) || "error";
    c.errorInfo = (CI && CI.describeImportError(err)) || (err && err.message) || "นำเข้าไฟล์ไม่สำเร็จ";
    c.retryKind = (err && err.retry) || "";
    paintImportDialog();
  }
  async function sendImportToGemini(c) {
    if (!isCurrentImport(c) || c.busy) return;
    var CI = window.CABulkImport;
    if (!c.cred || !c.cred.key) { c.stage = "need_key"; paintImportDialog(); return; }
    c.busy = true; c.stage = "working"; c.errorKind = ""; c.errorInfo = ""; c.retryKind = "";
    c.progress = { message: (c.pending && c.pending.mode === "file") ? "กำลังส่งไฟล์ให้ Gemini อ่าน…" : "กำลังส่งข้อความจากไฟล์ให้ Gemini จัดfield…", sub: "เมื่ออ่านเสร็จ ระบบจะเก็บเฉพาะชื่อผู้รับและรหัสไปรษณีย์ไว้ให้ตรวจก่อนนำเข้า" };
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    c.abort = ctrl;
    paintImportDialog();
    try {
      var res = await CI.analyzeSource({
        fileName: c.fileName, kind: c.kind, mimeType: c.mimeType, buffer: c.buffer,
        apiKey: c.cred.key, allowGemini: true, signal: ctrl ? ctrl.signal : undefined,
        XLSX: window.XLSX, mammoth: window.mammoth,
        onAttempt: function (info) {
          if (!c.busy || info.attempt <= 1) return;
          updateImportProgress(c, "โมเดลก่อนหน้าไม่พร้อม — กำลังลอง " + info.model + " (ลำดับ " + info.attempt + "/" + info.total + ")…", "สลับโมเดลอัตโนมัติ");
        }
      });
      if (!isCurrentImport(c)) return;
      c.busy = false; c.abort = null;
      openImportPreview(c, res);
    } catch (err) {
      c.busy = false; c.abort = null;
      if (!isCurrentImport(c)) return;
      if (err && err.kind === "cancelled") return;
      if (err && (err.kind === "no_key" || err.kind === "invalid_key")) { c.stage = "need_key"; c.keyError = CI.describeImportError(err); paintImportDialog(); return; }
      if (err && typeof err === "object") err.retry = "gemini";
      enterImportError(c, err);
    }
  }
  function importFileChipHtml(c) {
    return '<div class="imp-file-chip"><span class="imp-file-ic" aria-hidden="true">' + icon("i-upload") + '</span><div class="imp-file-info"><div class="imp-file-name" title="' + esc(c.fileName) + '">' + esc(c.fileName) + '</div><div class="imp-file-sub">' + esc(importKindLabel(c.kind)) + (c.fileSize ? " · " + esc(importFileSizeText(c.fileSize)) : "") + "</div></div></div>";
  }
  function importRowHtml(rec) {
    var idx = rec.index;
    var st = rec.status === "ok" ? "is-ok" : rec.status === "warn" ? "is-warn" : "is-bad";
    var ic = rec.status === "ok" ? "i-check" : rec.status === "warn" ? "i-alert" : "i-x";
    var issues = rec.issues || [], msgs = issues.map(function (i) { return i.message; }), msgText = msgs.join(" · ");
    var nameVal = String(rec.name == null ? "" : rec.name), pcVal = String(rec.postcode == null ? "" : rec.postcode);
    var nameBad = nameVal.trim() === "" || issues.some(function (i) { return i.code === "name"; });
    var pcBad = !/^\d{5}$/.test(pcVal) || issues.some(function (i) { return i.code === "postcode"; });
    var msgHtml = msgText ? '<div class="imp-row-msg ' + (rec.status === "ok" ? "" : st) + '">' + esc(msgText) + "</div>" : "";
    var tip = rec.status === "ok" ? "พร้อมนำเข้า" : (msgText || "ต้องตรวจสอบ");
    return '<div class="imp-row ' + st + '" role="listitem" data-imp-idx="' + idx + '">' +
      '<span class="imp-no" aria-hidden="true">' + (idx + 1) + "</span>" +
      '<input type="checkbox" class="imp-check" data-imp-idx="' + idx + '" aria-label="เลือกนำเข้าแถวที่ ' + (idx + 1) + '"' + (rec.selected ? " checked" : "") + (rec.selectable ? "" : " disabled") + ">" +
      '<input type="text" class="imp-input' + (nameBad ? " is-bad" : "") + '" data-imp-idx="' + idx + '" data-imp-field="name" value="' + esc(nameVal) + '" placeholder="ชื่อผู้รับ" maxlength="80" autocomplete="off" aria-label="ชื่อผู้รับ ลำดับ ' + (idx + 1) + '"' + (nameBad ? ' aria-invalid="true"' : "") + ">" +
      '<input type="text" class="imp-input imp-input-pc' + (pcBad ? " is-bad" : "") + '" data-imp-idx="' + idx + '" data-imp-field="postcode" value="' + esc(pcVal) + '" placeholder="5 หลัก" inputmode="numeric" maxlength="5" autocomplete="off" aria-label="รหัสไปรษณีย์ ลำดับ ' + (idx + 1) + '"' + (pcBad ? ' aria-invalid="true"' : "") + ">" +
      '<span class="imp-status ' + st + '" title="' + esc(tip) + '" aria-hidden="true">' + icon(ic) + "</span>" + msgHtml + "</div>";
  }
  function importStageHtml(c) {
    var stage = c.stage;
    if (stage === "pick") {
      return '<div class="imp-stage" data-stage="pick">' +
        '<div class="imp-note is-info">' + icon("i-table") + "<div><strong>Excel / CSV / ตาราง Word (.docx)</strong> — ต้องมีหัวตารางที่มีคอลัมน์ <b>ชื่อผู้รับ</b> และ <b>รหัสไปรษณีย์</b> (หรือ <b>ที่อยู่</b> ที่มีรหัสไปรษณีย์) · เรียงคอลัมน์แบบไหนก็ได้ · ประมวลผลในเครื่อง ไม่ใช้ AI · นำเข้าได้ถึง <b>1,000 รายการ</b>/ครั้ง</div></div>" +
        importTemplateBoxHtml() +
        '<div class="imp-note is-info">' + icon("i-sparkles") + "<div><strong>รูปภาพ / PDF</strong> หรือไฟล์ที่หัวตารางไม่ชัด — ใช้ Gemini ช่วยอ่าน สูงสุด <b>100 รายการ</b>/ครั้ง (ต้องมี Gemini API Key — วางคีย์ได้ในขั้นถัดไป)</div></div>" +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-import-action="close">ยกเลิก</button><button type="button" class="btn btn-primary" data-import-action="pick-file" data-imp-autofocus>' + icon("i-upload") + '<span>เลือกไฟล์จากเครื่อง…</span></button></div>' +
        '<input type="file" id="impPickFile" hidden accept="' + esc(IMPORT_ACCEPT) + '" aria-label="เลือกไฟล์เพื่อนำเข้าชื่อผู้รับและรหัสไปรษณีย์">' +
        "</div>";
    }
    if (stage === "working" || stage === "resolving_key") {
      return '<div class="imp-stage" data-stage="working">' + importFileChipHtml(c) +
        '<div class="imp-progress" role="status" aria-live="polite"><span class="imp-spinner" aria-hidden="true"></span><div><div class="imp-progress-text" id="impProgressText">' + esc((c.progress && c.progress.message) || "กำลังทำงาน…") + '</div><div class="imp-progress-sub" id="impProgressSub">' + esc((c.progress && c.progress.sub) || "") + "</div></div></div>" +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-import-action="close">ยกเลิก</button></div></div>';
    }
    if (stage === "need_key") {
      var isFileMode = c.pending && c.pending.mode === "file";
      return '<div class="imp-stage" data-stage="need_key">' + importFileChipHtml(c) +
        (c.keyError ? '<div class="imp-note is-error" role="alert">' + icon("i-alert") + "<div>" + esc(c.keyError) + "</div></div>" : "") +
        '<div class="imp-note is-warn">' + icon("i-info") + "<div><strong>ไฟล์นี้ต้องให้ Gemini ช่วยอ่าน</strong> — " + (isFileMode ? "รูปภาพ/PDF ต้องใช้ AI อ่าน" : "หัวตารางในไฟล์นี้ไม่ชัด (ต้องมีคอลัมน์ ชื่อผู้รับ + รหัสไปรษณีย์ หรือ ที่อยู่) ต้องให้ AI ช่วยจัดชื่อคอลัมน์") + " · ยังไม่พบ Gemini API Key</div></div>" +
        (c.cred && c.cred.key ? '<div class="imp-key-meta">คีย์ปัจจุบัน: <b>' + esc(maskKey(c.cred.key)) + "</b> (" + esc(c.cred.label) + ") — บันทึกคีย์ใหม่เพื่อใช้แทนคีย์เดิม</div>" : "") +
        '<div class="imp-key-meta">วาง <b>Gemini API Key</b> ที่นี่ — ระบบจะเก็บคีย์ไว้ในเบราว์เซอร์นี้เท่านั้นและส่งตรงไปยัง Google Gemini API เมื่อคุณยินยอม · หากไม่ใช้คีย์ ให้ใช้ไฟล์ Excel / CSV / Word ที่มีหัวตารางชัดแทน</div>' +
        '<div class="imp-key-row"><input id="impKeyInput" class="input" type="password" autocomplete="off" spellcheck="false" placeholder="วาง Gemini API Key (AIza…)" aria-label="Gemini API Key" data-imp-autofocus><button type="button" class="btn btn-primary" data-import-action="save-key">บันทึกคีย์แล้วดำเนินการต่อ</button></div>' +
        (c.cred && c.cred.source === "own" ? '<div><button type="button" class="imp-link-btn" data-import-action="clear-key">ลบคีย์ที่หน้านี้เก็บไว้</button></div>' : "") +
        '<div class="imp-key-meta"><b>ไม่สะดวกใช้คีย์?</b> ใช้ไฟล์ Excel/CSV/Word ที่มีหัวตาราง <b>ชื่อผู้รับ</b> + <b>รหัสไปรษณีย์</b> (หรือ <b>ที่อยู่</b>) ก็ได้ — ประมวลผลในเครื่องทันทีไม่ต้องใช้คีย์</div>' +
        importTemplateBoxHtml() +
        '<div class="modal-actions">' + (c.cred && c.cred.key ? '<button type="button" class="btn btn-ghost" data-import-action="back-consent">ย้อนกลับ</button>' : "") + '<button type="button" class="btn btn-ghost" data-import-action="close">ยกเลิก</button></div></div>';
    }
    if (stage === "consent") {
      var fileMode = c.pending && c.pending.mode === "file";
      var what = fileMode ? (c.kind === "pdf" ? "ไฟล์ PDF " : "ไฟล์รูปภาพ ") + "“" + c.fileName + "”" : "ข้อความ/ตารางที่สกัดจากไฟล์ “" + c.fileName + "” (ไม่ส่งไฟล์ต้นฉบับ)";
      return '<div class="imp-stage" data-stage="consent">' + importFileChipHtml(c) +
        '<div class="imp-note is-warn"><div><strong>ต้องยืนยันก่อนส่งข้อมูลให้ Google Gemini</strong><ul class="imp-privacy-list">' +
          "<li>ระบบจะส่ง <b>" + esc(what) + "</b> ไปยัง Google Gemini API ด้วยคีย์ของคุณ เพื่อสกัดชื่อผู้รับและรหัสไปรษณีย์</li>" +
          "<li><b>Gemini Free Tier:</b> ข้อมูลที่ส่งอาจถูกนำไปใช้ปรับปรุงผลิตภัณฑ์ของ Google — หลีกเลี่ยงเอกสารที่มีข้อมูลอ่อนไหวเกินจำเป็น และถ้าเป็น Excel/CSV/Word ที่มีหัวตารางชัด ระบบจะประมวลผลในเครื่องโดยไม่ส่งออก</li>" +
          "<li>ระบบไม่บันทึกไฟล์หรือที่อยู่ลงหน่วยความจำถาวร — หลังอ่านเสร็จเก็บเฉพาะ<b>ชื่อผู้รับ</b>และ<b>รหัสไปรษณีย์</b>ไว้ให้ตรวจก่อนนำเข้าตาราง และไม่เก็บที่อยู่เต็มในแถว/เอกสาร</li>" +
        "</ul></div></div>" +
        '<div class="imp-key-meta">คีย์ที่จะใช้: <b>' + esc(maskKey(c.cred.key)) + "</b> (" + esc(c.cred.label) + ') · <button type="button" class="imp-link-btn" data-import-action="change-key">เปลี่ยนคีย์</button></div>' +
        '<label class="imp-consent" for="impConsentCheck"><input type="checkbox" id="impConsentCheck" data-imp-autofocus' + (c.consentChecked ? " checked" : "") + "><span>ฉันรับทราบและยินยอมให้ส่งข้อมูลนี้ไปยัง Google Gemini เพื่ออ่านไฟล์นี้</span></label>" +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-import-action="close">ยกเลิก</button><button type="button" class="btn btn-primary" id="impSendBtn" data-import-action="send-gemini"' + (c.consentChecked ? "" : " disabled") + ">" + icon("i-sparkles") + "<span>ส่งให้ Gemini และอ่านไฟล์</span></button></div></div>";
    }
    if (stage === "preview") {
      return '<div class="imp-stage" data-stage="preview"><div class="imp-summary" id="impSummary" aria-live="polite"></div>' + importFileChipHtml(c) +
        ((c.meta && c.meta.notes && c.meta.notes.length) ? '<div class="imp-legend" id="impMetaNotes">' + c.meta.notes.map(esc).join(" · ") + "</div>" : "") +
        '<div class="imp-list-head"><label class="imp-select-all"><input type="checkbox" id="impSelectAll" data-imp-autofocus>เลือกที่พร้อมนำเข้าทั้งหมด</label><span class="imp-legend">แก้ชื่อ/รหัสได้ · ติ๊กเฉพาะรายการที่จะเพิ่มต่อท้ายตาราง</span></div>' +
        '<div class="imp-list" id="impList" role="list" aria-label="รายการผู้รับที่จะนำเข้า">' + c.records.map(importRowHtml).join("") + "</div>" +
        '<div class="imp-note is-info">' + icon("i-info") + "<div>นำเข้าแล้วจะเติมเฉพาะ <b>ชื่อผู้รับ</b> และ <b>รหัสไปรษณีย์</b> ต่อท้ายตารางเดิม · ตั้ง AR = <b>ไม่ใช้ AR</b> · เว้นบาร์โค้ดและน้ำหนักว่างไว้ให้กด “กรอกส่วนที่ขาด” · <b>ไม่เก็บที่อยู่เต็ม</b>ในแถว/เอกสาร</div></div>" +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-import-action="close">ยกเลิก</button><button type="button" class="btn btn-primary" id="impDoImportBtn" data-import-action="do-import"><span id="impDoImportLabel">เพิ่มรายการเข้าตาราง</span></button></div></div>';
    }
    return '<div class="imp-stage" data-stage="error">' + importFileChipHtml(c) +
      '<div class="imp-note is-error" role="alert">' + icon("i-alert") + "<div>" + esc(c.errorInfo || "นำเข้าไฟล์ไม่สำเร็จ") + "</div></div>" +
      (c.errorKind === "legacy_doc" ? '<div class="imp-note is-info">' + icon("i-info") + '<div>วิธีแก้: เปิดไฟล์ใน Microsoft Word แล้วเลือก “Save As” เป็น <b>.docx</b> หรือ <b>PDF</b> แล้วนำเข้าใหม่</div></div>' : "") +
      (c.errorKind === "no_key" || c.errorKind === "gemini_required" ? '<div class="imp-note is-info">' + icon("i-info") + '<div><b>ไม่ต้องใช้คีย์ก็ได้:</b> ใช้ไฟล์ Excel/CSV/Word ที่มีหัวตาราง <b>ชื่อผู้รับ</b> + <b>รหัสไปรษณีย์</b> (หรือ <b>ที่อยู่</b>) ระบบจะประมวลผลในเครื่องทันที — หรือลองวาง Gemini API Key ใหม่ในขั้นถัดไป</div></div>' : "") +
      importTemplateBoxHtml() +
      '<div class="modal-actions">' + (c.retryKind ? '<button type="button" class="btn btn-ghost" data-import-action="retry">' + icon("i-run") + "<span>ลองใหม่</span></button>" : "") +
      '<button type="button" class="btn btn-primary" data-import-action="close" data-imp-autofocus>ปิด</button></div></div>';
  }
  function paintImportDialog() {
    var c = importCtx;
    if (!c || !bulkImportDialog) return;
    var wasOpen = bulkImportDialog.open;
    bulkImportDialog.innerHTML =
      '<div class="modal-head"><h2 id="importTitle" class="modal-title">นำเข้าไฟล์ — เติมชื่อผู้รับและรหัสไปรษณีย์</h2>' +
      '<button type="button" class="icon-btn" data-import-action="close" aria-label="ปิดหน้าต่างนำเข้า" title="ปิด (Esc)">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body imp-body">' + importStageHtml(c) + "</div>";
    if (!wasOpen) { bulkImportDialog.returnValue = ""; try { bulkImportDialog.showModal(); } catch (e) { /* noop */ } }
    if (c.stage === "preview") updateImportSummaryDom();
    var af = bulkImportDialog.querySelector("[data-imp-autofocus]");
    if (af && c.stage !== "working" && c.stage !== "resolving_key") { try { af.focus({ preventScroll: true }); } catch (e2) { try { af.focus(); } catch (e3) { /* noop */ } } }
  }
  function updateImportSummaryDom() {
    if (!importCtx || importCtx.stage !== "preview") return;
    var c = importCtx, counts = importCounts(c.records);
    var sumEl = byId("impSummary");
    if (sumEl) {
      var meta = c.meta || {};
      var badge = meta.parsedBy === "gemini"
        ? '<span class="imp-badge is-ai">' + icon("i-sparkles") + "Gemini · " + esc(meta.model || "AI") + "</span>"
        : '<span class="imp-badge is-local">' + icon("i-check") + "ประมวลผลในเครื่อง · ไม่ส่งออก</span>";
      sumEl.innerHTML = badge + '<span class="imp-count is-ok">พร้อมนำเข้า ' + counts.ok + "</span>" +
        (counts.warn ? '<span class="imp-count is-warn">ควรตรวจ ' + counts.warn + "</span>" : "") +
        (counts.bad ? '<span class="imp-count is-bad">ต้องแก้ ' + counts.bad + "</span>" : "") +
        '<span class="imp-count">เลือกแล้ว ' + counts.selected + " / " + counts.total + "</span>";
    }
    var selAll = byId("impSelectAll");
    if (selAll) {
      selAll.checked = counts.total > 0 && counts.selected === counts.total;
      selAll.indeterminate = counts.selected > 0 && counts.selected < counts.total;
      selAll.disabled = counts.selectable === 0;
    }
    var btn = byId("impDoImportBtn"), lbl = byId("impDoImportLabel");
    if (btn) btn.disabled = counts.selected === 0;
    if (lbl) lbl.textContent = counts.selected > 0 ? "เพิ่ม " + counts.selected + " รายการเข้าตาราง" : "เพิ่มรายการเข้าตาราง";
  }
  function handleImportRowInput(input) {
    if (!importCtx || importCtx.stage !== "preview") return;
    var CI = window.CABulkImport, idx = Number(input.getAttribute("data-imp-idx")), field = input.getAttribute("data-imp-field");
    var rec = importCtx.records[idx];
    if (!rec || (field !== "name" && field !== "postcode")) return;
    var raw = input.value;
    if (field === "postcode") {
      var digits = raw.replace(/\D+/g, "").slice(0, 5);
      if (digits !== raw) {
        var caret = input.selectionStart == null ? raw.length : input.selectionStart;
        var keptBefore = raw.slice(0, caret).replace(/\D+/g, "").length;
        input.value = digits; try { input.setSelectionRange(Math.min(keptBefore, digits.length), Math.min(keptBefore, digits.length)); } catch (e) { /* noop */ }
      }
      raw = digits;
    } else if (raw.length > 80) { raw = raw.slice(0, 80); input.value = raw; }
    var changes = {}; changes[field] = raw;
    var updated = CI.revalidatePreviewRecord(rec, changes, { zipcode: importCtx.zip || getZipEngine(), provinces: importCtx.provinces || getProvinces() });
    importCtx.records[idx] = updated;
    var rowEl = bulkImportDialog.querySelector('.imp-row[data-imp-idx="' + idx + '"]');
    if (rowEl) {
      var wasFocused = document.activeElement === input, selStart = input.selectionStart, selEnd = input.selectionEnd;
      var tmp = document.createElement("div"); tmp.innerHTML = importRowHtml(updated);
      var fresh = tmp.firstElementChild;
      if (fresh) {
        rowEl.replaceWith(fresh);
        if (wasFocused) {
          var ni = fresh.querySelector('[data-imp-field="' + field + '"]');
          if (ni) { try { ni.focus({ preventScroll: true }); } catch (e2) { ni.focus(); } try { ni.setSelectionRange(selStart, selEnd); } catch (e3) { /* noop */ } }
        }
      }
    }
    updateImportSummaryDom();
  }
  function saveImportKeyFromDialog() {
    if (!importCtx) return;
    var input = byId("impKeyInput");
    var v = input ? String(input.value || "").trim() : "";
    if (!v) { importCtx.keyError = "กรุณาวาง Gemini API Key ก่อนบันทึก"; paintImportDialog(); return; }
    if (/\s/.test(v)) { importCtx.keyError = "API Key ต้องไม่มีช่องว่าง — คัดลอกมาวางใหม่"; paintImportDialog(); return; }
    try { localStorage.setItem(IMPORT_KEY_STORAGE, v); } catch (e) { /* noop */ }
    importCtx.cred = { key: v, source: "own", label: "คีย์ที่บันทึกในหน้านี้" };
    importCtx.keyError = ""; importCtx.consentChecked = false; importCtx.stage = "consent";
    paintImportDialog();
  }
  async function clearOwnImportKey() {
    if (!importCtx) return;
    try { localStorage.removeItem(IMPORT_KEY_STORAGE); } catch (e) { /* noop */ }
    importCtx.cred = null; importCtx.keyError = "";
    await enterImportKeyStage(importCtx);
  }
  function retryImport(c) {
    if (!c) return;
    if (c.retryKind === "gemini" && c.cred && c.cred.key) { sendImportToGemini(c); return; }
    if (c.retryKind === "prepare" && c.file) { runImportPrepare(c); return; }
    if (c.pending && c.cred && c.cred.key) { c.stage = "consent"; c.consentChecked = false; paintImportDialog(); return; }
    c.stage = "need_key"; paintImportDialog();
  }
  function handleImportAction(el) {
    var act = el.getAttribute("data-import-action");
    if (act === "close") { closeImportDialog(); return; }
    if (act === "download-template") { downloadImportTemplate(); return; }
    var c = importCtx;
    if (!c) return;
    if (act === "pick-file") { pickImportFileFromDialog(); return; }
    if (act === "save-key") { saveImportKeyFromDialog(); return; }
    if (act === "change-key") { c.stage = "need_key"; c.keyError = ""; paintImportDialog(); return; }
    if (act === "back-consent") { if (c.cred && c.cred.key) { c.stage = "consent"; c.consentChecked = false; paintImportDialog(); } return; }
    if (act === "clear-key") { clearOwnImportKey(); return; }
    if (act === "send-gemini") { if (c.stage === "consent" && c.consentChecked) sendImportToGemini(c); return; }
    if (act === "retry") { retryImport(c); return; }
    if (act === "do-import") { doImportSelected(); return; }
  }
  function handleImportSelectAll(cb) {
    if (!importCtx || importCtx.stage !== "preview") return;
    var CI = window.CABulkImport, want = !!(cb && cb.checked);
    importCtx.records.forEach(function (r) { if (r.selectable) CI.setPreviewSelected(r, want); });
    var list = byId("impList"), sc = list ? list.scrollTop : 0;
    paintImportDialog();
    var list2 = byId("impList"); if (list2) list2.scrollTop = sc;
    var again = byId("impSelectAll"); if (again) { try { again.focus({ preventScroll: true }); } catch (e) { again.focus(); } }
  }
  function doImportSelected() {
    if (!importCtx || importCtx.stage !== "preview") return;
    var CI = window.CABulkImport, items = CI.getImportableRecords(importCtx.records);
    if (!items.length) { toast("ยังไม่มีรายการที่พร้อมนำเข้า — ติ๊กเลือกหรือแก้ชื่อ/รหัสไปรษณีย์ก่อน", "warn"); return; }
    clearRangeSelection({});
    var bulk = ensureBulkState(), rows = bulk.rows;
    var insertAt = 0;
    for (var i = rows.length - 1; i >= 0; i--) if (rowHasAnything(rows[i])) { insertAt = i + 1; break; }
    var newRows = items.map(function (it) {
      var r = makeRow({ name: it.name, postcode: it.postcode, ar: "NONE" });
      r.cells.name.touched = true; r.cells.postcode.touched = true;
      return r;
    });
    rows.splice.apply(rows, [insertAt, 0].concat(newRows));
    ensureBufferRows(bulk);
    var first = newRows[0], addedCount = newRows.length;
    closeImportDialog("imported");
    cleanupImportCtx();
    renderBulk({ resetScroll: true, preserveFocus: false });
    // กระโดดไปแถวแรกที่นำเข้า (virtual scroll เลื่อนไปแถวนั้นได้แม้อยู่นอกจอ)
    if (first) requestAnimationFrame(function () { if (isBulkActive() && !(bulkImportDialog && bulkImportDialog.open)) focusCell(first.id, "name", { select: false }); });
    toast("นำเข้า " + addedCount + " รายการแล้ว (เฉพาะชื่อ + รหัสไปรษณีย์ · AR = ไม่ใช้ AR) — กด “กรอกส่วนที่ขาด” เพื่อเติมบาร์โค้ด/น้ำหนักให้อัตโนมัติ", "success");
  }
  function cleanupImportCtx() {
    if (!importCtx) return;
    try { if (importCtx.abort) importCtx.abort.abort(); } catch (e) { /* noop */ }
    if (Array.isArray(importCtx.records)) importCtx.records.forEach(function (r) { if (r) r.address = ""; });
    importCtx.buffer = null; importCtx.file = null; importCtx = null;
  }
  function closeImportDialog(returnValue) {
    if (bulkImportDialog && bulkImportDialog.open) { try { bulkImportDialog.close(returnValue || "cancel"); } catch (e) { /* noop */ } }
    else cleanupImportCtx();
  }
  function resetImportUi() {
    if (bulkImportDialog && bulkImportDialog.open) { try { bulkImportDialog.close("reset"); } catch (e) { /* noop */ } }
    cleanupImportCtx();
    if (bulkImportDialog) { bulkImportDialog.innerHTML = ""; bulkImportDialog.returnValue = ""; }
  }

  /* ---------------------------------------------------------------------- *
   * Help dialog (วิธีใช้ + คีย์ลัด) — เปิดจากปุ่ม “วิธีใช้” / ลิงก์ในการ์ดเริ่มต้น
   * ---------------------------------------------------------------------- */
  function helpDialogHtml() {
    var keys = [
      ["Tab", "เลื่อนช่องไปทางขวา"],
      ["Shift+Tab", "เลื่อนช่องไปทางซ้าย"],
      ["Enter", "ลงแถวถัดไป (Shift+Enter = ขึ้น)"],
      ["Alt+A", "วน AR แบบของแถวที่โฟกัส"],
      ["Alt+F", "กรอกส่วนที่ขาด — เติมช่อง 3, 4, 5, 7 อัตโนมัติ"],
      ["Alt+I", "นำเข้าไฟล์ (Excel / CSV / Word / รูป / PDF)"],
      ["Alt+Shift+C", "ล้างทั้งหมดในตาราง"],
      ["Alt+Enter", "ยืนยันสร้างใบฝากรวม — ถ้ายังไม่ครบจะพาไปจุดที่ติด"],
      ["Esc", "ปิดหน้าต่างที่เปิดอยู่"]
    ];
    return '<div class="modal-head"><h2 id="bulkHelpTitle" class="modal-title">วิธีใช้ — ใบฝากรวม</h2>' +
        '<button type="button" class="icon-btn" data-help-close aria-label="ปิดวิธีใช้" title="ปิด (Esc)">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body bulk-help-body">' +
        '<p class="modal-lead">จำแค่ 3 ขั้นตอนนี้ — ปุ่ม “ยืนยัน · ใบฝากรวม” จะกดได้เมื่อทุกรายการพร้อมครบ</p>' +
        '<ol class="bulk-help-steps">' +
          '<li><span class="bh-no">1</span><div><b>กรอกชื่อ–นามสกุลผู้รับในคอลัมน์ B</b>' +
            '<span class="bh-desc">หรือกด “นำเข้าไฟล์” (Alt+I) — Excel / CSV / Word ที่มีหัวตาราง “ชื่อผู้รับ + รหัสไปรษณีย์ (หรือที่อยู่)” นำเข้าได้ถึง <b>1,000 รายการ/ครั้ง</b> โดยประมวลผลในเครื่อง · รูปภาพ / PDF ผ่าน Gemini ถึง <b>100 รายการ/ครั้ง</b></span></div></li>' +
          '<li><span class="bh-no">2</span><div><b>กด “กรอกส่วนที่ขาด” (Alt+F)</b>' +
            '<span class="bh-desc">ช่อง 3, 4, 5, 7 ที่เว้นว่างจะถูกเติมอัตโนมัติ: รหัสไปรษณีย์ / น้ำหนัก / AR ใช้ค่าล่าสุดด้านบน · บาร์โค้ดรันลำดับต่อ — ดูค่าที่จะได้ล่วงหน้าที่ ↳ และ ↻ หรือพิมพ์ทับเพื่อกำหนดเอง</span></div></li>' +
          '<li><span class="bh-no">3</span><div><b>ตรวจแถบ “ต้องตรวจแก้” แล้วกด “ยืนยัน · ใบฝากรวม” (Alt+Enter)</b>' +
            '<span class="bh-desc">ระบบจะเปิดหน้าใบฝากรวม (กระดาษ A4 · แบบฟอร์ม ป.48) ให้เลือก/บันทึก preset ผู้ฝากส่ง ตรวจตัวอย่าง แล้วกด “พิมพ์ใบฝากรวม” ได้ทันที — ไม่มีขั้นคิดเงินหรือพิมพ์ใบเสร็จ</span></div></li>' +
        "</ol>" +
        '<div class="bulk-help-cols">' +
          '<section class="bulk-help-sec"><h3>' + icon("i-keyboard") + 'คีย์ลัด</h3><dl class="bulk-help-keys">' +
            keys.map(function (k) {
              return '<div class="bh-key-row"><dt>' + renderKeys(k[0]) + "</dt><dd>" + esc(k[1]) + "</dd></div>";
            }).join("") +
          "</dl></section>" +
          '<section class="bulk-help-sec"><h3>' + icon("i-sparkles") + 'เทคนิคใช้ให้เร็ว</h3><ul class="bulk-help-tips">' +
            "<li><b>แถวแรกกรอกให้ครบ</b> (ชื่อ · รหัสไปรษณีย์ · บาร์โค้ด · น้ำหนัก · AR) แล้วแถวถัดไปที่ใช้ค่าเดียวกันเว้นว่างได้เลย ระบบจะเติมจากค่าด้านบนและรันบาร์โค้ดลำดับถัดไปให้</li>" +
            "<li><b>ลากคลุมหลายช่องในคอลัมน์เดียว</b> แล้วพิมพ์ครั้งเดียว = ใส่ค่าเดียวกันทุกแถวที่เลือก (AR ใช้ได้หลายแถวเมื่อเป็นบริการเดียวกัน)</li>" +
            "<li><b>แก้หรือลบแถวกลางตาราง แล้วกด Alt+F อีกครั้ง</b> เพื่ออัปเดตช่องที่อ้างอิงค่าด้านบน — ปุ่มจะแสดงจำนวนช่องที่รออัปเดต</li>" +
            "<li><b>ใบฝากรวมรับได้สูงสุด 2,000 รายการ</b> · บาร์โค้ดซ้ำ / Check Digit ไม่ตรง / รหัสไปรษณีย์ผิดรูปแบบ ระบบจะไม่ให้ยืนยันจนกว่าจะแก้</li>" +
          "</ul></section>" +
        "</div>" +
        '<div class="modal-actions">' +
          '<span class="bulk-help-foot-note">' + icon("i-info") + '<span>ปุ่ม “ยืนยัน · ใบฝากรวม” ที่กดไม่ได้ = ยังมีรายการไม่ครบ — คลิกปุ่มเพื่อไปขั้นถัดไปได้เลย</span></span>' +
          '<button type="button" class="btn btn-primary" data-help-close data-help-autofocus><span>เข้าใจแล้ว</span><span class="btn-key" aria-hidden="true">' + renderKeys("Esc") + "</span></button>" +
        "</div>" +
      "</div>";
  }
  function openHelpDialog() {
    if (!isBulkActive() || !bulkHelpDialog || bulkHelpDialog.open) return;
    bulkHelpDialog.innerHTML = helpDialogHtml();
    bulkHelpDialog.returnValue = "";
    try { bulkHelpDialog.showModal(); } catch (e) { return; }
    var af = bulkHelpDialog.querySelector("[data-help-autofocus]") || bulkHelpDialog.querySelector("[data-help-close]");
    if (af) { try { af.focus({ preventScroll: true }); } catch (e2) { try { af.focus(); } catch (e3) { /* noop */ } } }
  }

  /* ---------------------------------------------------------------------- *
   * Document-level events (active only when mounted & route bulk)
   * ---------------------------------------------------------------------- */
  document.addEventListener("click", function (e) {
    if (!isBulkActive() || !rootEl || !rootEl.contains(e.target)) return;
    var t = e.target;
    var helpClose = t.closest("[data-help-close]");
    if (helpClose && bulkHelpDialog && bulkHelpDialog.open) { bulkHelpDialog.close("cancel"); return; }
    var leaveEl = t.closest("[data-leave-action]");
    if (leaveEl) {
      if (bulkLeaveDialog && bulkLeaveDialog.open) bulkLeaveDialog.close(leaveEl.getAttribute("data-leave-action") === "leave" ? "leave" : "stay");
      return;
    }
    var cc = t.closest("[data-confirm-close]");
    if (cc && bulkConfirmDialog && bulkConfirmDialog.open) { bulkConfirmDialog.close("cancel"); return; }
    var ca = t.closest("[data-confirm-accept]");
    if (ca && bulkConfirmDialog && bulkConfirmDialog.open) { bulkConfirmDialog.close("accept"); return; }
    var clrClose = t.closest("[data-clear-close]");
    if (clrClose && bulkClearDialog && bulkClearDialog.open) { bulkClearDialog.close("cancel"); return; }
    var clrAccept = t.closest("[data-clear-accept]");
    if (clrAccept && bulkClearDialog && bulkClearDialog.open) { bulkClearDialog.close("confirm"); return; }
    var impEl = t.closest("[data-import-action]");
    if (impEl) { handleImportAction(impEl); return; }
    var rangeEl = t.closest("[data-range-action]");
    if (rangeEl) { handleRangeAction(rangeEl); return; }
    if (rangeSel && rangeSel.mode === "ar" && !t.closest("#bulkRangeBar")) {
      var selTd = t.closest("#bulkBody td.cell-ar");
      var selTr = selTd && selTd.closest("tr[data-row-id]");
      var inSel = !!(selTr && rangeSel.rowIds.indexOf(selTr.getAttribute("data-row-id")) !== -1);
      if (!inSel) clearRangeSelection({});
    }
    var bulkEl = t.closest("[data-bulk-action]");
    if (!bulkEl) return;
    var action = bulkEl.getAttribute("data-bulk-action");
    if (action === "back") { requestLeave(); return; }
    if (action === "fill") { fillMissing(); return; }
    if (action === "import") { openImportIntro(); return; }
    if (action === "clear-all") { openClearAllDialog(); return; }
    if (action === "help") { openHelpDialog(); return; }
    if (action === "start-first") { startFirstRow(); return; }
    if (action === "next-step") { runNextStep(); return; }
    if (action === "cycle-ar") {
      var cycId = bulkEl.getAttribute("data-row-id");
      if (rangeSel && rangeSel.mode === "ar" && rangeSel.rowIds.indexOf(cycId) !== -1) cycleArSelection(cycId, { focusAr: true });
      else cycleArRow(cycId, { focusAr: true });
      return;
    }
    if (action === "del-row") { deleteRow(bulkEl.getAttribute("data-row-id")); return; }
    if (action === "focus-issue") { focusCell(bulkEl.getAttribute("data-row-id"), bulkEl.getAttribute("data-field"), { select: false }); return; }
    if (action === "confirm") { openConfirmDialog(); return; }
  });

  document.addEventListener("input", function (e) {
    if (!isBulkActive()) return;
    var t = e.target;
    if (!t || !t.closest || !rootEl || !rootEl.contains(t)) return;
    if (t.closest("#bulkImportDialog") && t.classList.contains("imp-input")) { handleImportRowInput(t); return; }
    if (t.closest("#bulkBody") && t.classList.contains("bulk-input")) handleBulkInput(t);
  });
  document.addEventListener("change", function (e) {
    if (!isBulkActive()) return;
    var t = e.target;
    if (!t || !t.closest || !rootEl || !rootEl.contains(t)) return;
    if (t.matches && t.matches("input[data-fee-flag]")) {
      var feeKey = t.getAttribute("data-fee-flag");
      if (feeKey === "postal" || feeKey === "fuel" || feeKey === "shop") {
        feeFlags[feeKey] = !!t.checked;
        rowFeeCache = {};
        renderBulk({ preserveFocus: true });
      }
      return;
    }
    if (t.id === "impPickFile") { handleImportFilePicked(t); return; }
    if (t.id === "impConsentCheck" && importCtx) {
      importCtx.consentChecked = !!t.checked;
      var sb = byId("impSendBtn"); if (sb) sb.disabled = !importCtx.consentChecked;
      return;
    }
    if (t.id === "impSelectAll") { handleImportSelectAll(t); return; }
    if (t.classList.contains("imp-check") && t.closest("#bulkImportDialog") && importCtx && importCtx.stage === "preview") {
      var idx = Number(t.getAttribute("data-imp-idx")), rec = importCtx.records[idx];
      if (rec && window.CABulkImport) { window.CABulkImport.setPreviewSelected(rec, t.checked); updateImportSummaryDom(); }
      return;
    }
  });
  document.addEventListener("focusout", function (e) {
    if (!isBulkActive()) return;
    var t = e.target;
    if (!t || !t.closest || !rootEl || !rootEl.contains(t)) return;
    if (t.closest("#bulkBody") && (t.classList.contains("bulk-input") || t.classList.contains("bulk-select"))) handleCellBlur(t);
  });
  document.addEventListener("focusin", function (e) {
    if (!isBulkActive()) return;
    var t = e.target;
    if (!t || !t.closest || !t.closest("#bulkBody") || !t.classList.contains("bulk-input")) return;
    var row = findRowById(t.getAttribute("data-row-id")), field = t.getAttribute("data-field");
    if (!row || !field) return;
    var c = row.cells[field];
    if (c.auto && c.v !== "") { var el = t; setTimeout(function () { if (document.activeElement === el) { try { el.select(); } catch (err) { /* noop */ } } }, 0); }
  });
  function beginRangeDragCandidate(e) {
    if (!isBulkActive()) return;
    if (e.pointerType === "touch") return; // จอสัมผัส: ปล่อยให้เลื่อนหน้า/แก้ช่องตามปกติ
    if (e.button !== 0 && e.pointerType === "mouse") return;
    var t = e.target;
    var td = t && t.closest ? t.closest("#bulkBody td.bulk-cell") : null;
    var tr = td && td.closest("tr[data-row-id]");
    var field = rangeFieldOfTd(td);
    if (!td || !tr || !field) return;
    rangeDrag = {
      pointerId: e.pointerId == null ? 1 : e.pointerId, field: field,
      anchorRowId: tr.getAttribute("data-row-id"), startX: e.clientX, startY: e.clientY,
      active: false, hoverRowId: tr.getAttribute("data-row-id"), preview: null, analysis: null, lastY: e.clientY
    };
  }
  function updateRangeDragHover(hoverId) {
    if (!rangeDrag || !rangeDrag.active || !hoverId) return;
    if (!rangeDrag.analysis) rangeDrag.analysis = getBulkAnalysis(ensureBulkState());
    rangeDrag.hoverRowId = hoverId;
    rangeDrag.preview = buildRangeSelection(rangeDrag.field, rangeDrag.anchorRowId, hoverId, rangeDrag.analysis);
    paintRangeHighlight(rangeDrag.preview);
  }
  function rangeAutoScrollTick() {
    rangeScrollRaf = null;
    if (!rangeDrag || !rangeDrag.active) return;
    var wrap = byId("bulkSheetWrap");
    if (!wrap) return;
    var y = rangeDrag.lastY, rect = wrap.getBoundingClientRect(), dy = 0;
    if (y != null && y < rect.top + 26) dy = -Math.max(4, Math.min(18, Math.ceil((rect.top + 26 - y) / 2)));
    else if (y != null && y > rect.bottom - 26) dy = Math.max(4, Math.min(18, Math.ceil((y - (rect.bottom - 26)) / 2)));
    if (!dy) return;
    var before = wrap.scrollTop;
    wrap.scrollTop = before + dy;
    if (wrap.scrollTop !== before) {
      updateRangeDragHover(rangeRowIdAtY(y));
      rangeScrollRaf = requestAnimationFrame(rangeAutoScrollTick);
    }
  }
  function ensureRangeAutoScroll() {
    if (rangeDrag && rangeDrag.active && !rangeScrollRaf) rangeScrollRaf = requestAnimationFrame(rangeAutoScrollTick);
  }
  function suppressGhostClick() {
    suppressRangeClick = true;
    if (suppressRangeTimer) clearTimeout(suppressRangeTimer);
    suppressRangeTimer = setTimeout(function () { suppressRangeClick = false; suppressRangeTimer = null; }, 220);
  }
  document.addEventListener("dragstart", function (e) {
    if (isBulkActive() && rangeDrag && e.target && e.target.closest && e.target.closest("#bulkBody")) e.preventDefault();
  }, true);
  document.addEventListener("click", function (e) {
    if (!suppressRangeClick) return;
    if (e.target && e.target.closest && e.target.closest("#bulkRangeBar")) return;
    suppressRangeClick = false;
    if (suppressRangeTimer) { clearTimeout(suppressRangeTimer); suppressRangeTimer = null; }
    e.stopPropagation();
    e.preventDefault();
  }, true);
  document.addEventListener("pointerdown", function (e) {
    if (!isBulkActive()) return;
    var t = e.target;
    if (t && t.closest && t.closest("#bulkBody")) sheetPointerDown = true;
    if (rangeDrag) {
      rangeDrag = null;
      if (rootEl) rootEl.classList.remove("is-bulk-ranging");
      if (rangeScrollRaf) { try { cancelAnimationFrame(rangeScrollRaf); } catch (err) { /* noop */ } rangeScrollRaf = null; }
    }
    beginRangeDragCandidate(e);
  }, true);
  document.addEventListener("pointermove", function (e) {
    if (!rangeDrag) return;
    if (rangeDrag.pointerId != null && e.pointerId != null && e.pointerId !== rangeDrag.pointerId) return;
    rangeDrag.lastY = e.clientY;
    if (!rangeDrag.active) {
      if (Math.abs(e.clientY - rangeDrag.startY) < 4) return;
      var h0 = rangeRowIdAtY(e.clientY);
      if (!h0 || h0 === rangeDrag.anchorRowId) return;
      rangeDrag.active = true;
      rangeDrag.analysis = getBulkAnalysis(ensureBulkState());
      if (rootEl) rootEl.classList.add("is-bulk-ranging");
      try { if (window.getSelection) window.getSelection().removeAllRanges(); } catch (err) { /* noop */ }
      updateRangeDragHover(h0);
      ensureRangeAutoScroll();
    }
    if (e.cancelable) e.preventDefault();
    var hover = rangeRowIdAtY(e.clientY);
    if (hover && (hover !== rangeDrag.hoverRowId || !rangeDrag.preview)) updateRangeDragHover(hover);
    ensureRangeAutoScroll();
  }, { capture: true, passive: false });
  function finishRangeDrag(e, cancelled) {
    if (!rangeDrag) return false;
    var d = rangeDrag;
    if (e && d.pointerId != null && e.pointerId != null && e.pointerId !== d.pointerId) return false;
    rangeDrag = null;
    if (rangeScrollRaf) { try { cancelAnimationFrame(rangeScrollRaf); } catch (err) { /* noop */ } rangeScrollRaf = null; }
    if (rootEl) rootEl.classList.remove("is-bulk-ranging");
    if (!d.active) return false;
    suppressGhostClick();
    if (cancelled) { paintRangeHighlight(rangeSel); return true; }
    var analysis = d.analysis || getBulkAnalysis(ensureBulkState());
    var hover = d.lastY != null ? rangeRowIdAtY(d.lastY) : d.hoverRowId;
    var range = buildRangeSelection(d.field, d.anchorRowId, hover || d.hoverRowId || d.anchorRowId, analysis);
    if (range && range.rowIds.length >= 2) {
      rangeSel = range;
      var wrap = byId("bulkSheetWrap");
      var sc = wrap ? { top: wrap.scrollTop, left: wrap.scrollLeft } : null;
      renderBulk({ preserveFocus: false });
      focusCell(range.anchorRowId, range.field, { select: range.mode === "type" });
      // คงตำแหน่งเลื่อนตารางที่ผู้ใช้ลากไป (โดยเฉพาะหลัง auto-scroll) ไม่กระโดดกลับไปแถวต้นทาง
      if (wrap && sc) { wrap.scrollTop = sc.top; wrap.scrollLeft = sc.left; }
      return true;
    }
    paintRangeHighlight(null);
    if (d.field === "ar") {
      var bulk = ensureBulkState(), rows = bulk.rows, ai = rowIndexById(d.anchorRowId);
      var svc = ai !== -1 ? arServiceOf(rows[ai], analysis.previewById[d.anchorRowId] || null) : null;
      if (!svc) toast("ลากเลือก AR หลายแถวได้เฉพาะแถวบริการเดียวกัน — กรอกบาร์โค้ดหรือกด “กรอกส่วนที่ขาด” ก่อน", "warn");
      else toast("ลากเลือก AR ได้เฉพาะแถวบริการเดียวกัน (" + SERVICE_META[svc].short + ") ที่อยู่ติดกัน", "warn");
    }
    return true;
  }
  document.addEventListener("pointerup", function (e) {
    finishRangeDrag(e, false);
    endSheetPointer();
  }, true);
  document.addEventListener("pointercancel", function (e) {
    finishRangeDrag(e, true);
    endSheetPointer();
  }, true);

  function anyBulkDialogOpen() {
    return !!((bulkLeaveDialog && bulkLeaveDialog.open) || (bulkConfirmDialog && bulkConfirmDialog.open) || (bulkImportDialog && bulkImportDialog.open) || (bulkClearDialog && bulkClearDialog.open) || (bulkHelpDialog && bulkHelpDialog.open));
  }
  document.addEventListener("keydown", function (e) {
    if (!isBulkActive()) return;
    var t = e.target;
    // Dialog ยืนยันรับฝากจำนวนมาก: ไม่ล็อกโฟกัสที่ปุ่ม — Enter = ยืนยันเพิ่มเข้าบิล, Esc = กลับไปแก้ไข (native)
    if (bulkConfirmDialog && bulkConfirmDialog.open) {
      if ((e.key === "Enter" || e.code === "NumpadEnter") && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        var confirmCtl = t && t.closest && t.closest("button, a, input, select, textarea");
        if (!confirmCtl) { e.preventDefault(); bulkConfirmDialog.close("accept"); }
      }
      return;
    }
    // Dialog ล้างข้อมูลทั้งหมด: ไม่ล็อกโฟกัสที่ปุ่ม — Enter = ยืนยันล้างทั้งหมด, Esc = กลับไปแก้ไข (native)
    if (bulkClearDialog && bulkClearDialog.open) {
      if ((e.key === "Enter" || e.code === "NumpadEnter") && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        var clearCtl = t && t.closest && t.closest("button, a, input, select, textarea");
        if (!clearCtl) { e.preventDefault(); bulkClearDialog.close("confirm"); }
      }
      return;
    }
    // While our module dialogs are open, only let native dialog behaviour work (Esc closes natively)
    if (anyBulkDialogOpen()) {
      if (e.key === "Enter" && !e.isComposing && t && t.id === "impKeyInput" && importCtx && importCtx.stage === "need_key") {
        e.preventDefault(); saveImportKeyFromDialog(); return;
      }
      if (isAltLetter(e, "F") || isAltLetter(e, "I") || (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing && (e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter"))) {
        e.preventDefault(); return;
      }
      return;
    }
    // Browser back / Alt+Left -> confirm before leaving
    if (e.code === "BrowserBack" || e.key === "BrowserBack" || (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowLeft" || e.code === "ArrowLeft"))) {
      e.preventDefault(); requestLeave(); return;
    }
    if (isAltLetter(e, "F")) {
      e.preventDefault();
      var prevFillFocus = null;
      if (t && t.closest && t.closest("#bulkBody") && t.getAttribute("data-row-id") && t.getAttribute("data-field")) prevFillFocus = { rowId: t.getAttribute("data-row-id"), field: t.getAttribute("data-field") };
      fillMissing();
      if (prevFillFocus && isBulkActive()) {
        var ae = document.activeElement;
        if (!(ae && ae.closest && ae.closest("#bulkBody"))) focusCell(prevFillFocus.rowId, prevFillFocus.field, { select: false });
      }
      return;
    }
    if (isAltLetter(e, "I")) { e.preventDefault(); openImportIntro(); return; }
    if (isAltShiftC(e)) { e.preventDefault(); openClearAllDialog(); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing && (e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter")) {
      e.preventDefault(); openConfirmDialog(); return;
    }
    if ((e.key === " " || e.code === "Space") && !e.isComposing && t && t.classList && t.classList.contains("ar-cycle")) { e.preventDefault(); return; }
    if (isAltLetter(e, "A", ["ฟ", "ๅ", "ฤ"])) {
      if (t && t.closest && t.closest("#bulkBody")) {
        var arTr = t.closest("tr[data-row-id]");
        if (arTr) {
          e.preventDefault();
          var aid = arTr.getAttribute("data-row-id");
          if (rangeSel && rangeSel.mode === "ar" && rangeSel.rowIds.indexOf(aid) !== -1) cycleArSelection(aid, { focusAr: true });
          else { clearRangeSelection({}); cycleArRow(aid, { focusAr: true }); }
        }
      }
      return;
    }
    if (e.key === "Tab" && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && isBulkGridControl(t)) {
      e.preventDefault(); moveGridHorizontal(t, e.shiftKey ? -1 : 1); return;
    }
    if (e.key === "Enter" && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && isBulkGridControl(t)) {
      e.preventDefault(); moveGridVertical(t, e.shiftKey ? -1 : 1); return;
    }
    if (e.key === "Escape" && !e.isComposing) { if (ctx && typeof ctx.handleEscape === "function") ctx.handleEscape(); return; }
  });
  document.addEventListener("keyup", function (e) {
    if (!isBulkActive()) return;
    if ((e.key === " " || e.code === "Space") && e.target && e.target.classList && e.target.classList.contains("ar-cycle")) e.preventDefault();
  });

  /* ---------------------------------------------------------------------- *
   * Mount / unmount API
   * ---------------------------------------------------------------------- */
  function bindDialog(el, onClose) {
    if (!el) return;
    el.addEventListener("click", function (e) { if (e.target === el) { try { el.close("cancel"); } catch (err) { /* noop */ } } });
    el.addEventListener("close", function () {
      if (el.open) return;
      var rv = el.returnValue || "";
      el.returnValue = "";
      onClose(rv);
    });
  }

  function onBulkWindowResize() {
    if (!isBulkActive()) return;
    paintOnboard(getBulkAnalysis(ensureBulkState()));
    scheduleBulkWindowSync();
  }

  function renderHtml(context) {
    ctx = context;
    mounted = true;
    resetRangeState();
    refreshEngine();
    // กู้คืนร่างตารางก่อนวาดหน้า (renderBulkPageHtml จะเรียก ensureBulkState() สร้างตารางว่างถ้ายังไม่มี)
    if (!bulkState && ctx && typeof ctx.getBulkDraft === "function") {
      var restoredDraftRows = restoreBulkDraft(ctx.getBulkDraft());
      if (restoredDraftRows) bulkState = createBulkState(restoredDraftRows, true);
    }
    ensureBulkState();
    return renderBulkPageHtml();
  }

  function mount(el, context) {
    rootEl = el;
    ctx = context;
    mounted = true;
    resetRangeState();
    resetBulkVirtualState();
    bulkRowHeight = BULK_ROW_H;
    refreshEngine();
    // ถ้าร่างในหน่วยความจำว่าง (เพิ่งเปิดหน้า/เพิ่งโหลดหน้าใหม่) → กู้คืนตารางจาก bulk draft ที่เซิร์ฟเวอร์เก็บไว้
    if (!bulkState && typeof ctx.getBulkDraft === "function") {
      var restoredDraftRows = restoreBulkDraft(ctx.getBulkDraft());
      if (restoredDraftRows) bulkState = createBulkState(restoredDraftRows, true);
    }
    bulkLeaveDialog = byId("bulkLeaveDialog");
    bulkConfirmDialog = byId("bulkConfirmDialog");
    bulkImportDialog = byId("bulkImportDialog");
    bulkClearDialog = byId("bulkClearDialog");
    bulkHelpDialog = byId("bulkHelpDialog");
    // ปิดหน้าต่างวิธีใช้ (ปุ่มปิด / เข้าใจแล้ว / Esc) → คืนโฟกัสให้ปุ่ม “วิธีใช้” เดิม
    var helpDlg = bulkHelpDialog;
    bindDialog(helpDlg, function (rv) {
      if (rv === "unmount" || rv === "reset") { if (helpDlg) helpDlg.innerHTML = ""; return; }
      if (helpDlg) helpDlg.innerHTML = "";
      if (!isBulkActive()) return;
      requestAnimationFrame(function () {
        if (isBulkActive() && !anyBulkDialogOpen()) {
          // คืนโฟกัสให้ปุ่มวิธีใช้ที่มองเห็นอยู่จริง (จอกว้าง = ปุ่มในแถบเครื่องมือ · จอแคบ = ปุ่มไอคอนบนหัวหน้า)
          var hbs = rootEl ? rootEl.querySelectorAll("#bulkHelpBtn, #bulkHelpIconBtn") : [];
          var hb = null;
          for (var hi = 0; hi < hbs.length; hi++) { if (hbs[hi].offsetParent !== null) { hb = hbs[hi]; break; } }
          if (hb && hb.isConnected) { try { hb.focus({ preventScroll: true }); } catch (e) { /* noop */ } }
        }
      });
    });
    bindDialog(bulkClearDialog, function (rv) {
      var c = clearCtx; clearCtx = null;
      var backTo = clearReturnFocus; clearReturnFocus = null;
      if (rv === "confirm" && c) { applyClearAll(c); return; }
      if (rv === "unmount" || rv === "reset") return;
      if (!isBulkActive()) return;
      restoreClearFocus(backTo);
    });
    bindDialog(bulkLeaveDialog, function (rv) {
      if (rv === "leave") { leaveReturnFocus = null; clearBulkDraft(); if (ctx && typeof ctx.leaveApproved === "function") ctx.leaveApproved("#/pos"); return; }
      if (rv === "unmount" || rv === "reset") return;
      var backTo = leaveReturnFocus; leaveReturnFocus = null;
      restoreLeaveFocus(backTo);
    });
    bindDialog(bulkConfirmDialog, function (rv) {
      var c = confirmCtx; confirmCtx = null;
      var backTo = confirmReturnFocus; confirmReturnFocus = null;
      if (rv === "accept" && c) { applyConfirm(c); return; }
      if (rv === "unmount" || rv === "reset") return;
      if (!isBulkActive()) return;
      var restored = false;
      if (backTo && backTo.kind === "grid" && findRowById(backTo.rowId)) restored = focusCell(backTo.rowId, backTo.field, { select: false });
      else if (backTo && backTo.kind === "el" && backTo.el && backTo.el.isConnected) { try { backTo.el.focus({ preventScroll: true }); restored = true; } catch (e1) { /* noop */ } }
      if (!restored && rootEl) {
        var fb = rootEl.querySelector("#bulkConfirmBtn") || rootEl.querySelector("#bulkSheetWrap");
        if (fb) { try { fb.focus({ preventScroll: true }); } catch (e2) { /* noop */ } }
      }
    });
    // จับ element ไว้ในตัวแปร local — event "close" ถูกส่งเป็น task ภายหลัง ถ้า unmount ตั้ง bulkImportDialog = null ไปก่อน
    // การอ้าง bulkImportDialog.innerHTML ใน handler จะเป็น TypeError (null)
    var importDlg = bulkImportDialog;
    bindDialog(importDlg, function (rv) {
      if (rv === "unmount" || rv === "reset") { cleanupImportCtx(); if (importDlg) importDlg.innerHTML = ""; return; }
      cleanupImportCtx();
      if (importDlg) importDlg.innerHTML = "";
      if (isBulkActive() && rv !== "imported") {
        requestAnimationFrame(function () {
          if (isBulkActive() && !anyBulkDialogOpen()) {
            var b = rootEl && rootEl.querySelector("#bulkImportBtn");
            if (b) { try { b.focus({ preventScroll: true }); } catch (e) { /* noop */ } }
          }
        });
      }
    });
    var originEl = byId("bulkOriginText");
    if (originEl) originEl.innerHTML = originChipTextHtml();
    bulkDraftLastSaved = JSON.stringify(serializeBulkDraft());
    bulkDraftDirty = false;
    ensureBufferRows(bulkState);
    renderBulk({ resetScroll: true });
    // virtual scroll: ซิงก์ช่วงแถวที่เรนเดอร์ตามการเลื่อน + ตามขนาดหน้าต่าง
    var wrapEl = byId("bulkSheetWrap");
    if (wrapEl) wrapEl.addEventListener("scroll", scheduleBulkWindowSync, { passive: true });
    window.addEventListener("resize", onBulkWindowResize);
    // update clock
    clocks.forEach(function (t) { clearInterval(t); });
    clocks = [setInterval(function () {
      if (!isBulkActive()) return;
      var elc = rootEl && rootEl.querySelector(".bulk-top .pos-clock");
      if (elc) elc.innerHTML = clockHtml();
    }, 20000)];
  }

  function unmount() {
    if (!mounted && !rootEl) return;
    // close dialogs without triggering navigation
    ["bulkLeaveDialog", "bulkConfirmDialog", "bulkImportDialog", "bulkClearDialog", "bulkHelpDialog"].forEach(function (id) {
      var d = byId(id);
      if (d && d.open) { try { d.close("unmount"); } catch (e) { /* noop */ } }
    });
    cleanupImportCtx();
    clocks.forEach(function (t) { clearInterval(t); });
    clocks = [];
    cancelBulkRefresh();
    if (bulkDraftTimer) { clearTimeout(bulkDraftTimer); bulkDraftTimer = null; }
    bulkDraftDirty = false;
    bulkDraftLastSaved = "";
    if (bulkAttentionTimer) { clearTimeout(bulkAttentionTimer); bulkAttentionTimer = null; }
    if (bulkScrollRaf) { try { cancelAnimationFrame(bulkScrollRaf); } catch (e) { /* noop */ } bulkScrollRaf = null; }
    window.removeEventListener("resize", onBulkWindowResize);
    sheetPointerDown = false; pendingBlurRender = false;
    resetRangeState();
    // ล้างตารางที่ค้างในหน่วยความจำเมื่อออกจากหน้า (กันข้อมูลเก่าโผล่กลับ + คืน RAM) — เปิดหน้าใหม่เริ่มตารางว่าง
    bulkState = null;
    resetBulkVirtualState();
    bulkRowHeight = BULK_ROW_H;
    bulkLastDataCount = null;
    bulkCellCache = {};
    bulkRowRenderKey = {};
    barcodeEvalCache = {};
    compactCache = {};
    bulkAnalysisCache = null;
    rowFeeCache = {};
    areaCache = {};
    confirmCtx = null; confirmReturnFocus = null; leaveReturnFocus = null;
    clearCtx = null; clearReturnFocus = null;
    mounted = false;
    bulkLeaveDialog = bulkConfirmDialog = bulkImportDialog = bulkClearDialog = bulkHelpDialog = null;
    rootEl = null;
  }

  // เรียกหลังแก้ settings ภายนอก (ต้นทาง/ค่าเชื้อเพลิง/ค่าบริการร้าน) → คิดราคาใหม่ทั้งตารางโดยไม่ล้างข้อมูล
  function refreshAfterSettingsChange() {
    if (!mounted) return;
    refreshEngine();
    rowFeeCache = {};
    areaCache = {};
    barcodeEvalCache = {};
    compactCache = {};
    bulkAnalysisCache = null;
    var originEl = byId("bulkOriginText");
    if (originEl) originEl.innerHTML = originChipTextHtml();
    var flagsEl = byId("bulkFeeFlags");
    if (flagsEl) flagsEl.innerHTML = feeFlagsHtml();
    if (isBulkActive()) renderBulk({ preserveFocus: true });
  }

  // ล้างตารางทั้งหมดแล้วเริ่มใหม่ (เรียกจากปุ่ม “เริ่มรายการใหม่” ในหน้าใบฝากรวม หรือปุ่มล้างทั้งหมด)
  function resetTable(silent) {
    if (!mounted) return false;
    pendingBlurRender = false;
    resetRangeState();
    bulkState = createBulkState(makeBlankRows(BUFFER_BLANKS), false);
    clearBulkDraft();
    ensureBufferRows(bulkState);
    resetBulkVirtualState();
    bulkCellCache = {};
    bulkRowRenderKey = {};
    invalidateBulkAnalysis();
    if (isBulkActive()) {
      renderBulk({ resetScroll: true, preserveFocus: false });
      focusFirstBlankCell();
    }
    if (!silent) toast("ล้างข้อมูลทั้งหมดแล้ว — เริ่มตารางใหม่ " + BUFFER_BLANKS + " แถ่ว่าง", "success");
    return true;
  }

  window.CABulkPage = {
    renderHtml: renderHtml,
    mount: mount,
    unmount: unmount,
    requestLeave: requestLeave,
    focusEntry: function () { if (isBulkActive()) focusFirstBlankCell(); },
    hasData: function () { return !!(bulkState && getBulkAnalysis(bulkState).dataCount > 0); },
    flushDraft: function (keepalive) { flushBulkDraft(keepalive === true); },
    refreshSettings: refreshAfterSettingsChange,
    resetTable: resetTable
  };
})();
