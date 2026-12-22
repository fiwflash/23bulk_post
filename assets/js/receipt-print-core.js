/* ============================================================================
 * CA POST — ตรรกะการพิมพ์ใบเสร็จแบบย่อ/เต็ม + ใบรับฝากรวม A4 (pure functions)
 * ----------------------------------------------------------------------------
 * ใช้ได้ทั้ง browser (window.CAReceiptPrintCore) และ Node (module.exports)
 *   - normalizeReceiptMode(mode) → "summary" | "full"
 *   - hasBulkItems(items) / defaultReceiptMode(items)
 *   - compactCode(raw) / parseBarcodeOrder(compact) / isNextBarcode(prev, next)
 *   - groupBulkItems(items) → segments (แบบย่อ: รวมช่วงบาร์โค้ด prefix เดียวกันเป็นช่วงเดียว เลขแรก–ท้าย)
 *       segment = { kind:"bulk", serviceId, serviceLabel, totalSatang,
 *                   firstBarcode, lastBarcode, qty, items[] }
 *               | { kind:"single", item, qty:1, totalSatang }
 *   - formatFeeLabel(label, { hideTierRange, renameToFee }) → ข้อความบรรทัดค่าบริการบนใบเสร็จ
 *   - a4RowsFromItems(items) → แถวตารางใบรับฝากรวม (ทุกชิ้น ไม่ยุบช่วง)
 *   - a4PaginateRows(rows, opts) → แบ่งหน้ากระดาษ A4 (คิดแถวที่มี AR เป็น 1.5 หน่วย)
 *   - a4Totals(items) → { count, weightGrams, totalSatang }
 *   - uniqueServiceIds(items)
 *
 * หมายเหตุ: ไฟล์นี้ไม่แตะ DOM — การสร้าง HTML อยู่ใน app.js
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CAReceiptPrintCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MODE_SUMMARY = "summary";
  const MODE_FULL = "full";
  // งบความสูงเนื้อตารางต่อหน้า (หน่วย: แถวปกติ = 1 หน่วย ≈ 23.2px) — คิดจากความสูงจริงใน CSS:
  //   หน้าแรกมีหัวเต็ม (แบรนด์+ชื่อเรื่อง+ชิปบริการ+กล่องผู้ฝากส่ง) · หน้าต่อไป (2+) ใช้หัวแบบย่อ (แถวเดียว)
  //   หน้าสุดท้ายมีสรุปยอด+ลายเซ็น+ตราประจำวัน (มากกว่าหน้าปกติ ~96px)
  const DEFAULT_A4_ROW_BUDGETS = {
    first: 31,      // หน้าแรก (หัวเต็ม) และยังไม่ใช่หน้าสุดท้าย
    firstLast: 26,  // หน้าแรกที่เป็นหน้าสุดท้ายด้วย (หน้าเดียวจบ)
    next: 38,       // หน้าต่อ (หัวย่อ) และยังไม่ใช่หน้าสุดท้าย
    nextLast: 33    // หน้าต่อ (หัวย่อ) ที่เป็นหน้าสุดท้าย
  };
  // น้ำหนักความสูงต่อแถว (เทียบกับแถวปกติ = 1): แถวมีเลข AR สูงกว่า (มีบรรทัด * เพิ่ม ~16.7px → ~40px vs ~23.2px)
  const A4_AR_ROW_UNITS = 1.72;
  // ไม่เติมแถวว่างในหน้าสุดท้าย (ผู้ใช้ต้องการเฉพาะแถวที่มีรายการจริง)
  const DEFAULT_A4_MIN_ROWS_LAST_PAGE = 0;

  function normalizeReceiptMode(mode) {
    return mode === MODE_SUMMARY ? MODE_SUMMARY : MODE_FULL;
  }

  function hasBulkItems(items) {
    if (!Array.isArray(items)) return false;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it && it.bulk && typeof it.bulk === "object") return true;
    }
    return false;
  }

  function defaultReceiptMode(items) {
    return hasBulkItems(items) ? MODE_SUMMARY : MODE_FULL;
  }

  function compactCode(raw) {
    return String(raw == null ? "" : raw).toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  // "PE520003035TH" → { prefix:"PE", serial:52000303 } · รูปแบบอื่น → null
  function parseBarcodeOrder(compact) {
    const c = String(compact == null ? "" : compact);
    if (!/^[A-Z]{2}\d{9}TH$/.test(c)) return null;
    return { prefix: c.slice(0, 2), serial: Number(c.slice(2, 10)) };
  }

  function isNextBarcode(prevCompact, nextCompact) {
    const a = parseBarcodeOrder(prevCompact);
    const b = parseBarcodeOrder(nextCompact);
    return !!(a && b && a.prefix === b.prefix && b.serial === a.serial + 1);
  }

  function itemBarcodeCompact(it) {
    if (it && it.bulk && it.bulk.barcode) return compactCode(it.bulk.barcode);
    const tracking = it && it.info && it.info.tracking;
    return tracking ? compactCode(tracking) : "";
  }

  function itemWeightKey(it) {
    const b = it && it.bulk && typeof it.bulk === "object" ? it.bulk : null;
    if (b && b.weightG !== null && b.weightG !== undefined && b.weightG !== "" && Number.isFinite(Number(b.weightG))) {
      return "g:" + Number(b.weightG);
    }
    const txt = String((it && it.info && it.info.weightText) || "").trim();
    return txt ? "t:" + txt : "";
  }

  function itemWeightGrams(it) {
    const b = it && it.bulk && typeof it.bulk === "object" ? it.bulk : null;
    if (b && b.weightG !== null && b.weightG !== undefined && b.weightG !== "" && Number.isFinite(Number(b.weightG))) {
      return Number(b.weightG);
    }
    return weightGramsFromText(it && it.info && it.info.weightText);
  }

  // "500 กรัม" → 500 · "1.25 กก." → 1250 · "2 กก." → 2000 · อ่านไม่ได้ → 0
  function weightGramsFromText(text) {
    const s = String(text == null ? "" : text).replace(/,/g, "");
    const m = /(\d+(?:\.\d+)?)\s*(กก\.|กิโลกรัม|kg|กรัม|g\b)/i.exec(s);
    if (!m) {
      const only = /(\d+(?:\.\d+)?)/.exec(s);
      return only ? Number(only[1]) || 0 : 0;
    }
    const v = Number(m[1]) || 0;
    if (/กก|kg|กิโล/i.test(m[2])) return Math.round(v * 1000);
    return v;
  }

  function itemArKey(it) {
    const b = it && it.bulk && typeof it.bulk === "object" ? it.bulk : null;
    if (b && b.ar && b.ar !== "NONE") return "ar:Y";
    return it && it.info && it.info.arTracking ? "ar:Y" : "ar:N";
  }

  function itemMoney(it) {
    const n = Number(it && it.priceSatang);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  }

  // ปรับข้อความบรรทัดค่าบริการบนใบเสร็จตาม Setting:
  //   hideTierRange = true → ซ่อนช่วงน้ำหนัก/กก. และช่วงเรทราคาต่อท้ายชื่อค่าบริการ
  //   renameToFee   = true → เปลี่ยนคำเรียกค่าบริการไปรษณีย์ (อัตรา EMS / อัตรา eCo-Post / ค่าพัสดุไปรษณีย์ / ค่าจดหมายแบบซอง ฯลฯ) เป็น "ค่าธรรมเนียม"
  function formatFeeLabel(label, opts) {
    let s = String(label == null ? "" : label).trim();
    if (!s) return s;
    const o = opts || {};
    if (o.hideTierRange === true) {
      s = s.replace(/^(อัตรา EMS|อัตรา eCo-Post|ค่าพัสดุไปรษณีย์|ค่าจดหมายแบบซอง|ค่าจดหมายแบบหีบห่อ|ค่าของตีพิมพ์|ค่าส่งซอง EMS|ค่าจดหมาย|ค่าธรรมเนียมธนาณัติ)(?=\s*\()[\s\S]*$/, "$1");
    }
    if (o.renameToFee === true) {
      s = s.replace(/^(อัตรา EMS|อัตรา eCo-Post|ค่าพัสดุไปรษณีย์|ค่าจดหมายแบบซอง|ค่าจดหมายแบบหีบห่อ|ค่าของตีพิมพ์|ค่าส่งซอง EMS|ค่าจดหมาย)(?=\s|\(|$)/, "ค่าธรรมเนียม");
    }
    return s;
  }

  // รวม "ช่วงเลขที่" ของรายการที่มีบาร์โค้ด S10 ต่อเนื่องกันในลิสต์ (prefix เดียวกัน เช่น EX… ทั้งหมดเป็นช่วงเดียว
  // ตั้งแต่เลขน้อยสุด–มากสุด โดยไม่สนใจช่องว่างเลขที่คั่นกลาง) — นับจำนวนฉบับจริง + ยอดเงินรวมต่อช่วง
  // แบบย่อของใบเสร็จรับฝากจำนวนมากแสดงแค่ ช่วงเลขที่ + จำนวนฉบับ + ยอดเงินรวม (รายละเอียดทุกชิ้นอยู่ในใบรับฝากรวม A4)
  function groupBulkItems(items) {
    const list = Array.isArray(items) ? items : [];
    const segments = [];
    let cur = null;
    list.forEach(function (it) {
      const compact = itemBarcodeCompact(it);
      const order = parseBarcodeOrder(compact);
      if (!it || !order) {
        segments.push({ kind: "single", item: it, qty: 1, totalSatang: itemMoney(it) });
        cur = null;
        return;
      }
      const canJoin = cur && cur.kind === "bulk" && cur.prefix === order.prefix;
      if (canJoin) {
        cur.qty += 1;
        cur.totalSatang += itemMoney(it);
        cur.items.push(it);
        if (order.serial < cur.firstSerial) { cur.firstSerial = order.serial; cur.firstBarcode = compact; }
        if (order.serial > cur.lastSerial) { cur.lastSerial = order.serial; cur.lastBarcode = compact; }
        return;
      }
      cur = {
        kind: "bulk",
        serviceId: String(it.serviceId == null ? "" : it.serviceId),
        serviceLabel: String(it.title == null ? "" : it.title),
        prefix: order.prefix,
        firstSerial: order.serial,
        lastSerial: order.serial,
        firstBarcode: compact,
        lastBarcode: compact,
        qty: 1,
        totalSatang: itemMoney(it),
        items: [it]
      };
      segments.push(cur);
    });
    return segments;
  }

  /* ----------------------------- ใบรับฝากรวม A4 ----------------------------- */

  const AR_NOTE_LABELS = { EMS: "AR EMS", STANDARD: "AR ธรรมดา", TRACKING: "AR tracking" };

  function itemPostcode(it) {
    const b = it && it.bulk && typeof it.bulk === "object" ? it.bulk : null;
    if (b && b.postcode) return String(b.postcode);
    const dest = it && it.info && it.info.destinationText ? String(it.info.destinationText).trim() : "";
    const m = /(?:^|\D)(\d{5})(?:\D|$)/.exec(dest);
    return m ? m[1] : "";
  }

  // แปลงรายการในใบเสร็จ → แถวของตารางใบรับฝากรวม (ทุกชิ้น ไม่ยุบเป็นช่วง)
  function a4RowFromItem(it) {
    const b = it && it.bulk && typeof it.bulk === "object" ? it.bulk : null;
    const info = it && it.info && typeof it.info === "object" ? it.info : null;
    const name = b && b.name ? String(b.name) : (info && info.recipient ? String(info.recipient) : "");
    const arTrackingRaw = (b && b.arTracking) || (info && info.arTracking) || "";
    const weightG = itemWeightGrams(it);
    let note = "";
    if (b && b.ar && b.ar !== "NONE") note = AR_NOTE_LABELS[b.ar] || String(b.ar);
    else if (!b && arTrackingRaw) note = "AR tracking";
    return {
      name: name,
      postcode: itemPostcode(it),
      code: itemBarcodeCompact(it),
      arTracking: compactCode(arTrackingRaw),
      weightG: weightG,
      weightText: String((info && info.weightText) || "").trim(),
      feeSatang: itemMoney(it),
      note: note,
      serviceId: String((it && it.serviceId) || "")
    };
  }

  function a4RowsFromItems(items) {
    return (Array.isArray(items) ? items : []).map(a4RowFromItem);
  }

  function a4RowUnits(row, arUnits) {
    return row && row.arTracking ? arUnits : 1;
  }

  function posNumOr(v, fb) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : fb;
  }

  // แบ่งหน้ากระดาษ A4 แบบใช้พื้นที่คุ้มที่สุด: แต่ละหน้าจะบรรจุแถวได้มากที่สุดเท่าที่ไม่ล้นหน้าจริง
  //   - หน้าแรก (หัวเต็ม + ยังไม่จบ) ใช้ budget.first · หน้าแรกแบบหน้าเดียวจบ (มีสรุป/ลายเซ็น) ใช้ budget.firstLast
  //   - หน้าต่อ (หัวย่อ) ที่ยังไม่จบใช้ budget.next · หน้าสุดท้ายใช้ budget.nextLast
  //   - หน่วยต่อแถว: ปกติ 1 · มีเลข AR = arRowUnits (1.72)
  //   - opts.minRowsLastPage: ถ้ากำหนด (> 0) จะเติมแถวว่างในหน้าสุดท้ายให้ถึงจำนวนนั้นเท่าที่งบเหลือ — ค่าเริ่มต้น 0 = ไม่เติมแถวว่าง
  //   - opts.senderAddressLines: จำนวนบรรทัดที่อยู่ผู้ฝากส่ง (เกิน 2 บรรทัด ลดงบหน้าแรกบรรทัดละ 1 หน่วย)
  //   - opts.senderNameLines: จำนวนบรรทัดชื่อผู้ฝากส่ง (เกิน 1 บรรทัด ลดงบหน้าแรกบรรทัดละ 1 หน่วย)
  //   - ถ้าหน้าสุดท้ายเกินงบ (เพราะมีสรุป/ลายเซ็น) จะดันแถวท้าย ๆ ไปหน้าใหม่ให้อัตโนมัติ
  function a4PaginateRows(rows, opts) {
    opts = opts || {};
    const def = DEFAULT_A4_ROW_BUDGETS;
    const arUnits = Math.max(1, posNumOr(opts.arRowUnits, A4_AR_ROW_UNITS));
    const firstBudget = Math.max(4, posNumOr(opts.firstBudget, def.first));
    const firstLastBudget = Math.max(4, posNumOr(opts.firstLastBudget, def.firstLast));
    const nextBudget = Math.max(4, posNumOr(opts.nextBudget, def.next));
    const nextLastBudget = Math.max(4, posNumOr(opts.nextLastBudget, def.nextLast));
    const minRaw = Number(opts.minRowsLastPage);
    const minRowsLast = Number.isFinite(minRaw) && minRaw > 0 ? Math.floor(minRaw) : 0;
    const addrLinesRaw = Number(opts.senderAddressLines);
    const addrLines = Number.isFinite(addrLinesRaw) ? Math.max(1, Math.min(6, Math.round(addrLinesRaw))) : 2;
    const nameLinesRaw = Number(opts.senderNameLines);
    const nameLines = Number.isFinite(nameLinesRaw) ? Math.max(1, Math.min(3, Math.round(nameLinesRaw))) : 1;
    const extraHeaderLines = Math.max(0, addrLines - 2) + Math.max(0, nameLines - 1); // บรรทัดหัวกระดาษหน้าแรกที่เกินค่ามาตรฐาน → ลดงบหน้าแรก
    const firstCap = Math.max(4, firstBudget - extraHeaderLines);
    const firstLastCap = Math.max(4, firstLastBudget - extraHeaderLines);
    const list = Array.isArray(rows) ? rows : [];

    // 1) เติมหน้าแรกด้วยงบ firstCap แล้วหน้าถัดไปด้วย nextBudget ( greedy )
    const pages = [];
    let cur = [];
    let used = 0;
    list.forEach(function (row) {
      const u = a4RowUnits(row, arUnits);
      const cap = pages.length === 0 ? firstCap : nextBudget;
      if (cur.length && used + u > cap + 1e-9) {
        pages.push({ rows: cur, usedUnits: used });
        cur = [];
        used = 0;
      }
      cur.push(row);
      used += u;
    });
    if (cur.length) pages.push({ rows: cur, usedUnits: used });
    if (!pages.length) pages.push({ rows: [], usedUnits: 0 });

    // 2) ตรวจหน้าสุดท้ายว่างบพอไหม (มีสรุป/ลายเซ็น) — ถ้าเกิน ให้ดันแถวท้าย ๆ ไปหน้าใหม่จนกว่าจะพอ
    for (let guard = 0; guard < 2000; guard++) {
      const idx = pages.length - 1;
      const last = pages[idx];
      const capLast = idx === 0 ? firstLastCap : nextLastBudget;
      if (last.usedUnits <= capLast + 1e-9) break;
      const moved = [];
      while (last.rows.length && last.usedUnits > capLast + 1e-9) {
        const r = last.rows.pop();
        last.usedUnits -= a4RowUnits(r, arUnits);
        moved.unshift(r);
      }
      if (!moved.length) break; // กันวนไม่จบ (แถวเดียวเกินงบ)
      const movedUnits = moved.reduce(function (s, r) { return s + a4RowUnits(r, arUnits); }, 0);
      pages.push({ rows: moved, usedUnits: movedUnits });
    }

    const totalPages = pages.length;
    let rowStart = 0;
    return pages.map(function (p, idx) {
      const isLast = idx === totalPages - 1;
      const capLast = idx === 0 ? firstLastCap : nextLastBudget;
      let blanks = 0;
      if (isLast && minRowsLast > 0) {
        // เติมแถวว่างเฉพาะเมื่อมีการกำหนด minRowsLastPage > 0 เท่านั้น (ค่าเริ่มต้น = ไม่เติม)
        const roomByUnits = Math.floor((capLast - p.usedUnits + 1e-9) / 1.05);
        blanks = Math.max(0, Math.min(minRowsLast - p.rows.length, roomByUnits));
      }
      const page = {
        no: idx + 1,
        totalPages: totalPages,
        rows: p.rows,
        blanks: blanks,
        usedUnits: p.usedUnits,
        rowStart: rowStart,
        rowEnd: rowStart + p.rows.length,
        isFirst: idx === 0,
        isLast: isLast
      };
      rowStart += p.rows.length;
      return page;
    });
  }

  function a4Totals(items) {
    const list = Array.isArray(items) ? items : [];
    let weightGrams = 0;
    let totalSatang = 0;
    list.forEach(function (it) {
      weightGrams += itemWeightGrams(it);
      totalSatang += itemMoney(it);
    });
    return { count: list.length, weightGrams: weightGrams, totalSatang: totalSatang };
  }

  function uniqueServiceIds(items) {
    const seen = {};
    const out = [];
    (Array.isArray(items) ? items : []).forEach(function (it) {
      const id = String((it && it.serviceId) || "");
      if (!id || seen[id]) return;
      seen[id] = true;
      out.push(id);
    });
    return out;
  }

  return {
    MODE_SUMMARY: MODE_SUMMARY,
    MODE_FULL: MODE_FULL,
    DEFAULT_A4_ROW_BUDGETS: DEFAULT_A4_ROW_BUDGETS,
    DEFAULT_A4_MIN_ROWS_LAST_PAGE: DEFAULT_A4_MIN_ROWS_LAST_PAGE,
    A4_AR_ROW_UNITS: A4_AR_ROW_UNITS,
    AR_NOTE_LABELS: AR_NOTE_LABELS,
    normalizeReceiptMode: normalizeReceiptMode,
    hasBulkItems: hasBulkItems,
    defaultReceiptMode: defaultReceiptMode,
    compactCode: compactCode,
    parseBarcodeOrder: parseBarcodeOrder,
    isNextBarcode: isNextBarcode,
    itemBarcodeCompact: itemBarcodeCompact,
    itemWeightKey: itemWeightKey,
    itemWeightGrams: itemWeightGrams,
    weightGramsFromText: weightGramsFromText,
    formatFeeLabel: formatFeeLabel,
    groupBulkItems: groupBulkItems,
    a4RowFromItem: a4RowFromItem,
    a4RowsFromItems: a4RowsFromItems,
    a4PaginateRows: a4PaginateRows,
    a4Totals: a4Totals,
    uniqueServiceIds: uniqueServiceIds
  };
});
