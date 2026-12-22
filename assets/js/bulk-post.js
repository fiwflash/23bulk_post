/* ============================================================================
 * 23BULK POST — app shell สำหรับโปรแกรมใบฝากรวมแบบ standalone (prototype)
 * ----------------------------------------------------------------------------
 * หน้าที่:
 *   - โหลด/บันทึก settings (ร้าน, ต้นทาง, ค่าเชื้อเพลิง, preset ผู้ฝากส่ง, ตัวเลือก A4)
 *   - ประกอบหน้ารายการ (window.CABulkPage จาก bulk-pos.js) + ส่ง ctx ให้
 *   - เมื่อผู้ใช้กดยืนยันในตาราง → เปิดหน้า "ใบฝากรวม" (ตัวอย่างกระดาษ A4)
 *       เลือก/บันทึก/ลบ preset ผู้ฝากส่ง · แก้หัวกระดาษ · พิมพ์ A4 (ป.48)
 *   - ไม่มีใบเสร็จ/การชำระเงิน/บิล — ตัดออกจากระบบหลักทั้งหมด
 * ========================================================================== */
(function () {
  "use strict";

  var Core = window.CAReceiptPrintCore;
  var Pricing = window.CAPricing;

  var RECEIPT_A4_PRESET_MAX = 50;
  var RECEIPT_A4_PRESET_NAME_MAX = 92;
  var RECEIPT_A4_PRESET_ADDR_MAX = 220;
  var THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

  var A4_SERVICE_SHORT = {
    EMS: "EMS", EMS_LARGE: "EMS ขนาดใหญ่", ECOPOST: "eCo-Post", PARCEL: "Parcel",
    REGISTERED_MAIL: "ลงทะเบียน", ORDINARY_MAIL: "จดหมายธรรมดา", MONEY_ORDER: "ธนาณัติ", SUPPLIES: "วัสดุ/แพ็กกิ่ง"
  };

  var app = document.getElementById("app");
  var docDialog = document.getElementById("bulkDocDialog");
  var senderDialog = document.getElementById("senderDialog");
  var settingsDialog = document.getElementById("settingsDialog");
  var printArea = document.getElementById("printArea");
  var toastRoot = document.getElementById("toastRoot");

  var toastTimer = 0;
  var docPreviewTimer = 0;
  var writeChain = Promise.resolve();

  var state = {
    serverMode: false,
    settings: null,
    bulkDraft: null,
    a4: {
      presetId: "", senderName: "", senderAddress: "", docDate: "",
      showBrand: true, showFormNo: true, showOfficer: true, showStamp: true
    },
    doc: null
  };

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
  function byId(id) { return document.getElementById(id); }
  function setText(id, text) { var el = byId(id); if (el) el.textContent = text; }
  function newId(prefix) {
    return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }
  function trimLine(v, max) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
  }
  function trimMulti(v, max) {
    return String(v == null ? "" : v).replace(/\r\n?/g, "\n").trim().slice(0, max);
  }
  function roundBaht2(n) { return Math.round(Number(n) * 100) / 100; }
  function formatThaiDate(d) {
    return d.getDate() + " " + THAI_MONTHS[d.getMonth()] + " " + (d.getFullYear() + 543);
  }
  function baht(satang) {
    try { return Pricing.formatBaht(satang); } catch (err) { return String(satang); }
  }

  function toast(message, tone) {
    if (!toastRoot) return;
    var cls = tone === "error" ? "toast-error" : tone === "warn" ? "toast-warn" : tone === "info" ? "" : "toast-success";
    var ic = tone === "error" ? "i-x" : tone === "warn" ? "i-alert" : tone === "info" ? "i-info" : "i-check";
    toastRoot.innerHTML = '<div class="toast ' + cls + '">' + icon(ic) + "<span>" + esc(message) + "</span></div>";
    toastRoot.classList.add("is-visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastRoot.classList.remove("is-visible"); }, 3600);
  }

  /* ---------------------------------------------------------------------- *
   * Settings (standalone subset) — ค่าเริ่มต้นมาจาก assets/js/data.js
   * ---------------------------------------------------------------------- */
  function baseShop() {
    var sh = (window.CA_DATA && window.CA_DATA.shop) || {};
    return {
      name: trimLine(sh.name, 120) || "ร้านของฉัน",
      address: trimMulti(sh.address, 500),
      phone: trimLine(sh.phone, 60)
    };
  }

  function defaultSettings() {
    var data = window.CA_DATA || {};
    var sh = baseShop();
    var origin = (data.shop && data.shop.origin) || {};
    var fuel = (data.surcharges && data.surcharges.fuel) || {};
    var rules = null;
    try { rules = window.CABarcode && typeof window.CABarcode.defaultBarcodeRules === "function" ? window.CABarcode.defaultBarcodeRules() : null; } catch (err) { rules = null; }
    return {
      origin: {
        postcode: /^\d{5}$/.test(String(origin.postcode || "")) ? String(origin.postcode) : "10250",
        areaGroupId: origin.areaGroupId !== undefined && origin.areaGroupId !== null && origin.areaGroupId !== "" ? Number(origin.areaGroupId) : null
      },
      shop: sh,
      fuel: {
        enabled: fuel.enabled !== false,
        amountBaht: Number.isFinite(Number(fuel.amountBaht)) && Number(fuel.amountBaht) >= 0 ? roundBaht2(Number(fuel.amountBaht)) : 3,
        mergeIntoPostage: fuel.mergeIntoPostage === true
      },
      receiptA4: { showBrand: true, showFormNo: true, showOfficer: true, showStamp: true },
      receiptA4Presets: [],
      senderPresetId: "",
      barcodeRules: rules
    };
  }

  function normalizeA4PresetText(v, maxLen, multiline) {
    var s = String(v == null ? "" : v);
    if (multiline) {
      s = s.replace(/\r\n?/g, "\n").split("\n").map(function (line) { return line.replace(/[ \t]+/g, " ").trim(); }).join("\n").trim();
    } else {
      s = s.replace(/\s+/g, " ").trim();
    }
    return s.slice(0, maxLen);
  }

  function normalizeReceiptA4Presets(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    var seenIds = {};
    var seenNames = {};
    for (var i = 0; i < raw.length && out.length < RECEIPT_A4_PRESET_MAX; i++) {
      var it = raw[i];
      if (!it || typeof it !== "object") continue;
      var name = normalizeA4PresetText(it.name, RECEIPT_A4_PRESET_NAME_MAX, false);
      if (!name || seenNames[name]) continue;
      var address = normalizeA4PresetText(it.address, RECEIPT_A4_PRESET_ADDR_MAX, true);
      var id = String(it.id == null ? "" : it.id).trim().slice(0, 48) || newId("a4p");
      while (seenIds[id]) id = newId("a4p");
      seenIds[id] = true;
      seenNames[name] = true;
      out.push({ id: id, name: name, address: address });
    }
    return out;
  }

  function normalizeSettings(raw) {
    var def = defaultSettings();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return def;
    var s = def;
    if (raw.origin && /^\d{5}$/.test(String(raw.origin.postcode || ""))) {
      s.origin = {
        postcode: String(raw.origin.postcode),
        areaGroupId: raw.origin.areaGroupId !== null && raw.origin.areaGroupId !== undefined && raw.origin.areaGroupId !== "" ? Number(raw.origin.areaGroupId) : null
      };
    }
    if (raw.shop && typeof raw.shop === "object") {
      var nm = trimLine(raw.shop.name, 120);
      var ad = trimMulti(raw.shop.address, 500);
      var ph = raw.shop.phone === undefined || raw.shop.phone === null ? def.shop.phone : trimLine(raw.shop.phone, 60);
      s.shop = { name: nm || def.shop.name, address: ad || "", phone: ph };
    }
    if (raw.fuel && typeof raw.fuel === "object") {
      var amt = Number(raw.fuel.amountBaht);
      s.fuel = {
        enabled: raw.fuel.enabled !== false,
        amountBaht: Number.isFinite(amt) && amt >= 0 ? roundBaht2(Math.min(amt, 99999)) : def.fuel.amountBaht,
        mergeIntoPostage: raw.fuel.mergeIntoPostage === true
      };
    }
    if (raw.receiptA4 && typeof raw.receiptA4 === "object") {
      s.receiptA4 = {
        showBrand: raw.receiptA4.showBrand !== false,
        showFormNo: raw.receiptA4.showFormNo !== false,
        showOfficer: raw.receiptA4.showOfficer !== false,
        showStamp: raw.receiptA4.showStamp !== false
      };
    }
    if (raw.receiptA4Presets !== undefined) s.receiptA4Presets = normalizeReceiptA4Presets(raw.receiptA4Presets);
    s.senderPresetId = typeof raw.senderPresetId === "string" ? raw.senderPresetId.slice(0, 48) : "";
    if (raw.barcodeRules && typeof raw.barcodeRules === "object" && Array.isArray(raw.barcodeRules.rules)) {
      s.barcodeRules = raw.barcodeRules;
    }
    return s;
  }

  // ส่งค่าที่แก้ได้ (ต้นทาง/ค่าเชื้อเพลิง) เข้า CA_DATA ก่อนคิดราคา — ค่าบริการไปรษณีย์/ร้านใช้ตารางกลางใน data.js
  function applyRuntimeSettings() {
    var data = window.CA_DATA;
    if (!data) return;
    if (data.shop) data.shop.origin = { postcode: state.settings.origin.postcode, areaGroupId: state.settings.origin.areaGroupId };
    if (data.surcharges && data.surcharges.fuel) {
      data.surcharges.fuel.enabled = state.settings.fuel.enabled !== false;
      data.surcharges.fuel.amountBaht = Number(state.settings.fuel.amountBaht) || 0;
      data.surcharges.fuel.mergeIntoPostage = state.settings.fuel.mergeIntoPostage === true;
    }
  }

  /* ---------------------------------------------------------------------- *
   * Server persistence (data/settings.json + data/bulk-draft.json)
   * ---------------------------------------------------------------------- */
  function sendJson(method, url, body, opts) {
    var init = { method: method, headers: { "Content-Type": "application/json" } };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (opts && opts.keepalive) init.keepalive = true;
    return fetch(url, init).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
        if (!res.ok || !data || data.ok === false) {
          throw new Error((data && data.error) || ("เซิร์ฟเวอร์ตอบกลับ " + res.status));
        }
        return data;
      });
    });
  }

  function queueWrite(fn, label) {
    writeChain = writeChain.then(fn).catch(function (err) {
      console.error("[write] " + label + ": " + (err && err.message ? err.message : err));
      toast(label + "ไม่สำเร็จ: " + (err && err.message ? err.message : err), "error");
    });
    return writeChain;
  }

  function saveSettings() {
    if (!state.serverMode) return Promise.resolve();
    var snapshot = JSON.parse(JSON.stringify(state.settings));
    return queueWrite(function () { return sendJson("PUT", "/api/settings", { settings: snapshot }); }, "บันทึกการตั้งค่า");
  }

  function saveDraft(draft, keepalive) {
    if (!state.serverMode) return;
    var payload = { draft: draft ? { version: 1, rows: draft.rows } : null };
    if (keepalive) {
      sendJson("PUT", "/api/bulk-draft", payload, { keepalive: true }).catch(function (err) { console.error("[draft keepalive] " + err.message); });
      return;
    }
    queueWrite(function () { return sendJson("PUT", "/api/bulk-draft", payload); }, "บันทึกร่างรายการ");
  }

  /* ---------------------------------------------------------------------- *
   * A4 helpers (ใบฝากรวม ป.48) — ใช้หน้าตา/กติกาเดียวกับฉบับใน CA POST
   * ---------------------------------------------------------------------- */
  function gramNumberText(n) {
    var num = Number(n);
    if (!Number.isFinite(num)) return "0";
    if (Math.abs(num - Math.round(num)) < 1e-9) return Math.round(num).toLocaleString("en-US");
    return num.toLocaleString("en-US", { maximumFractionDigits: 3 });
  }
  function barcodeDisplayText(compact) {
    var c = String(compact == null ? "" : compact);
    if (!c) return "";
    if (/^[A-Z]{2}\d{9}TH$/.test(c) && window.CABarcode && typeof window.CABarcode.formatTrackingCode === "function") {
      return window.CABarcode.formatTrackingCode(c);
    }
    return c;
  }
  function receiptA4MoneyText(satang) {
    var n = Math.round(Number(satang) || 0);
    if (n % 100 === 0) return Math.round(n / 100).toLocaleString("en-US");
    try { return Pricing.formatBaht(n, false); } catch (err) { return (n / 100).toFixed(2); }
  }
  function receiptA4Settings() {
    var raw = state.settings && state.settings.receiptA4 && typeof state.settings.receiptA4 === "object" ? state.settings.receiptA4 : {};
    return {
      showBrand: raw.showBrand !== false,
      showFormNo: raw.showFormNo !== false,
      showOfficer: raw.showOfficer !== false,
      showStamp: raw.showStamp !== false
    };
  }
  function receiptA4Footnote(showFormNo) {
    return showFormNo
      ? "แบบฟอร์ม ป.48 · ใบรับฝากรวม (RECEIPT FOR BULK POSTING) · พิมพ์จากระบบ 23BULK POST"
      : "ใบรับฝากรวม (RECEIPT FOR BULK POSTING) · พิมพ์จากระบบ 23BULK POST";
  }
  function receiptA4AddrLines(a4) {
    return String((a4 && a4.senderAddress) || "").split(/\r?\n/).filter(function (l) { return l.trim(); }).length || 1;
  }
  function receiptA4NameLines(a4) {
    var len = String((a4 && a4.senderName) || "").trim().length;
    return Math.max(1, Math.ceil(len / 48));
  }
  function receiptA4PaginationOpts(a4) {
    return { senderAddressLines: receiptA4AddrLines(a4), senderNameLines: receiptA4NameLines(a4) };
  }

  function receiptA4PageHtml(doc, a4, page, totals, serviceLabels, arCount) {
    var showBrand = a4.showBrand !== false;
    var showFormNo = a4.showFormNo !== false;
    var showOfficer = a4.showOfficer !== false;
    var showStamp = a4.showStamp !== false;
    var shopName = String(state.settings.shop.name || "");
    var rowsHtml = page.rows.map(function (row, i) {
      var seq = page.rowStart + i + 1;
      var codeTxt = row.code ? barcodeDisplayText(row.code) : "—";
      var arTxt = row.arTracking ? barcodeDisplayText(row.arTracking) : "";
      var weightTxt = row.weightG > 0 ? gramNumberText(row.weightG) : (row.weightText || "—");
      return "<tr>" +
        '<td class="a4-seq">' + seq.toLocaleString("en-US") + "</td>" +
        '<td class="a4-name">' + esc(row.name || "—") + "</td>" +
        '<td class="a4-center">' + esc(row.postcode || "—") + "</td>" +
        '<td class="a4-code"><div class="a4-code-main">' + esc(codeTxt) + "</div>" +
          (arTxt ? '<div class="a4-ar-code"><span class="a4-ar-star">*</span> ' + esc(arTxt) + "</div>" : "") + "</td>" +
        '<td class="a4-num">' + esc(weightTxt) + "</td>" +
        '<td class="a4-num">' + esc(receiptA4MoneyText(row.feeSatang)) + "</td>" +
        '<td class="a4-note">' + esc(row.note || "—") + "</td>" +
        "</tr>";
    }).join("");
    var isMulti = page.totalPages > 1;
    var topHtml = '<div class="a4-top" data-a4-block="top"' + (!showBrand && !showFormNo && !isMulti ? " hidden" : "") + ">" +
        '<div class="a4-brand" data-a4-block="brand"' + (showBrand ? "" : " hidden") + '><span class="a4-postmark">ไปรษณีย์ไทย</span><span class="a4-postsub">THAILAND POST</span></div>' +
        '<div class="a4-top-right">' +
          (isMulti ? '<span class="a4-page-no">หน้า ' + page.no + " / " + page.totalPages + "</span>" : "") +
          '<span class="a4-form" data-a4-block="form"' + (showFormNo ? "" : " hidden") + ">ป.48</span>" +
        "</div>" +
      "</div>";
    var chipsHtml = serviceLabels.map(function (label) {
      return '<span class="a4-svc-chip">' + icon("i-check") + esc(label) + "</span>";
    }).join("");
    var rowsAreaHtml = page.isLast
      ? '<div class="a4-summary-row">' +
          "<div>รวมทั้งสิ้น <strong>" + totals.count.toLocaleString("en-US") + " ฉบับ/ห่อ</strong> · น้ำหนักรวม <strong>" + gramNumberText(totals.weightGrams) + " กรัม</strong></div>" +
          '<div class="is-money">เป็นเงิน <strong>' + esc(receiptA4MoneyText(totals.totalSatang)) + "</strong> บาท</div>" +
        "</div>" +
        '<div class="a4-bottom" data-a4-block="sign"' + (!showOfficer && !showStamp ? " hidden" : "") + ">" +
          '<div class="a4-officer" data-a4-block="officer"' + (showOfficer ? "" : " hidden") + '><div class="a4-line"></div><span>พนักงานรับฝาก</span><small>' + esc(shopName) + "</small></div>" +
          '<div class="a4-stamp" data-a4-block="stamp"' + (showStamp ? "" : " hidden") + '><span>ตราประจำวัน</span><div class="a4-stamp-circle"></div></div>' +
        "</div>"
      : '<div class="a4-more-note">มีรายการต่อในหน้าถัดไป — หน้า ' + (page.no + 1) + " / " + page.totalPages + "</div>";
    var pageHeadHtml = page.isFirst
      ? topHtml +
        '<div class="a4-title"><h3>ใบรับฝากรวม</h3><p>RECEIPT FOR BULK POSTING</p></div>' +
        '<div class="a4-services"><span class="a4-services-label">ได้รับฝาก</span>' + chipsHtml + "</div>" +
        '<div class="a4-sender">' +
          '<div class="a4-sender-main">' +
            '<div class="a4-sender-line"><span class="a4-kicker">จาก / FROM</span><strong class="a4-sender-name" data-a4-preview="name">' + esc(a4.senderName || "—") + "</strong></div>" +
            '<div class="a4-sender-line"><span class="a4-kicker">ที่อยู่ / ADDRESS</span><div class="a4-sender-addr" data-a4-preview="addr">' + esc(a4.senderAddress || "—") + "</div></div>" +
          "</div>" +
          '<div class="a4-sender-date"><span>วันที่ฝากส่ง</span><strong data-a4-preview="date">' + esc(a4.docDate || "—") + "</strong></div>" +
        "</div>"
      : '<div class="a4-cont-head">' +
          '<span class="a4-cont-title">ใบรับฝากรวม (ต่อ)<small>RECEIPT FOR BULK POSTING</small></span>' +
          '<span class="a4-cont-mid">ผู้ฝากส่ง: <strong data-a4-preview="name">' + esc(a4.senderName || "—") + "</strong></span>" +
          '<span class="a4-cont-right">วันที่ฝากส่ง: <strong data-a4-preview="date">' + esc(a4.docDate || "—") + "</strong> · หน้า " + page.no + " / " + page.totalPages + "</span>" +
        "</div>";
    return '<article class="a4-paper" data-a4-page="' + page.no + '" aria-label="ใบรับฝากรวม หน้า ' + page.no + " จาก " + page.totalPages + '">' +
      pageHeadHtml +
      '<table class="a4-table">' +
        '<caption class="sr-only">รายการรับฝากรวมสำหรับพิมพ์กระดาษ A4</caption>' +
        "<colgroup>" +
          '<col class="a4-col-seq"><col class="a4-col-name"><col class="a4-col-zip"><col class="a4-col-code"><col class="a4-col-weight"><col class="a4-col-fee"><col class="a4-col-note">' +
        "</colgroup>" +
        "<thead><tr>" +
          '<th scope="col">ลำดับ</th>' +
          '<th scope="col">ชื่อผู้รับ</th>' +
          '<th scope="col">ปลายทาง<small>รหัสไปรษณีย์</small></th>' +
          '<th scope="col">เลขที่<small>บาร์โค้ด</small></th>' +
          '<th scope="col">น้ำหนัก<small>กรัม</small></th>' +
          '<th scope="col">ค่าบริการ<small>บาท</small></th>' +
          '<th scope="col">หมายเหตุ</th>' +
        "</tr></thead>" +
        "<tbody>" + rowsHtml + "</tbody>" +
      "</table>" +
      (arCount > 0 ? '<div class="a4-star-note"><span class="a4-ar-star">*</span> เลขติดตามใบตอบรับ (AR)</div>' : "") +
      rowsAreaHtml +
      '<div class="a4-footnote" data-a4-foot>' + esc(receiptA4Footnote(showFormNo)) + "</div>" +
    "</article>";
  }

  function a4ToggleHtml(id, checked, title, desc) {
    return '<label class="ptoggle"><input type="checkbox" id="' + id + '"' + (checked !== false ? " checked" : "") + ">" +
      '<span class="ptoggle-track" aria-hidden="true"></span>' +
      '<span class="ptoggle-body"><strong>' + esc(title) + "</strong><small>" + esc(desc) + "</small></span></label>";
  }

  /* ---------------------------------------------------------------------- *
   * Sender presets (หัวกระดาษใบฝากรวม) — เก็บใน settings.receiptA4Presets
   * ---------------------------------------------------------------------- */
  function a4Presets() {
    return state.settings && Array.isArray(state.settings.receiptA4Presets) ? state.settings.receiptA4Presets : [];
  }

  function getPresetState(a4) {
    var presets = a4Presets();
    var selectedId = String(a4 && a4.presetId || "");
    var selected = selectedId ? (presets.find(function (p) { return p.id === selectedId; }) || null) : null;
    var name = normalizeA4PresetText(a4 && a4.senderName, RECEIPT_A4_PRESET_NAME_MAX, false);
    var address = normalizeA4PresetText(a4 && a4.senderAddress, RECEIPT_A4_PRESET_ADDR_MAX, true);
    var dirty = !!selected && (selected.name !== name || selected.address !== address);
    var saveLabel = "บันทึกเป็นผู้ฝากส่งประจำ";
    var status = presets.length
      ? "เลือกจากรายการ หรือกรอกชื่อ/ที่อยู่แล้วกดบันทึกเป็น preset ใหม่"
      : "ยังไม่มีผู้ฝากส่งประจำ — กรอกชื่อ/ที่อยู่แล้วกดบันทึกเพื่อใช้ซ้ำ";
    if (selected) {
      saveLabel = "อัปเดต preset นี้";
      status = dirty
        ? "มีการแก้ไขจาก preset นี้ — กดปุ่มเพื่อบันทึกทับ (ไม่บันทึกอัตโนมัติ)"
        : "กำลังใช้ preset: " + selected.name;
    }
    return { presets: presets, selectedId: selected ? selected.id : "", selected: selected, dirty: dirty, saveLabel: saveLabel, status: status };
  }

  function presetOptionsHtml(selectedId) {
    return '<option value="">— ใช้ค่าตามร้าน / กำหนดเอง —</option>' + a4Presets().map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === selectedId ? " selected" : "") + ">" + esc(p.name) + "</option>";
    }).join("");
  }

  function presetBoxHtml(prefix) {
    var ps = getPresetState(state.a4);
    return '<div class="a4-preset-box">' +
      '<label class="a4-preset-title" for="' + prefix + 'PresetSelect">ผู้ฝากส่งประจำ (Preset)</label>' +
      '<div class="a4-preset-row">' +
        '<select id="' + prefix + 'PresetSelect" class="input a4-preset-select" aria-label="เลือกผู้ฝากส่งประจำ">' + presetOptionsHtml(ps.selectedId) + "</select>" +
        '<button type="button" class="icon-btn a4-preset-del" id="' + prefix + 'PresetDeleteBtn" data-preset-action="delete" aria-label="' + (ps.selected ? "ลบผู้ฝากส่งประจำ " + esc(ps.selected.name) : "ลบผู้ฝากส่งประจำที่เลือก") + '" title="ลบ preset ที่เลือก"' + (ps.selected ? "" : " disabled") + ">" + icon("i-trash") + "</button>" +
      "</div>" +
      '<button type="button" class="btn btn-ghost btn-sm a4-preset-save' + (ps.selected ? " is-update" : "") + '" id="' + prefix + 'PresetSaveBtn" data-preset-action="save"' + (ps.selected && !ps.dirty ? " disabled" : "") + ">" +
        icon(ps.selected ? "i-check" : "i-plus") + '<span class="a4-preset-save-label">' + esc(ps.saveLabel) + "</span></button>" +
      '<p class="a4-preset-hint" id="' + prefix + 'PresetStatus" role="status" aria-live="polite">' + esc(ps.status) + "</p>" +
    "</div>";
  }

  function paintTopSender() {
    var nameEl = byId("topSenderName");
    if (nameEl) nameEl.textContent = state.a4.senderName || "ยังไม่ได้ตั้งค่า";
    var dot = byId("topSenderPresetDot");
    if (dot) dot.hidden = !state.a4.presetId;
    var btn = byId("topSenderBtn");
    if (btn) {
      var ps = getPresetState(state.a4);
      btn.title = ps.selected ? "ผู้ฝากส่งประจำ: " + ps.selected.name + " — คลิกเพื่อเปลี่ยน/บันทึก preset" : "ผู้ฝากส่งปัจจุบัน (กำหนดเอง) — คลิกเพื่อเลือก/บันทึก preset";
    }
  }

  function paintPresetControls(root, prefix) {
    if (!root) return;
    var ps = getPresetState(state.a4);
    var sel = byId(prefix + "PresetSelect");
    if (sel) { sel.innerHTML = presetOptionsHtml(ps.selectedId); sel.value = ps.selectedId; }
    var del = byId(prefix + "PresetDeleteBtn");
    if (del) {
      del.disabled = !ps.selected;
      del.title = "ลบ preset ที่เลือก";
      del.setAttribute("aria-label", ps.selected ? "ลบผู้ฝากส่งประจำ " + ps.selected.name : "ลบผู้ฝากส่งประจำที่เลือก");
    }
    var saveBtn = byId(prefix + "PresetSaveBtn");
    if (saveBtn) {
      saveBtn.disabled = !!ps.selected && !ps.dirty;
      saveBtn.classList.toggle("is-update", !!ps.selected);
      saveBtn.innerHTML = icon(ps.selected ? "i-check" : "i-plus") + '<span class="a4-preset-save-label">' + esc(ps.saveLabel) + "</span>";
    }
    var status = byId(prefix + "PresetStatus");
    if (status) status.textContent = ps.status;
  }

  function setSenderInputs() {
    if (senderDialog.open) {
      var sn = byId("sdSenderName"), sa = byId("sdSenderAddress");
      if (sn) sn.value = state.a4.senderName || "";
      if (sa) sa.value = state.a4.senderAddress || "";
    }
    if (docDialog.open) {
      var dn = byId("a4SenderName"), da = byId("a4SenderAddress");
      if (dn) dn.value = state.a4.senderName || "";
      if (da) da.value = state.a4.senderAddress || "";
    }
  }

  function refreshPresetUI() {
    paintTopSender();
    if (senderDialog.open) paintPresetControls(senderDialog, "sd");
    if (docDialog.open) {
      paintPresetControls(docDialog, "doc");
      refreshDocPages();
    }
  }

  function focusSenderName() {
    var el = docDialog.open ? byId("a4SenderName") : (senderDialog.open ? byId("sdSenderName") : null);
    if (!el) return;
    try { el.focus({ preventScroll: true }); el.select(); } catch (err) { try { el.focus(); } catch (err2) { /* noop */ } }
  }

  function selectPreset(presetId, opts) {
    var p = presetId ? a4Presets().find(function (x) { return x.id === presetId; }) : null;
    if (p) {
      state.a4.presetId = p.id;
      state.a4.senderName = p.name;
      state.a4.senderAddress = p.address;
      state.settings.senderPresetId = p.id;
    } else {
      state.a4.presetId = "";
      state.a4.senderName = state.settings.shop.name;
      state.a4.senderAddress = state.settings.shop.address;
      state.settings.senderPresetId = "";
    }
    setSenderInputs();
    saveSettings();
    refreshPresetUI();
    if (opts && opts.toast) toast(opts.toast, "success");
  }

  // บันทึก preset ใหม่ / อัปเดต preset ที่เลือก (ต้องกดปุ่มเองเท่านั้น — ไม่บันทึกอัตโนมัติขณะพิมพ์)
  function saveA4Preset() {
    var name = normalizeA4PresetText(state.a4.senderName, RECEIPT_A4_PRESET_NAME_MAX, false);
    var address = normalizeA4PresetText(state.a4.senderAddress, RECEIPT_A4_PRESET_ADDR_MAX, true);
    if (!name) {
      toast("กรุณากรอกชื่อผู้ฝากส่งก่อนบันทึกเป็นผู้ฝากส่งประจำ", "error");
      focusSenderName();
      return;
    }
    if (!Array.isArray(state.settings.receiptA4Presets)) state.settings.receiptA4Presets = [];
    var presets = state.settings.receiptA4Presets;
    var selectedId = String(state.a4.presetId || "");
    var selected = selectedId ? presets.find(function (p) { return p.id === selectedId; }) : null;

    if (selected) {
      if (selected.name === name && selected.address === address) {
        toast("preset ผู้ฝากส่งนี้เป็นข้อมูลล่าสุดอยู่แล้ว", "info");
        return;
      }
      var clash = presets.find(function (p) { return p.id !== selected.id && p.name === name; });
      if (clash) {
        toast("มีชื่อผู้ฝากส่ง “" + name + "” อยู่ในรายการแล้ว — ใช้ชื่ออื่นหรือเลือก preset นั้น", "error");
        focusSenderName();
        return;
      }
      selected.name = name;
      selected.address = address;
      state.a4.senderName = name;
      state.a4.senderAddress = address;
      state.settings.senderPresetId = selected.id;
      saveSettings();
      refreshPresetUI();
      toast("อัปเดตผู้ฝากส่งประจำ “" + name + "” แล้ว", "success");
      return;
    }

    var existing = presets.find(function (p) { return p.name === name; });
    if (existing) {
      if (!window.confirm("มีชื่อผู้ฝากส่ง “" + name + "” อยู่ในรายการ preset แล้ว — ต้องการอัปเดตที่อยู่ของรายการเดิมหรือไม่?")) {
        focusSenderName();
        return;
      }
      existing.address = address;
      state.a4.presetId = existing.id;
      state.a4.senderName = name;
      state.a4.senderAddress = address;
      state.settings.senderPresetId = existing.id;
      setSenderInputs();
      saveSettings();
      refreshPresetUI();
      toast("อัปเดตผู้ฝากส่งประจำ “" + name + "” แล้ว", "success");
      return;
    }

    if (presets.length >= RECEIPT_A4_PRESET_MAX) {
      toast("บันทึกผู้ฝากส่งประจำได้สูงสุด " + RECEIPT_A4_PRESET_MAX + " รายการ — ลบรายการที่เลิกใช้ก่อน", "error");
      return;
    }
    var preset = { id: newId("a4p"), name: name, address: address };
    presets.push(preset);
    state.a4.presetId = preset.id;
    state.a4.senderName = name;
    state.a4.senderAddress = address;
    state.settings.senderPresetId = preset.id;
    setSenderInputs();
    saveSettings();
    refreshPresetUI();
    toast("บันทึกผู้ฝากส่งประจำ “" + name + "” แล้ว", "success");
  }

  function deleteA4Preset() {
    var id = String(state.a4.presetId || "");
    if (!id) return;
    var presets = a4Presets();
    var idx = presets.findIndex(function (p) { return p.id === id; });
    if (idx === -1) {
      state.a4.presetId = "";
      paintTopSender();
      if (senderDialog.open) paintPresetControls(senderDialog, "sd");
      if (docDialog.open) paintPresetControls(docDialog, "doc");
      return;
    }
    var target = presets[idx];
    if (!window.confirm("ลบผู้ฝากส่งประจำ “" + target.name + "” ออกจากรายการหรือไม่?\n(ชื่อ/ที่อยู่ที่แสดงอยู่ยังใช้พิมพ์ใบนี้ได้ตามปกติ แต่จะไม่ถูกจำไว้ใช้ครั้งถัดไป)")) return;
    presets.splice(idx, 1);
    state.a4.presetId = "";
    if (state.settings.senderPresetId === id) state.settings.senderPresetId = "";
    saveSettings();
    refreshPresetUI();
    toast("ลบผู้ฝากส่งประจำ “" + target.name + "” แล้ว", "success");
  }

  function handlePresetAction(el) {
    var act = el.getAttribute("data-preset-action");
    if (act === "save") saveA4Preset();
    else if (act === "delete") deleteA4Preset();
  }

  /* ---------------------------------------------------------------------- *
   * หน้าใบฝากรวม (doc dialog) — ตัวอย่าง + ตัวเลือกหัวกระดาษ + พิมพ์
   * ---------------------------------------------------------------------- */
  function docSideHtml(a4) {
    return '<div class="psec">' +
        '<h3 class="psec-title">หัวกระดาษ (ผู้ฝากส่ง) <span class="psec-step">A4 · ป.48</span></h3>' +
        '<p class="psec-desc">เลือก preset ผู้ฝากส่งประจำ หรือแก้ชื่อ/ที่อยู่สำหรับใบนี้ — ตัวอย่างกระดาษด้านขวาอัปเดตทันที (วันที่ฝากส่งไม่ถูกเก็บใน preset)</p>' +
        presetBoxHtml("doc") +
        '<div class="pfield"><label for="a4SenderName">ชื่อผู้ฝากส่ง</label><input id="a4SenderName" class="input" type="text" autocomplete="off" maxlength="92" value="' + esc(a4.senderName || "") + '"></div>' +
        '<div class="pfield"><label for="a4SenderAddress">ที่อยู่ผู้ฝากส่ง</label><textarea id="a4SenderAddress" class="input" rows="3" maxlength="220" spellcheck="false">' + esc(a4.senderAddress || "") + '</textarea><span class="pfield-hint">ขึ้นบรรทัดใหม่ได้ตามต้องการ — ใช้แสดงใต้คำว่า “ที่อยู่” บนหัวกระดาษ</span></div>' +
        '<div class="pfield"><label for="a4DocDate">วันที่ฝากส่ง</label><input id="a4DocDate" class="input" type="text" autocomplete="off" maxlength="40" value="' + esc(a4.docDate || "") + '"></div>' +
      "</div>" +
      '<div class="psec">' +
        '<h3 class="psec-title">แสดงบนเอกสาร</h3>' +
        '<div class="ptoggle-list">' +
          a4ToggleHtml("docShowBrand", a4.showBrand, "แบรนด์ไปรษณีย์ไทย", "คำว่า ไปรษณีย์ไทย · THAILAND POST มุมซ้ายบน") +
          a4ToggleHtml("docShowFormNo", a4.showFormNo, "เลขแบบฟอร์ม ป.48", "ป้าย ป.48 มุมขวาบน และข้อความอ้างอิงท้ายเอกสาร") +
          a4ToggleHtml("docShowOfficer", a4.showOfficer, "ลายเซ็นพนักงานรับฝาก", "เส้นลงชื่อ + ชื่อร้านด้านล่าง (มุมซ้ายล่าง)") +
          a4ToggleHtml("docShowStamp", a4.showStamp, "ตราประจำวัน", "วงตราประจำวัน (มุมขวาล่าง)") +
        "</div>" +
        '<p class="pfield-hint">ปิดเพื่อพิมพ์โดยไม่แสดงส่วนนั้น — ระบบจำค่าไว้ให้</p>' +
      "</div>" +
      '<div class="psec">' +
        '<h3 class="psec-title">สรุปในเอกสาร</h3>' +
        '<ul class="doc-sum-list">' +
          '<li><span>จำนวนรายการ</span><strong id="docSideCount">—</strong></li>' +
          '<li><span>น้ำหนักรวม</span><strong id="docSideWeight">—</strong></li>' +
          '<li><span>จำนวนหน้า</span><strong id="docSidePages">—</strong></li>' +
          '<li class="is-total"><span>ค่าบริการรวม</span><strong id="docSideTotal">—</strong></li>' +
        "</ul>" +
        '<p class="pfield-hint">เอกสารแสดงครบทุกรายการ (ไม่ยุบเป็นช่วง) — หน้าถัดไปใช้หัวแบบย่อเพื่อประหยัดกระดาษ</p>' +
      "</div>";
  }

  function renderDocDialogShell() {
    var a4 = state.a4;
    docDialog.innerHTML =
      '<div class="bulk-doc-shell">' +
        '<header class="bulk-doc-head">' +
          '<div class="bulk-doc-head-left">' +
            '<button type="button" class="btn btn-ghost bulk-doc-back" data-doc-action="close" title="กลับไปแก้รายการในตาราง (Esc)">' + icon("i-arrow-left") + "<span>กลับไปแก้รายการ</span></button>" +
            '<span class="bulk-doc-mark" aria-hidden="true">' + icon("i-table") + "</span>" +
            '<div class="bulk-doc-title-wrap"><h1 id="bulkDocTitle" class="bulk-doc-title">ใบฝากรวม <small>พิมพ์ A4 · ป.48</small></h1><p id="docStatusText" class="bulk-doc-sub"></p></div>' +
          "</div>" +
          '<div class="bulk-doc-head-actions">' +
            '<button type="button" class="btn btn-ghost" data-doc-action="new" title="ล้างรายการในตารางแล้วเริ่มใบฝากรวมใหม่">' + icon("i-run") + "<span>เริ่มรายการใหม่</span></button>" +
            '<button type="button" class="btn btn-primary btn-lg bulk-doc-print" data-doc-action="print" autofocus title="พิมพ์ใบฝากรวม — กระดาษ A4 (Ctrl+P)">' + icon("i-printer") + "<span>พิมพ์ใบฝากรวม (A4)</span></button>" +
          "</div>" +
        "</header>" +
        '<div class="bulk-doc-body">' +
          '<aside class="receipt-a4-side bulk-doc-side" aria-label="ตัวเลือกใบฝากรวม">' + docSideHtml(a4) + "</aside>" +
          '<section class="bulk-doc-preview" aria-label="ตัวอย่างใบฝากรวม">' +
            '<div class="receipt-pane-head"><span>ตัวอย่างใบฝากรวม · กระดาษ A4</span><span class="receipt-pane-chip" id="docA4Chip">' + (a4.showFormNo !== false ? "ป.48" : "A4") + "</span></div>" +
            '<div class="receipt-a4-stage" id="docA4Stage"><div class="a4-pages" id="docA4Pages"></div></div>' +
          "</section>" +
        "</div>" +
      "</div>";
    refreshDocPages();
  }

  function refreshDocPages() {
    if (docPreviewTimer) { clearTimeout(docPreviewTimer); docPreviewTimer = 0; }
    if (!state.doc || !docDialog.open) return;
    var doc = state.doc;
    var a4 = state.a4;
    var pages = Core.a4PaginateRows(doc.rows, receiptA4PaginationOpts(a4));
    var host = byId("docA4Pages");
    if (host) host.innerHTML = pages.map(function (page) { return receiptA4PageHtml(doc, a4, page, doc.totals, doc.labels, doc.arCount); }).join("");
    setText("docSideCount", doc.totals.count.toLocaleString("en-US") + " รายการ");
    setText("docSideWeight", gramNumberText(doc.totals.weightGrams) + " กรัม");
    setText("docSidePages", pages.length.toLocaleString("en-US") + " หน้า");
    setText("docSideTotal", baht(doc.totals.totalSatang));
    var chip = byId("docA4Chip");
    if (chip) chip.textContent = a4.showFormNo !== false ? "ป.48" : "A4";
    var status = byId("docStatusText");
    if (status) {
      status.textContent = doc.totals.count.toLocaleString("en-US") + " รายการ · " + pages.length.toLocaleString("en-US") + " หน้า · " +
        (a4.showFormNo !== false ? "แบบฟอร์ม ป.48" : "กระดาษ A4") + " · " + baht(doc.totals.totalSatang) + " · พร้อมพิมพ์";
    }
  }

  function scheduleDocPreview() {
    if (docPreviewTimer) clearTimeout(docPreviewTimer);
    docPreviewTimer = setTimeout(function () {
      docPreviewTimer = 0;
      if (docDialog.open) refreshDocPages();
    }, 140);
  }

  function makeDocModel(confirm) {
    var items = Array.isArray(confirm.items) ? confirm.items : [];
    var rows = Core.a4RowsFromItems(items);
    var totals = Core.a4Totals(items);
    if (Number.isFinite(Number(confirm.total))) totals.totalSatang = Number(confirm.total);
    var arCount = rows.filter(function (r) { return !!r.arTracking; }).length;
    var labels = Core.uniqueServiceIds(items).map(function (id) {
      if (A4_SERVICE_SHORT[id]) return A4_SERVICE_SHORT[id];
      var svc = window.CA_DATA && window.CA_DATA.services && window.CA_DATA.services[id];
      return (svc && (svc.title || svc.name)) || id;
    });
    return {
      items: items, rows: rows, totals: totals, arCount: arCount, labels: labels,
      createdAt: new Date().toISOString()
    };
  }

  function openBulkDoc(confirm) {
    if (!confirm || !Array.isArray(confirm.items) || !confirm.items.length) {
      toast("ไม่มีรายการสำหรับสร้างใบฝากรวม", "error");
      return;
    }
    state.doc = makeDocModel(confirm);
    // วันที่ฝากส่งเริ่มเป็นวันนี้ทุกครั้งที่สร้างใบใหม่ — แก้ไขได้ในหน้าใบฝากรวม
    state.a4.docDate = formatThaiDate(new Date());
    renderDocDialogShell();
    docDialog.returnValue = "";
    try { docDialog.showModal(); } catch (err) { toast("เปิดหน้าใบฝากรวมไม่สำเร็จ", "error"); return; }
    refreshDocPages();
    var pbtn = docDialog.querySelector('[data-doc-action="print"]');
    if (pbtn) { try { pbtn.focus({ preventScroll: true }); } catch (err2) { /* noop */ } }
  }

  function clearPrintArea() {
    printArea.innerHTML = "";
    printArea.classList.remove("print-a4");
  }

  function syncPrintArea() {
    if (!state.doc) return false;
    var pages = docDialog.querySelectorAll("#docA4Pages .a4-paper");
    if (!pages.length) return false;
    clearPrintArea();
    printArea.classList.add("print-a4");
    for (var i = 0; i < pages.length; i++) printArea.appendChild(pages[i].cloneNode(true));
    return true;
  }

  function printDoc() {
    if (!syncPrintArea()) {
      toast("ไม่พบตัวอย่างใบฝากรวม — ลองเปิดใบฝากรวมอีกครั้งแล้วพิมพ์", "error");
      return;
    }
    try {
      window.print();
    } catch (err) {
      toast("ไม่สามารถเปิดหน้าต่างพิมพ์ได้ — กดพิมพ์ใบฝากรวมอีกครั้งได้", "error");
    }
  }

  function startNewFromDoc() {
    var ok = window.CABulkPage && typeof window.CABulkPage.resetTable === "function" ? window.CABulkPage.resetTable(true) : false;
    if (ok) toast("เริ่มรายการใหม่แล้ว — ตารางว่างพร้อมกรอกรายการถัดไป", "success");
    else toast("ล้างตารางไม่สำเร็จ — ลองกด “ล้างทั้งหมด” ในหน้าตาราง", "error");
  }

  /* ---------------------------------------------------------------------- *
   * หน้าต่างเลือก/บันทึก preset ผู้ฝากส่ง (เปิดจากหัวหน้าหลัก)
   * ---------------------------------------------------------------------- */
  function senderDialogHtml() {
    var a4 = state.a4;
    return '<div class="modal-head"><h2 id="senderDialogTitle" class="modal-title">ผู้ฝากส่งประจำ (Preset)</h2>' +
        '<button type="button" class="icon-btn" data-sender-action="close" aria-label="ปิด" title="ปิด (Esc)">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body">' +
        '<p class="modal-lead">เลือกผู้ฝากส่งที่จะแสดงบนหัวกระดาษใบฝากรวม หรือบันทึกชื่อ/ที่อยู่ใหม่ไว้ใช้ซ้ำ — วันที่ฝากส่งกำหนดแยกในหน้าใบฝากรวม</p>' +
        presetBoxHtml("sd") +
        '<div class="pfield"><label for="sdSenderName">ชื่อผู้ฝากส่ง</label><input id="sdSenderName" class="input" type="text" autocomplete="off" maxlength="92" value="' + esc(a4.senderName || "") + '"></div>' +
        '<div class="pfield"><label for="sdSenderAddress">ที่อยู่ผู้ฝากส่ง</label><textarea id="sdSenderAddress" class="input" rows="3" maxlength="220" spellcheck="false">' + esc(a4.senderAddress || "") + '</textarea><span class="pfield-hint">ขึ้นบรรทัดใหม่ได้ตามต้องการ · ใช้เป็นหัวกระดาษของใบฝากรวม</span></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-sender-action="close"><span>ปิด</span></button>' +
          '<button type="button" class="btn btn-primary" data-sender-action="apply">' + icon("i-check") + "<span>ใช้ผู้ฝากส่งนี้</span></button>" +
        "</div>" +
      "</div>";
  }

  function openSenderDialog() {
    if (senderDialog.open) return;
    senderDialog.innerHTML = senderDialogHtml();
    senderDialog.returnValue = "";
    try { senderDialog.showModal(); } catch (err) { return; }
    var focusEl = a4Presets().length ? byId("sdPresetSelect") : byId("sdSenderName");
    if (focusEl) { try { focusEl.focus({ preventScroll: true }); } catch (err2) { /* noop */ } }
  }

  /* ---------------------------------------------------------------------- *
   * หน้าตั้งค่า (ร้าน / ต้นทาง / ค่าเชื้อเพลิง)
   * ---------------------------------------------------------------------- */
  function settingsDialogHtml() {
    var s = state.settings;
    return '<div class="modal-head"><h2 id="settingsDialogTitle" class="modal-title">ตั้งค่าข้อมูลร้านและการคิดราคา</h2>' +
        '<button type="button" class="icon-btn" data-settings-action="close" aria-label="ปิด" title="ปิด (Esc)">' + icon("i-x") + "</button></div>" +
      '<div class="modal-body">' +
        '<p class="modal-lead">ข้อมูลร้านใช้เป็นค่าเริ่มต้นของหัวกระดาษใบฝากรวม · รหัสไปรษณีย์ต้นทางและค่าเชื้อเพลิงมีผลกับการคำนวณค่าบริการในตารางทันที</p>' +
        '<div class="bulk-settings-grid">' +
          '<div class="pfield"><label for="setShopName">ชื่อร้าน</label><input id="setShopName" class="input" type="text" autocomplete="off" maxlength="120" value="' + esc(s.shop.name || "") + '"></div>' +
          '<div class="pfield"><label for="setShopPhone">เบอร์โทร</label><input id="setShopPhone" class="input" type="text" autocomplete="off" maxlength="60" value="' + esc(s.shop.phone || "") + '"></div>' +
          '<div class="pfield bulk-settings-span"><label for="setShopAddress">ที่อยู่ร้าน (ใช้เป็นที่อยู่ผู้ฝากส่งเริ่มต้น)</label><textarea id="setShopAddress" class="input" rows="3" maxlength="500" spellcheck="false">' + esc(s.shop.address || "") + '</textarea></div>' +
          '<div class="pfield"><label for="setOrigin">รหัสไปรษณีย์ต้นทาง (5 หลัก)</label><input id="setOrigin" class="input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" value="' + esc(s.origin.postcode || "") + '"></div>' +
          '<div class="bulk-settings-origin-note">' + icon("i-pin") + "<span>ใช้ตรวจพื้นที่พิเศษ/ข้อยกเว้นกลุ่มเดียวกันกับปลายทาง — เปลี่ยนแล้วยอดค่าบริการในตารางจะคิดใหม่ทันที</span></div>" +
        "</div>" +
        '<div class="psec bulk-settings-fuel">' +
          '<h3 class="psec-title">ค่าเชื้อเพลิง</h3>' +
          '<div class="bulk-settings-fuel-row">' +
            '<label class="ptoggle"><input type="checkbox" id="setFuelEnabled"' + (s.fuel.enabled !== false ? " checked" : "") + '><span class="ptoggle-track" aria-hidden="true"></span><span class="ptoggle-body"><strong>คิดค่าเชื้อเพลิง</strong><small>เฉพาะ EMS / eCo-Post ตามเงื่อนไขใน data.js</small></span></label>' +
            '<label class="ptoggle"><input type="checkbox" id="setFuelMerge"' + (s.fuel.mergeIntoPostage === true ? " checked" : "") + '><span class="ptoggle-track" aria-hidden="true"></span><span class="ptoggle-body"><strong>รวมในค่าบริการไปรษณีย์</strong><small>ปิด = แสดงเป็นค่าบริการแยก (สวิตช์ในตารางยังสลับได้)</small></span></label>' +
          "</div>" +
          '<div class="pfield bulk-settings-amount"><label for="setFuelAmount">จำนวนเงิน (บาท ต่อชิ้น)</label><input id="setFuelAmount" class="input" type="text" inputmode="decimal" autocomplete="off" maxlength="10" value="' + esc(String(Number(s.fuel.amountBaht) || 0)) + '"></div>' +
        "</div>" +
        '<p class="pfield-hint">อัตราค่าบริการไปรษณีย์และค่าบริการร้านตามขั้นน้ำหนักใช้ตารางกลางใน <code>assets/js/data.js</code> (prototype นี้ยังไม่มีหน้าตารางราคา)</p>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-settings-action="close"><span>ยกเลิก</span><span class="btn-key">Esc</span></button>' +
          '<button type="button" class="btn btn-primary" data-settings-action="save">' + icon("i-check") + "<span>บันทึกการตั้งค่า</span></button>" +
        "</div>" +
      "</div>";
  }

  function openSettingsDialog() {
    if (settingsDialog.open) return;
    settingsDialog.innerHTML = settingsDialogHtml();
    settingsDialog.returnValue = "";
    try { settingsDialog.showModal(); } catch (err) { return; }
    var el = byId("setShopName");
    if (el) { try { el.focus({ preventScroll: true }); } catch (err2) { /* noop */ } }
  }

  function applySettingsFromDialog() {
    var nameEl = byId("setShopName"), addrEl = byId("setShopAddress"), phoneEl = byId("setShopPhone");
    var originEl = byId("setOrigin"), fuelEnabledEl = byId("setFuelEnabled"), fuelMergeEl = byId("setFuelMerge"), fuelAmtEl = byId("setFuelAmount");
    if (!nameEl || !addrEl || !phoneEl || !originEl || !fuelEnabledEl || !fuelMergeEl || !fuelAmtEl) return;
    var shopName = trimLine(nameEl.value, 120);
    var shopAddress = trimMulti(addrEl.value, 500);
    var shopPhone = trimLine(phoneEl.value, 60);
    var originPc = String(originEl.value || "").replace(/\D/g, "").slice(0, 5);
    var amountRaw = String(fuelAmtEl.value || "").replace(/,/g, "").trim();
    if (!shopName) { toast("กรุณากรอกชื่อร้าน", "error"); try { nameEl.focus(); nameEl.select(); } catch (e1) { /* noop */ } return; }
    if (!/^\d{5}$/.test(originPc)) { toast("รหัสไปรษณีย์ต้นทางต้องเป็นเลข 5 หลัก", "error"); try { originEl.focus(); originEl.select(); } catch (e2) { /* noop */ } return; }
    if (amountRaw === "" || !/^\d+(\.\d{1,2})?$/.test(amountRaw)) {
      toast("จำนวนเงินค่าเชื้อเพลิงต้องเป็นตัวเลข 0 ขึ้นไป (ทศนิยมไม่เกิน 2 ตำแหน่ง)", "error");
      try { fuelAmtEl.focus(); fuelAmtEl.select(); } catch (e3) { /* noop */ }
      return;
    }
    var amount = Math.round(Number(amountRaw) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 0 || amount > 99999) { toast("จำนวนเงินค่าเชื้อเพลิงไม่ถูกต้อง", "error"); return; }

    var oldShop = state.settings.shop;
    var usingShopDefault = !state.a4.presetId && state.a4.senderName === oldShop.name && state.a4.senderAddress === oldShop.address;
    state.settings.shop = { name: shopName, address: shopAddress, phone: shopPhone };
    state.settings.origin = { postcode: originPc, areaGroupId: null };
    state.settings.fuel = { enabled: true === fuelEnabledEl.checked, amountBaht: amount, mergeIntoPostage: fuelMergeEl.checked === true };
    if (usingShopDefault) {
      state.a4.senderName = shopName;
      state.a4.senderAddress = shopAddress;
    }
    applyRuntimeSettings();
    saveSettings();
    if (window.CABulkPage && typeof window.CABulkPage.refreshSettings === "function") window.CABulkPage.refreshSettings();
    paintTopSender();
    settingsDialog.close("save");
    toast("บันทึกการตั้งค่าและคำนวณค่าบริการใหม่แล้ว", "success");
  }

  /* ---------------------------------------------------------------------- *
   * Bulk page context + boot
   * ---------------------------------------------------------------------- */
  function topActionsHtml() {
    return '<button type="button" class="bulk-top-btn bulk-sender-btn" id="topSenderBtn" data-app-action="open-sender" title="เลือก/บันทึกผู้ฝากส่งประจำ (Preset)">' +
        icon("i-id-card") + '<span class="bulk-top-btn-label">ผู้ฝากส่ง</span>' +
        '<strong id="topSenderName">' + esc(state.a4.senderName || "ยังไม่ได้ตั้งค่า") + "</strong>" +
        '<span class="bulk-top-preset-dot" id="topSenderPresetDot"' + (state.a4.presetId ? "" : " hidden") + ' aria-hidden="true"></span>' +
        icon("i-chevron-right", "bulk-top-chev") +
      "</button>" +
      '<button type="button" class="bulk-top-btn" id="topSettingsBtn" data-app-action="open-settings" title="ตั้งค่าข้อมูลร้าน ต้นทาง และค่าเชื้อเพลิง">' +
        icon("i-settings") + '<span class="bulk-top-btn-label">ตั้งค่า</span>' +
      "</button>";
  }

  function makeBulkCtx() {
    return {
      getSettings: function () { return state.settings; },
      getGeminiKey: function () { return ""; },
      topActionsHtml: topActionsHtml(),
      toast: function (message, tone) { toast(message, tone || "success"); },
      getBulkDraft: function () { return state.bulkDraft; },
      saveBulkDraft: function (draft, keepalive) {
        state.bulkDraft = draft && Array.isArray(draft.rows) ? { version: 1, rows: draft.rows } : null;
        saveDraft(state.bulkDraft, keepalive === true);
      },
      isActive: function () { return !(docDialog && docDialog.open); },
      handleEscape: function () { /* ไม่มีหน้าอื่นให้ออก — ปล่อยให้ Esc ปิด dialog ที่เปิดอยู่ตามปกติ */ },
      confirmBulk: function (confirm) { openBulkDoc(confirm); return true; },
      leaveApproved: function () {}
    };
  }

  function initA4FromSettings() {
    var s = state.settings;
    state.a4 = {
      presetId: "", senderName: s.shop.name, senderAddress: s.shop.address,
      docDate: formatThaiDate(new Date()),
      showBrand: s.receiptA4.showBrand !== false,
      showFormNo: s.receiptA4.showFormNo !== false,
      showOfficer: s.receiptA4.showOfficer !== false,
      showStamp: s.receiptA4.showStamp !== false
    };
    var active = s.receiptA4Presets.find(function (p) { return p.id === s.senderPresetId; });
    if (active) {
      state.a4.presetId = active.id;
      state.a4.senderName = active.name;
      state.a4.senderAddress = active.address;
    }
  }

  function mountBulkPage() {
    var ctx = makeBulkCtx();
    app.innerHTML = window.CABulkPage.renderHtml(ctx);
    window.CABulkPage.mount(app, ctx);
    paintTopSender();
  }

  async function boot() {
    var data = null;
    try {
      var res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      data = await res.json();
      if (!data || data.ok === false) throw new Error((data && data.error) || "โหลดข้อมูลไม่สำเร็จ");
      state.serverMode = true;
    } catch (err) {
      state.serverMode = false;
      data = null;
      setTimeout(function () { toast("ไม่พบเซิร์ฟเวอร์ข้อมูลในเครื่อง — ใช้งานได้ชั่วคราวแต่จะไม่บันทึกค่าที่ตั้งไว้", "warn"); }, 400);
    }
    state.settings = normalizeSettings(data ? data.settings : null);
    state.bulkDraft = data && data.bulkDraft && Array.isArray(data.bulkDraft.rows) ? data.bulkDraft : null;
    applyRuntimeSettings();
    initA4FromSettings();
    mountBulkPage();
    if (data && Array.isArray(data.readErrors) && data.readErrors.length) {
      setTimeout(function () {
        toast("ไฟล์ข้อมูลบางไฟล์เสียหาย — ระบบใช้ค่าเริ่มต้นและจะไม่เขียนทับไฟล์เดิม: " + data.readErrors.map(function (e) { return e.file; }).join(", "), "warn");
      }, 700);
    }
  }

  /* ---------------------------------------------------------------------- *
   * Events — top actions / sender dialog / doc dialog / settings dialog
   * ---------------------------------------------------------------------- */
  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest ? e.target.closest("[data-app-action]") : null;
    if (!el) return;
    var act = el.getAttribute("data-app-action");
    if (act === "open-sender") { openSenderDialog(); return; }
    if (act === "open-settings") { openSettingsDialog(); return; }
  });

  senderDialog.addEventListener("click", function (e) {
    if (e.target === senderDialog) { senderDialog.close("cancel"); return; }
    var actEl = e.target.closest ? e.target.closest("[data-sender-action]") : null;
    if (actEl) {
      var act = actEl.getAttribute("data-sender-action");
      if (act === "close") { senderDialog.close("cancel"); return; }
      if (act === "apply") { senderDialog.close("apply"); toast("ใช้ผู้ฝากส่งนี้กับหัวกระดาษใบฝากรวมแล้ว", "success"); return; }
    }
    var presetEl = e.target.closest ? e.target.closest("[data-preset-action]") : null;
    if (presetEl) handlePresetAction(presetEl);
  });
  senderDialog.addEventListener("change", function (e) {
    if (e.target && e.target.id === "sdPresetSelect") selectPreset(e.target.value);
  });
  senderDialog.addEventListener("input", function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === "sdSenderName") {
      state.a4.senderName = t.value;
      paintPresetControls(senderDialog, "sd");
      paintTopSender();
    } else if (t.id === "sdSenderAddress") {
      state.a4.senderAddress = t.value;
      paintPresetControls(senderDialog, "sd");
      paintTopSender();
    }
  });
  senderDialog.addEventListener("close", function () { senderDialog.innerHTML = ""; });

  docDialog.addEventListener("click", function (e) {
    if (e.target === docDialog) { docDialog.close("cancel"); return; }
    var actEl = e.target.closest ? e.target.closest("[data-doc-action]") : null;
    if (actEl) {
      var act = actEl.getAttribute("data-doc-action");
      if (act === "close") { docDialog.close("close"); return; }
      if (act === "print") { printDoc(); return; }
      if (act === "new") {
        if (window.confirm("เริ่มรายการใหม่?\nรายการทั้งหมดในตารางจะถูกล้างและเริ่มใบฝากรวมใหม่ (preset ผู้ฝากส่งและการตั้งค่าจะยังอยู่)")) {
          docDialog.close("new");
        }
        return;
      }
    }
    var presetEl = e.target.closest ? e.target.closest("[data-preset-action]") : null;
    if (presetEl) handlePresetAction(presetEl);
  });
  docDialog.addEventListener("change", function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === "docPresetSelect") { selectPreset(t.value); return; }
    var flagMap = { docShowBrand: "showBrand", docShowFormNo: "showFormNo", docShowOfficer: "showOfficer", docShowStamp: "showStamp" };
    if (flagMap[t.id]) {
      var key = flagMap[t.id];
      state.a4[key] = !!t.checked;
      state.settings.receiptA4[key] = !!t.checked;
      saveSettings();
      refreshDocPages();
    }
  });
  docDialog.addEventListener("input", function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === "a4SenderName") {
      state.a4.senderName = t.value;
      paintPresetControls(docDialog, "doc");
      scheduleDocPreview();
    } else if (t.id === "a4SenderAddress") {
      state.a4.senderAddress = t.value;
      paintPresetControls(docDialog, "doc");
      scheduleDocPreview();
    } else if (t.id === "a4DocDate") {
      state.a4.docDate = t.value;
      scheduleDocPreview();
    }
  });
  docDialog.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "p" || e.key === "P")) {
      e.preventDefault();
      printDoc();
    }
  });
  docDialog.addEventListener("close", function () {
    var rv = docDialog.returnValue || "";
    docDialog.returnValue = "";
    docDialog.innerHTML = "";
    state.doc = null;
    clearPrintArea();
    if (rv === "new") startNewFromDoc();
  });

  settingsDialog.addEventListener("click", function (e) {
    if (e.target === settingsDialog) { settingsDialog.close("cancel"); return; }
    var actEl = e.target.closest ? e.target.closest("[data-settings-action]") : null;
    if (!actEl) return;
    var act = actEl.getAttribute("data-settings-action");
    if (act === "close") { settingsDialog.close("cancel"); return; }
    if (act === "save") applySettingsFromDialog();
  });
  settingsDialog.addEventListener("close", function () { settingsDialog.innerHTML = ""; });

  // Ctrl+P นอกหน้าใบฝากรวม: ไม่ให้พิมพ์หน้าที่ไม่มีข้อมูล — บอกให้เปิดใบฝากรวมก่อน
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "p" || e.key === "P")) {
      if (!docDialog.open) {
        e.preventDefault();
        toast("กด “ยืนยัน · ใบฝากรวม” เพื่อเปิดหน้าใบฝากรวมก่อน แล้วจึงพิมพ์ (Ctrl+P)", "info");
      }
    }
  });
  window.addEventListener("beforeprint", function () {
    if (docDialog.open && state.doc) syncPrintArea();
  });
  window.addEventListener("afterprint", function () {
    if (!docDialog.open) clearPrintArea();
  });
  window.addEventListener("pagehide", function () {
    try { if (window.CABulkPage && typeof window.CABulkPage.flushDraft === "function") window.CABulkPage.flushDraft(true); } catch (err) { /* noop */ }
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      try { if (window.CABulkPage && typeof window.CABulkPage.flushDraft === "function") window.CABulkPage.flushDraft(true); } catch (err) { /* noop */ }
    }
  });

  /* ---------------------------------------------------------------------- *
   * Start
   * ---------------------------------------------------------------------- */
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  // เผยฟังก์ชันบางส่วนไว้ให้เทสต์/ดีบัก (ไม่ผูกกับโปรแกรมหลัก)
  window.CABulkPost = {
    openBulkDoc: openBulkDoc,
    printDoc: printDoc,
    state: state
  };
})();
