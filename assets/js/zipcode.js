/* ============================================================================
 * CA POST — ตัวช่วยค้นหา/ตรวจสอบรหัสไปรษณีย์ (pure functions)
 * ----------------------------------------------------------------------------
 * ใช้คู่กับ assets/js/zipcode-db.js (window.CA_ZIPCODE_DB)
 * ทำงานได้ทั้ง browser (window.CAZipcode) และ Node (module.exports) โดยไม่แตะ DOM
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CAZipcode = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function normalize(value) {
    return String(value == null ? "" : value).trim().replace(/\s+/g, " ").toLowerCase();
  }

  // ตัดคำนำหน้าหน่วยปกครอง เช่น ต. / อ. / จ. / แขวง / เขต / จังหวัด
  function stripPrefix(name) {
    return String(name == null ? "" : name)
      .trim()
      .replace(/^(แขวง|ตำบล|ต\.|เขต|อำเภอ|อ\.|จังหวัด|จ\.|จว\.)\s*/, "")
      .trim();
  }

  function normalizeForMatch(value) {
    return normalize(stripPrefix(value));
  }

  function createZipcode(db) {
    db = db || {};
    const provinces = Array.isArray(db.provinces) ? db.provinces : [];
    const rawRows = Array.isArray(db.rows) ? db.rows : [];
    const rawWarnings = db.warnings && typeof db.warnings === "object" ? db.warnings : {};

    const entries = [];
    const byZip = new Map();

    rawRows.forEach(function (r) {
      if (!Array.isArray(r) || r.length < 4) return;
      const zip = String(r[0] == null ? "" : r[0]).trim();
      const tambon = String(r[1] == null ? "" : r[1]).trim();
      const amphure = String(r[2] == null ? "" : r[2]).trim();
      const province = String(provinces[r[3]] == null ? "" : provinces[r[3]]).trim();
      if (!/^\d{5}$/.test(zip) || !tambon || !amphure || !province) return;

      const entry = {
        zip: zip,
        tambon: tambon,
        amphure: amphure,
        province: province,
        nt: normalizeForMatch(tambon),
        na: normalizeForMatch(amphure),
        np: normalizeForMatch(province)
      };
      entries.push(entry);
      if (!byZip.has(zip)) byZip.set(zip, []);
      byZip.get(zip).push({ zip: zip, tambon: tambon, amphure: amphure, province: province });
    });

    function lookup(zip) {
      const key = String(zip == null ? "" : zip).trim();
      const list = byZip.get(key);
      if (!list) return [];
      return list.map(function (e) { return { zip: e.zip, tambon: e.tambon, amphure: e.amphure, province: e.province }; });
    }

    function has(zip) {
      return byZip.has(String(zip == null ? "" : zip).trim());
    }

    function warning(zip) {
      const key = String(zip == null ? "" : zip).trim();
      if (!Object.prototype.hasOwnProperty.call(rawWarnings, key)) return null;
      const w = rawWarnings[key];
      if (!w || !w.message) return null;
      return { title: w.title || "", message: w.message || "" };
    }

    // ค้นหาที่อยู่: ทุกช่องที่กรอกต้องตรงทั้งหมด (contains แบบไม่สนคำนำหน้า/ช่องว่าง)
    // zip: ถ้ากรอกจะเทียบแบบขึ้นต้นด้วย (ป้อนครบ 5 หลัก = ตรงรหัส)
    // เรียงผลลัพธ์ให้ชื่อที่ตรงเป๊ะ/ขึ้นต้นด้วยคำค้นมาก่อน แล้วจึงเรียงตามรหัสไปรษณีย์
    function search(filters) {
      filters = filters || {};
      const t = normalizeForMatch(filters.tambon || "");
      const a = normalizeForMatch(filters.amphure || "");
      const p = normalizeForMatch(filters.province || "");
      const z = String(filters.zip == null ? "" : filters.zip).replace(/\D/g, "");

      const out = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (t && e.nt.indexOf(t) === -1) continue;
        if (a && e.na.indexOf(a) === -1) continue;
        if (p && e.np.indexOf(p) === -1) continue;
        if (z && e.zip.indexOf(z) !== 0) continue;
        let score = 0;
        if (t) score += e.nt === t ? 100 : (e.nt.indexOf(t) === 0 ? 40 : 10);
        if (a) score += e.na === a ? 30 : (e.na.indexOf(a) === 0 ? 15 : 5);
        if (p) score += e.np === p ? 20 : (e.np.indexOf(p) === 0 ? 10 : 3);
        out.push({ zip: e.zip, tambon: e.tambon, amphure: e.amphure, province: e.province, _score: score });
      }
      out.sort(function (x, y) {
        return (y._score - x._score) || x.zip.localeCompare(y.zip) || x.tambon.localeCompare(y.tambon);
      });
      return out.map(function (r) {
        return { zip: r.zip, tambon: r.tambon, amphure: r.amphure, province: r.province };
      });
    }

    // ค่าแนะนำ (datalist) ของช่อง targetField โดยอิงตัวกรองจากช่องอื่น
    function suggest(targetField, filters) {
      filters = filters || {};
      const t = targetField === "tambon" ? "" : normalizeForMatch(filters.tambon || "");
      const a = targetField === "amphure" ? "" : normalizeForMatch(filters.amphure || "");
      const p = targetField === "province" ? "" : normalizeForMatch(filters.province || "");
      const zipRaw = String(filters.zip == null ? "" : filters.zip).replace(/\D/g, "");
      const z = targetField === "zip" ? "" : (zipRaw.length === 5 ? zipRaw : "");

      const set = new Set();
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (t && e.nt.indexOf(t) === -1) continue;
        if (a && e.na.indexOf(a) === -1) continue;
        if (p && e.np.indexOf(p) === -1) continue;
        if (z && e.zip !== z) continue;
        if (targetField === "tambon") set.add(e.tambon);
        else if (targetField === "amphure") set.add(e.amphure);
        else if (targetField === "province") set.add(e.province);
        else if (targetField === "zip") set.add(e.zip);
      }
      return Array.from(set).sort();
    }

    function stats() {
      return {
        provinces: provinces.length,
        entries: entries.length,
        zips: byZip.size,
        warningZips: Object.keys(rawWarnings).filter(function (z) { return warning(z); }).length
      };
    }

    return {
      lookup: lookup,
      has: has,
      warning: warning,
      search: search,
      suggest: suggest,
      stats: stats
    };
  }

  return {
    createZipcode: createZipcode,
    normalize: normalize,
    stripPrefix: stripPrefix,
    normalizeForMatch: normalizeForMatch
  };
});
