/* ============================================================================
 * CA POST — Special Area Core (pure functions — ไม่แตะ DOM / ไฟล์)
 * ----------------------------------------------------------------------------
 * โครงสร้าง settings.specialArea (ตารางพื้นที่พิเศษใน Setting → ตารางราคา):
 *   {
 *     amountBaht: 20,                 // อัตราค่าพื้นที่พิเศษเริ่มต้น (บาท/ชิ้น)
 *     groupPrices: { "1": 25 },       // อัตราเฉพาะกลุ่มพื้นที่ (ไม่ระบุ = ใช้ amountBaht)
 *     full: [                         // พื้นที่เต็มรหัส (ตรวจจากรหัสไปรษณีย์ 5 หลัก)
 *       { group, postcode, office, province, amountBaht? }
 *     ],
 *     partial: [                      // พื้นที่เฉพาะบางส่วน (เกาะ — ต้องเลือกตำบล/หมู่ที่)
 *       { group, moo, subdistrict, postcode, office, province, island, amountBaht? }
 *     ]
 *   }
 * - amountBaht ในรายการ (ไม่บังคับ) = อัตราเฉพาะรหัสไปรษณีย์นั้น (ชนะอัตรากลุ่ม/อัตราเริ่มต้น)
 * - ลำดับความสำคัญของราคาปลายทาง: amountBaht ของรายการ > groupPrices[group] > amountBaht เริ่มต้น
 *
 * ใช้งานในเบราว์เซอร์: window.CASpecialAreaCore
 * ใช้งานใน Node (เทสต์): const core = require('./special-area-core.js');
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CASpecialAreaCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ตัวช่วยเงินบาท 2 ตำแหน่ง (ใช้ CAMoney ร่วมกับ app.js / server) — fallback เมื่อโหลดเดี่ยวในเทสต์
  const MONEY = (function () {
    if (typeof require === "function") {
      try { return require("./money-core.js"); } catch (err) { /* fall through */ }
    }
    const g = typeof self !== "undefined" ? self : (typeof globalThis !== "undefined" ? globalThis : null);
    return g && g.CAMoney ? g.CAMoney : null;
  })();
  function normAmount(v) {
    if (MONEY) return MONEY.normalizeBaht(v);
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(Math.min(n, 1000000) * 100) / 100;
  }

  function cloneJson(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function toFiniteNumber(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function cleanText(v, maxLen) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, maxLen);
  }

  function isGroupId(n) {
    return Number.isInteger(n) && n >= 1;
  }

  function defaultFrom(baseData) {
    const cfg = baseData.surcharges.specialArea;
    return {
      amountBaht: normAmount(cfg.amountBaht) !== null ? normAmount(cfg.amountBaht) : cfg.amountBaht,
      groupPrices: {},
      full: cloneJson(baseData.specialAreas.full),
      partial: cloneJson(baseData.specialAreas.partial)
    };
  }

  function sanitizeEntries(rawList, kind, fallbackList) {
    if (!Array.isArray(rawList)) return cloneJson(fallbackList || []);
    const out = [];
    const seen = {};
    rawList.forEach(function (e) {
      if (!e || typeof e !== "object") return;
      const group = toFiniteNumber(e.group);
      if (!isGroupId(group)) return;
      const postcode = String(e.postcode == null ? "" : e.postcode).trim();
      if (!/^\d{5}$/.test(postcode)) return;
      const office = cleanText(e.office, 80);
      const province = cleanText(e.province, 60);
      if (!office || !province) return;
      const amount = normAmount(e.amountBaht);
      if (kind === "partial") {
        const island = cleanText(e.island, 80);
        const subdistrict = cleanText(e.subdistrict, 80);
        const moo = cleanText(e.moo, 40);
        if (!island || !subdistrict || !moo) return;
        const key = group + ":" + postcode;
        if (seen[key]) return;
        seen[key] = true;
        const row = {
          group: group, moo: moo, subdistrict: subdistrict, postcode: postcode,
          office: office, province: province, island: island
        };
        if (amount !== null) row.amountBaht = amount;
        out.push(row);
        return;
      }
      if (seen[postcode]) return;
      seen[postcode] = true;
      const row = { group: group, postcode: postcode, office: office, province: province };
      if (amount !== null) row.amountBaht = amount;
      out.push(row);
    });
    return out;
  }

  /** แปลง/ตรวจ specialArea ดิบให้เป็นโครงสร้างเต็ม (เติมค่าเริ่มต้นจาก def — รองรับข้อมูลเวอร์ชันเก่าที่มีแค่ amountBaht) */
  function normalize(raw, def) {
    const base = def && typeof def === "object" ? def : { amountBaht: 20, groupPrices: {}, full: [], partial: [] };
    const baseAmount = normAmount(base.amountBaht);
    const out = {
      amountBaht: baseAmount !== null ? baseAmount : 0,
      groupPrices: {},
      full: sanitizeEntries(base.full, "full", []),
      partial: sanitizeEntries(base.partial, "partial", [])
    };
    if (!raw || typeof raw !== "object") return out;

    const amt = normAmount(raw.amountBaht);
    if (amt !== null) out.amountBaht = amt;

    if (Array.isArray(raw.full)) out.full = sanitizeEntries(raw.full, "full", base.full);
    if (Array.isArray(raw.partial)) out.partial = sanitizeEntries(raw.partial, "partial", base.partial);

    // รหัสที่เป็นพื้นที่เต็มรหัสแล้วต้องไม่ซ้ำในรายการบางส่วน (ให้ผลเดียวกับ getArea ที่ตรวจ full ก่อน)
    const fullCodes = {};
    out.full.forEach(function (e) { fullCodes[e.postcode] = true; });
    out.partial = out.partial.filter(function (e) { return !fullCodes[e.postcode]; });
    // กันความซ้ำในกลุ่มเดียวกันของรายการบางส่วน
    const seenPartial = {};
    out.partial = out.partial.filter(function (e) {
      const key = e.group + ":" + e.postcode;
      if (seenPartial[key]) return false;
      seenPartial[key] = true;
      return true;
    });

    const groups = {};
    out.full.concat(out.partial).forEach(function (e) { groups[e.group] = true; });
    const rawGp = raw.groupPrices && typeof raw.groupPrices === "object" && !Array.isArray(raw.groupPrices) ? raw.groupPrices : null;
    if (rawGp) {
      Object.keys(rawGp).forEach(function (k) {
        const g = Number(k);
        const v = normAmount(rawGp[k]);
        if (isGroupId(g) && groups[g] && v !== null) out.groupPrices[String(g)] = v;
      });
    }
    return out;
  }

  /** รหัสกลุ่มทั้งหมดที่มีรายการอยู่ เรียงจากน้อยไปมาก */
  function groupIds(sa) {
    const groups = {};
    const src = sa && typeof sa === "object" ? sa : {};
    (Array.isArray(src.full) ? src.full : []).concat(Array.isArray(src.partial) ? src.partial : []).forEach(function (e) {
      const g = Number(e && e.group);
      if (isGroupId(g)) groups[g] = true;
    });
    return Object.keys(groups).map(Number).sort(function (a, b) { return a - b; });
  }

  /** ข้อมูลกลุ่มพื้นที่: ชื่อกลุ่ม (ชื่อที่ทำการของรายการเต็มรหัสแรก หรือชื่อเกาะของรายการบางส่วนแรก) + รายการในกลุ่ม */
  function groupInfo(sa, gid) {
    const g = Number(gid);
    const src = sa && typeof sa === "object" ? sa : {};
    const full = (Array.isArray(src.full) ? src.full : []).filter(function (e) { return Number(e.group) === g; });
    const partial = (Array.isArray(src.partial) ? src.partial : []).filter(function (e) { return Number(e.group) === g; });
    const head = full[0] || partial[0] || null;
    return {
      id: g,
      name: full.length ? full[0].office : (partial.length ? partial[0].island : ""),
      province: head ? head.province : "",
      full: full,
      partial: partial,
      codes: full.length + partial.length
    };
  }

  /** รายการกลุ่มทั้งหมดพร้อมข้อมูล (เรียงตามรหัสกลุ่ม) */
  function groups(sa) {
    return groupIds(sa).map(function (g) { return groupInfo(sa, g); });
  }

  /** จำนวนรหัสทั้งหมด (full + partial) */
  function countEntries(sa) {
    const src = sa && typeof sa === "object" ? sa : {};
    return (Array.isArray(src.full) ? src.full.length : 0) + (Array.isArray(src.partial) ? src.partial.length : 0);
  }

  /** จำนวนรายการที่กำหนดอัตราเฉพาะ (อัตรากลุ่ม + อัตรารายรหัส) */
  function overrideCount(sa) {
    const src = sa && typeof sa === "object" ? sa : {};
    let n = 0;
    const gp = src.groupPrices && typeof src.groupPrices === "object" ? src.groupPrices : {};
    groupIds(src).forEach(function (g) {
      const v = toFiniteNumber(gp[String(g)]);
      if (v !== null && v >= 0) n += 1;
    });
    (Array.isArray(src.full) ? src.full : []).concat(Array.isArray(src.partial) ? src.partial : []).forEach(function (e) {
      const v = toFiniteNumber(e && e.amountBaht);
      if (v !== null && v >= 0) n += 1;
    });
    return n;
  }

  /** รหัสกลุ่มถัดไปสำหรับ "สร้างกลุ่มใหม่" = ค่าสูงสุดที่มีอยู่ + 1 (เริ่มที่ 1) */
  function nextGroupId(sa) {
    const ids = groupIds(sa);
    return ids.length ? ids[ids.length - 1] + 1 : 1;
  }

  return {
    normalize: normalize,
    defaultFrom: defaultFrom,
    groupIds: groupIds,
    groupInfo: groupInfo,
    groups: groups,
    countEntries: countEntries,
    overrideCount: overrideCount,
    nextGroupId: nextGroupId
  };
});
