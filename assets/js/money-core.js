/* ============================================================================
 * CA POST — Money helpers (pure functions — ทศนิยมบาท 2 ตำแหน่ง / สตางค์จำนวนเต็ม)
 * ----------------------------------------------------------------------------
 * ใช้ร่วมกันทั้ง browser (window.CAMoney) และ Node (require('./money-core.js'))
 *   - roundBaht2(n)          ปัดเป็นทศนิยม 2 ตำแหน่ง (คืนบาท)
 *   - bahtToSatang(n)        แปลงบาท → สตางค์จำนวนเต็ม (Math.round(n * 100))
 *   - parseBahtStrict(raw)   ตรวจค่าจากฟอร์ม/ข้อความ: ตัวเลข 0..BAHT_MAX ไม่เกิน 2 ตำแหน่ง
 *                            → { ok:true, value (บาท 2 ตำแหน่ง), satang } | { ok:false, error }
 *   - normalizeBaht(n)       ทำความสะอาดค่าที่มาจากไฟล์/ข้อมูลเก่า: ปัด 2 ตำแหน่ง + จำกัดเพดาน
 *                            (คืน null ถ้าไม่ใช่ตัวเลข >= 0)
 *
 * กติกาเงินของระบบ: ค่าที่ผู้ใช้กรอกเป็น "บาท" ไม่เกิน 2 ตำแหน่ง; ค่าที่คิดเงิน/เก็บในใบเสร็จ
 * ใช้ "สตางค์จำนวนเต็ม" เสมอ — สำหรับค่าบาท 2 ตำแหน่ง Math.round(n * 100) ให้ผลตรงทุกค่า
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CAMoney = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const BAHT_MAX = 1000000; // เพดานต่อช่องเงิน (1,000,000 บาท) — กันตัวเลขหลุดมือ/เกินขอบเขตสตางค์ปลอดภัย
  const BAHT_RE = /^\d+(\.\d{1,2})?$/;

  function roundBaht2(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 0;
    return Math.round(v * 100) / 100;
  }

  function bahtToSatang(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 0;
    return Math.round(v * 100);
  }

  // ตรวจค่าบาทจากฟอร์ม (สตริง) — รับได้ทั้ง "12", "12.5", "12.50", "1,250.00"
  // คืน { ok:true, value, satang } หรือ { ok:false, error }
  function parseBahtStrict(raw, opts) {
    const o = opts || {};
    const max = Number.isFinite(o.max) && o.max > 0 ? o.max : BAHT_MAX;
    const label = o.label ? String(o.label) : "";
    const s = String(raw == null ? "" : raw).replace(/,/g, "").trim();
    const lead = label ? label + " " : "";
    if (s === "") return { ok: false, error: lead + "กรุณากรอกตัวเลข" };
    if (!/^-?\d+(?:\.\d+)?$/.test(s)) return { ok: false, error: lead + "กรุณากรอกเป็นตัวเลข (เช่น 12.50)" };
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: lead + "ต้องเป็นตัวเลข 0 ขึ้นไป" };
    if (!BAHT_RE.test(s)) return { ok: false, error: lead + "กรอกได้ไม่เกิน 2 ตำแหน่งทศนิยม (เช่น 12.50)" };
    if (n > max) {
      return { ok: false, error: lead + "ต้องไม่เกิน " + max.toLocaleString("en-US") + " บาท" };
    }
    const satang = Math.round(n * 100);
    return { ok: true, value: satang / 100, satang: satang };
  }

  // ทำความสะอาดค่าบาทที่มาจากไฟล์/ข้อมูลเก่า: ต้องเป็นตัวเลข >= 0 → ปัด 2 ตำแหน่ง + จำกัดเพดาน; ไม่ใช่ → null
  function normalizeBaht(n, opts) {
    const o = opts || {};
    const max = Number.isFinite(o.max) && o.max > 0 ? o.max : BAHT_MAX;
    if (n === null || n === undefined || n === "") return null;
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return null;
    return Math.round(Math.min(v, max) * 100) / 100;
  }

  return {
    BAHT_MAX: BAHT_MAX,
    roundBaht2: roundBaht2,
    bahtToSatang: bahtToSatang,
    parseBahtStrict: parseBahtStrict,
    normalizeBaht: normalizeBaht
  };
});
