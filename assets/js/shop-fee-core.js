/* ============================================================================
 * CA POST — Shop fee helpers (pure functions — ค่าบริการร้านตามขั้นน้ำหนัก)
 * ----------------------------------------------------------------------------
 * ใช้ร่วมกันระหว่าง app.js (หน้าคิดเงิน/เปรียบเทียบ) และ bulk-pos.js (หน้ารับฝากจำนวนมาก)
 * เพื่อไม่ให้ตรรกะเลือกขั้นน้ำหนัก/ค่าบริการร้านเขียนซ้ำสองชุดแล้วหลุดจากกัน
 *
 *   pickWeightRow(rows, weightG)            เลือกแถวตามขั้นน้ำหนัก: แถวแรกที่ weight <= maxG
 *                                           · เกินแถวสุดท้าย → แถวสุดท้าย · ไม่มีน้ำหนัก (<=0/ไม่ใช่ตัวเลข) → แถวแรก
 *   pickFeeSatangByWeight(rows, w, field)   ค่าบริการร้าน (สตางค์จำนวนเต็ม) จากแถวที่เลือก — field = "shopFeeBaht" (settings) หรือ "shopFee" (data.js)
 *   feeSatangForService(priceTables, fallbackServices, service, weightG)
 *                                           EMS/ECOPOST = คอลัมน์ท้ายขั้นบันได · PARCEL/REGISTERED_MAIL/ORDINARY_MAIL = shopFeeTiers
 *                                           EMS_LARGE ใช้ตาราง EMS · ไม่มี priceTables → ใช้ค่า fallback จาก data.js
 *   feeSatangForQuote(priceTables, fallbackServices, service, weightG, moneyOrderType)
 *                                           เพิ่มกรณี MONEY_ORDER: ONLINE = onlineFeeBaht ต่อรายการ · EMS = เรท EMS · อื่น = เรทจดหมายลงทะเบียน
 *
 * ใช้งานในเบราว์เซอร์: window.CAShopFee · ใน Node (เทสต์): require('./shop-fee-core.js')
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CAShopFee = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // เลือกแถวตามขั้นน้ำหนัก (stable sort ตาม maxG น้อย→มาก)
  function pickWeightRow(rows, weightG) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const sorted = rows.slice().sort(function (a, b) { return Number(a && a.maxG) - Number(b && b.maxG); });
    const w = Number(weightG);
    if (Number.isFinite(w) && w > 0) {
      for (let i = 0; i < sorted.length; i++) {
        if (w <= Number(sorted[i].maxG)) return sorted[i];
      }
      return sorted[sorted.length - 1];
    }
    return sorted[0];
  }

  function feeSatangFromRow(row, feeField) {
    if (!row) return 0;
    const field = feeField || "shopFeeBaht";
    const raw = row[field] !== undefined ? row[field] : row.shopFee;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }

  function pickFeeSatangByWeight(rows, weightG, feeField) {
    return feeSatangFromRow(pickWeightRow(rows, weightG), feeField || "shopFeeBaht");
  }

  // ค่าบริการร้าน (สตางค์) ตามบริการ + น้ำหนักกรัม
  function feeSatangForService(priceTables, fallbackServices, service, weightG) {
    const svc = service === "EMS_LARGE" ? "EMS" : String(service == null ? "" : service);
    if (priceTables && typeof priceTables === "object") {
      if (svc === "EMS" || svc === "ECOPOST") {
        const tbl = priceTables[svc];
        return pickFeeSatangByWeight(tbl && Array.isArray(tbl.brackets) ? tbl.brackets : [], weightG, "shopFeeBaht");
      }
      if (svc === "PARCEL" || svc === "REGISTERED_MAIL" || svc === "ORDINARY_MAIL") {
        const tbl = priceTables[svc];
        return pickFeeSatangByWeight(tbl && Array.isArray(tbl.shopFeeTiers) ? tbl.shopFeeTiers : [], weightG, "shopFeeBaht");
      }
      return 0;
    }
    const fs = fallbackServices && typeof fallbackServices === "object" ? fallbackServices[svc] : null;
    if (!fs) return 0;
    if (svc === "EMS" || svc === "ECOPOST") return pickFeeSatangByWeight(fs.brackets || [], weightG, "shopFee");
    return pickFeeSatangByWeight(fs.shopFeeTiers || [], weightG, "shopFee");
  }

  // ค่าบริการร้านตามบริการ + ประเภทธนาณัติ: ONLINE → ค่าคงที่ต่อรายการ · EMS → เรท EMS · อื่น → เรทจดหมายลงทะเบียน
  function feeSatangForQuote(priceTables, fallbackServices, service, weightG, moneyOrderType) {
    if (service === "MONEY_ORDER") {
      if (moneyOrderType === "ONLINE") {
        const raw = priceTables && priceTables.MONEY_ORDER ? priceTables.MONEY_ORDER.onlineFeeBaht : null;
        const n = Number(raw);
        return raw !== null && raw !== undefined && raw !== "" && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
      }
      if (moneyOrderType === "EMS") return feeSatangForService(priceTables, fallbackServices, "EMS", weightG);
      return feeSatangForService(priceTables, fallbackServices, "REGISTERED_MAIL", weightG);
    }
    return feeSatangForService(priceTables, fallbackServices, service, weightG);
  }

  return {
    pickWeightRow: pickWeightRow,
    feeSatangFromRow: feeSatangFromRow,
    pickFeeSatangByWeight: pickFeeSatangByWeight,
    feeSatangForService: feeSatangForService,
    feeSatangForQuote: feeSatangForQuote
  };
});
