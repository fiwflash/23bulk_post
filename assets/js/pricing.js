/* ============================================================================
 * CA POST — Pricing Engine (Prototype v0.1)
 * ----------------------------------------------------------------------------
 * ฟังก์ชันบริสุทธิ์ (pure functions) สำหรับคิดราคาทุกบริการ — ไม่แตะ DOM
 * เงินทุกจำนวนใน engine ใช้หน่วย "สตางค์" (จำนวนเต็ม) เพื่อเลี่ยงปัญหาเศษทศนิยม
 * น้ำหนักใช้หน่วย "กรัม" (รับทศนิยมได้ เช่น 12.5 กรัม)
 *
 * ใช้งานในเบราว์เซอร์:  const pricing = CAPricing.createPricing(CA_DATA);
 * ใช้งานใน Node (เทสต์): const { createPricing } = require('./pricing.js');
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CAPricing = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MG_PER_KG = 1000000; // 1 กก. = 1,000,000 มก. (ใช้คิดขั้นน้ำหนักแบบจำนวนเต็ม)

  function normG(weightG) {
    const n = Number(weightG);
    if (!Number.isFinite(n)) return NaN;
    return Math.round(n * 1000) / 1000;
  }

  function trimNum(n) {
    return Number(Number(n).toFixed(3)).toLocaleString("en-US", { maximumFractionDigits: 3 });
  }

  /** 1250 (กรัม) -> "1.25 กก." | 500 -> "500 กรัม" */
  function formatWeightG(grams) {
    const n = normG(grams);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1000) return trimNum(n) + " กรัม";
    return trimNum(n / 1000) + " กก.";
  }

  /** 2000 -> "2,000" | 1500 -> "1,500" | 12.5 -> "12.5" (ใช้ในป้ายขั้นบันไดน้ำหนัก) */
  function formatGramAmount(g) {
    const n = Number(g);
    if (!Number.isFinite(n)) return String(g);
    return Number.isInteger(n) ? n.toLocaleString("en-US") : trimNum(n);
  }

  /** 7050 (สตางค์) -> "฿70.50" | withSymbol=false -> "70.50" */
  function formatBaht(satang, withSymbol) {
    const n = Math.round(Number(satang) || 0);
    const neg = n < 0;
    const abs = Math.abs(n);
    const baht = Math.floor(abs / 100);
    const st = String(abs % 100).padStart(2, "0");
    const num = baht.toLocaleString("en-US") + "." + st;
    return (neg ? "-" : "") + (withSymbol === false ? num : "฿" + num);
  }

  function createPricing(data) {
    const S = data.services;

    function fail(error, field) {
      return { ok: false, error: error, field: field || null };
    }

    function line(label, amountSatang) {
      return { label: label, amountSatang: amountSatang };
    }

    function sumLines(lines) {
      return lines.reduce(function (s, l) { return s + l.amountSatang; }, 0);
    }

    // แปลงจำนวนเงินบาท → สตางค์ (ปัดเป็นจำนวนเต็มเสมอ — กันปัญหา float เช่น 67.01 * 100 = 6701.000000000001
    // ที่ทำให้ยอดรวมไม่เป็นจำนวนเต็มแล้ว QR พร้อมเพย์/เงินสดคำนวณพลาด)
    function bahtToSatang(baht) {
      const n = Number(baht);
      return Number.isFinite(n) ? Math.round(n * 100) : 0;
    }

    /* ------------------------------------------------------------------ *
     * พื้นที่พิเศษ
     * ------------------------------------------------------------------ */

    function areaAmountValue(v) {
      if (v === null || v === undefined || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    }

    /** อัตราค่าพื้นที่พิเศษ (บาท/ชิ้น) ของปลายทางหนึ่งกลุ่ม/รหัส:
     *  ลำดับความสำคัญ: amountBaht ของรายการที่ตรงรหัส > groupPrices[groupId] > amountBaht เริ่มต้น */
    function areaAmount(groupId, postcode) {
      const g = (groupId === null || groupId === undefined || groupId === "") ? NaN : Number(groupId);
      const pc = String(postcode == null ? "" : postcode).trim();
      if (/^\d{5}$/.test(pc)) {
        const full = data.specialAreas.full.find(function (e) {
          return e.postcode === pc && (!Number.isFinite(g) || Number(e.group) === g);
        });
        const exact = full || data.specialAreas.partial.find(function (e) {
          return e.postcode === pc && (!Number.isFinite(g) || Number(e.group) === g);
        });
        if (exact) {
          const own = areaAmountValue(exact.amountBaht);
          if (own !== null) return own;
        }
      }
      const gp = data.surcharges.specialArea.groupPrices;
      if (Number.isFinite(g) && gp && typeof gp === "object") {
        const ov = areaAmountValue(gp[String(g)]);
        if (ov !== null) return ov;
      }
      const base = areaAmountValue(data.surcharges.specialArea.amountBaht);
      return base !== null ? base : 0;
    }

    /** ตรวจรหัสไปรษณีย์ 5 หลักกับรายการพื้นที่พิเศษ */
    function getArea(postcode) {
      const raw = String(postcode == null ? "" : postcode).trim();
      if (!/^\d{5}$/.test(raw)) return { kind: "invalid", postcode: raw };

      const full = data.specialAreas.full.find(function (e) { return e.postcode === raw; });
      if (full) {
        return {
          kind: "full",
          postcode: raw,
          groupId: full.group,
          office: full.office,
          province: full.province,
          amountBaht: areaAmount(full.group, raw),
          label: full.office + " จ." + full.province
        };
      }

      const partials = data.specialAreas.partial.filter(function (e) { return e.postcode === raw; });
      if (partials.length) {
        return {
          kind: "partial",
          postcode: raw,
          options: partials.map(function (p) {
            return {
              groupId: p.group,
              island: p.island,
              subdistrict: p.subdistrict,
              moo: p.moo,
              province: p.province,
              amountBaht: areaAmount(p.group, raw),
              label: p.island + " (ต." + p.subdistrict + " หมู่ " + p.moo + ")"
            };
          })
        };
      }

      return { kind: "none", postcode: raw };
    }

    function getGroupName(groupId) {
      const g = Number(groupId);
      if (!Number.isFinite(g)) return "";
      const full = data.specialAreas.full.find(function (e) { return e.group === g; });
      if (full) return full.office;
      const partial = data.specialAreas.partial.find(function (e) { return e.group === g; });
      return partial ? partial.island : "";
    }

    /** กลุ่มพื้นที่ของต้นทาง: ใช้ areaGroupId ที่ตั้งไว้ก่อน ถ้าไม่ระบุให้ดูจากรหัสไปรษณีย์ (เฉพาะกลุ่ม full) */
    function resolveOriginGroup(origin) {
      if (!origin) return null;
      if (origin.areaGroupId !== null && origin.areaGroupId !== undefined && origin.areaGroupId !== "") {
        return Number(origin.areaGroupId);
      }
      const area = getArea(origin.postcode);
      return area.kind === "full" ? area.groupId : null;
    }

    // ชื่อพื้นที่สำหรับแสดงบนปุ่ม "ต้นทาง" — พื้นที่ปกติคืนค่าว่าง (ไม่ต้องแสดงคำว่า "พื้นที่ปกติ" บนปุ่ม เพราะไม่มีประโยชน์)
    function describeOrigin(origin) {
      const g = resolveOriginGroup(origin);
      if (g === null) return "";
      return getGroupName(g); // แสดงเฉพาะชื่อพื้นที่ (ไม่แสดงรหัสกลุ่มให้ผู้ใช้เห็น)
    }

    /** ตรวจว่าบริการนี้ต้องบวกค่าเชื้อเพลิง/ค่าพื้นที่พิเศษหรือไม่ */
    function surchargeContext(serviceId, params) {
      const fuelCfg = data.surcharges.fuel;
      const areaCfg = data.surcharges.specialArea;
      const p = params || {};
      const hasDest = p.destGroupId !== null && p.destGroupId !== undefined && p.destGroupId !== "";
      const hasOrigin = p.originGroupId !== null && p.originGroupId !== undefined && p.originGroupId !== "";
      const destG = hasDest ? Number(p.destGroupId) : null;
      const destPc = p.destPostcode !== null && p.destPostcode !== undefined ? String(p.destPostcode).trim() : "";
      const originG = hasOrigin ? Number(p.originGroupId) : null;

      const fuelEnabled = fuelCfg.enabled !== false; // สวิตช์เปิด/ปิดค่าเชื้อเพลิงจากหน้า Setting
      const fuelApplies = fuelEnabled && fuelCfg.appliesTo.indexOf(serviceId) !== -1 && fuelCfg.amountBaht > 0;
      const areaInScope = areaCfg.appliesTo.indexOf(serviceId) !== -1;
      const areaAmtBaht = areaInScope ? areaAmount(destG, destPc) : 0;
      const areaChargeable = areaInScope && areaAmtBaht > 0; // อัตรา 0 = ไม่คิดค่าพื้นที่พิเศษ
      const areaExempt = areaChargeable && destG !== null && originG !== null && destG === originG && areaCfg.exemptSameGroup !== false;
      const areaApplies = areaChargeable && destG !== null && !areaExempt;

      return {
        destG: destG,
        destPostcode: destPc || null,
        fuel: { applies: fuelApplies, amountSatang: fuelApplies ? bahtToSatang(fuelCfg.amountBaht) : 0 },
        area: {
          applies: areaApplies,
          exempt: areaExempt,
          amountSatang: areaApplies ? bahtToSatang(areaAmtBaht) : 0,
          amountBaht: areaAmtBaht,
          groupId: destG
        }
      };
    }

    function pushSurchargeLines(lines, notes, ctx) {
      const fuelCfg = data.surcharges.fuel;
      const areaCfg = data.surcharges.specialArea;
      if (ctx.fuel.applies) {
        // mergeIntoPostage = true → บวกค่าเชื้อเพลิงเข้าไปในบรรทัดค่าบริการไปรษณีย์ (บรรทัดแรก) โดยไม่แสดงบรรทัดแยก
        if (fuelCfg.mergeIntoPostage === true && lines.length) lines[0].amountSatang += ctx.fuel.amountSatang;
        else lines.push(line(fuelCfg.label, ctx.fuel.amountSatang));
      }
      if (ctx.area.applies) lines.push(line(areaCfg.label, ctx.area.amountSatang));
      if (ctx.area.exempt) {
        notes.push("ต้นทางและปลายทางอยู่ในพื้นที่เดียวกัน → ไม่คิดค่าพื้นที่พิเศษ +" + ctx.area.amountBaht);
      }
    }

    /* บริการเสริม: บริการตอบรับ AR (Advice of Receipt) — ราคา/บริการที่รองรับอ่านจาก data.addons.ar
     *  - EMS: arType "EMS" (+12)
     *  - eCo-Post / จดหมายลงทะเบียน / Parcel: arType "STANDARD" (+3) หรือ "TRACKING" (+8)
     *  - arType ว่าง/ไม่ส่งมา = ไม่ใช้ AR */
    function buildAr(serviceId, arType) {
      const cfg = data.addons && data.addons.ar;
      const type = arType == null ? "" : String(arType);
      if (!type) return { ok: true, ar: null, line: null };
      const allowed = cfg && cfg.services && cfg.services[serviceId] ? cfg.services[serviceId] : [];
      if (allowed.indexOf(type) === -1) return fail("บริการตอบรับ AR นี้ไม่รองรับสำหรับบริการนี้", "ar");
      const opt = cfg.options && cfg.options[type];
      if (!opt) return fail("ไม่รู้จักตัวเลือกบริการตอบรับ AR", "ar");
      return {
        ok: true,
        ar: {
          type: type,
          amountSatang: bahtToSatang(opt.amountBaht),
          label: opt.lineLabel,
          shortLabel: opt.shortLabel
        },
        line: line(opt.lineLabel, bahtToSatang(opt.amountBaht))
      };
    }

    /* ------------------------------------------------------------------ *
     * ค่าขนส่งพื้นฐาน (ใช้ร่วมกันหลายบริการ)
     * ------------------------------------------------------------------ */

    /** อัตราค่าจดหมาย/ของตีพิมพ์ (แบบธรรมดา) — คืนค่า { ok, priceBaht, label } */
    function ordinaryRate(mailType, weightG) {
      const om = S.ORDINARY_MAIL;
      const rates = om.rates;

      if (mailType === "PRINTED") {
        const rate = rates.PRINTED;
        if (weightG <= rate.baseMaxG) {
          const b = rate.brackets.find(function (x) { return weightG <= x.maxG; });
          return { ok: true, priceBaht: b.price, label: b.label };
        }
        if (weightG > om.maxPrintedG) {
          return { ok: false, error: "น้ำหนักเกินกำหนดของของตีพิมพ์ (สูงสุด " + (om.maxPrintedG / 1000) + " กก.)" };
        }
        const steps = Math.ceil(Math.round((weightG - rate.baseMaxG) * 1000) / MG_PER_KG);
        const price = rate.brackets[rate.brackets.length - 1].price + steps * rate.overBasePerKgBaht;
        return {
          ok: true,
          priceBaht: price,
          label: "เกิน " + formatGramAmount(rate.baseMaxG) + " กรัม (+" + rate.overBasePerKgBaht + " บาท × " + steps + " กก. ปัดขึ้น)"
        };
      }

      const rate = Object.prototype.hasOwnProperty.call(rates, mailType) ? rates[mailType] : null;
      if (!rate) return { ok: false, error: "ไม่รู้จักประเภทสิ่งส่ง" };
      if (weightG > rate.maxG) {
        return { ok: false, error: "น้ำหนักเกินกำหนดของ" + rate.name + " (สูงสุด " + trimNum(rate.maxG / 1000) + " กก.)" };
      }
      const b = rate.brackets.find(function (x) { return weightG <= x.maxG; });
      return { ok: true, priceBaht: b.price, label: b.label };
    }

    /* ------------------------------------------------------------------ *
     * ตัวช่วย: ค่าขนส่ง EMS (ใช้ร่วมกันระหว่าง EMS ในประเทศ และ EMS ขนาดใหญ่)
     * ------------------------------------------------------------------ */
    // ป้ายอัตราแบบช่วงสัญลักษณ์เส้นจำนวน: "(500-1,000] กรัม" = มากกว่า 500 ถึงไม่เกิน 1,000 กรัม (ไม่รวมขอบล่าง รวมขอบบน)
    function rateTierText(label) {
      const s = String(label || "").trim();
      let m = /^ไม่เกิน\s+(\S+)(\s+.*)?$/.exec(s);
      if (m) return "(0-" + m[1] + "]" + (m[2] || "");
      m = /^เกิน\s+(\S+?)\s*[–-]\s*(\S+)(\s+.*)?$/.exec(s);
      if (m) return "(" + m[1] + "-" + m[2] + "]" + (m[3] || "");
      return s;
    }

    // EMS ใช้ตารางขั้นบันไดเดียวกันทั้ง EMS ในประเทศ และ EMS ขนาดใหญ่ (รวมขั้นเกิน 20 กก. ถึงน้ำหนักสูงสุดในตาราง)
    function emsFreight(weightG) {
      const svc = S.EMS;
      const b = svc.brackets.find(function (x) { return weightG <= x.maxG; });
      if (!b) return { baseBaht: NaN, baseLabel: "" };
      return { baseBaht: b.price, baseLabel: "อัตรา EMS " + rateTierText(b.label) };
    }

    /* เก็บเงินปลายทาง (COD) — ใช้เงื่อนไขชุดเดียวกันทั้ง EMS และ EMS ขนาดใหญ่ (S.EMS.cod) */
    function buildCod(codAmountSatang) {
      const codCfg = S.EMS.cod;
      if (!codCfg || codCfg.enabled === false) return fail("บริการนี้ไม่รองรับการเก็บเงินปลายทาง", "cod");
      const codSatang = Math.round(Number(codAmountSatang));
      if (!Number.isFinite(codSatang) || codSatang < 100) return fail("ยอดเก็บเงินปลายทางต้องมีค่าตั้งแต่ 1 บาทขึ้นไป", "cod");
      if (codSatang > bahtToSatang(codCfg.maxBaht)) {
        return fail("ยอดเก็บเงินปลายทางต้องไม่เกิน " + codCfg.maxBaht.toLocaleString("en-US") + " บาท", "cod");
      }
      const feeSatang = Math.round((codSatang * codCfg.feePercent) / 100);
      return {
        ok: true,
        cod: { amountSatang: codSatang, feeSatang: feeSatang, feePercent: codCfg.feePercent, feeMode: codCfg.feeMode },
        chargeLine: codCfg.feeMode === "charge_now"
          ? line("ค่าธรรมเนียมเก็บเงินปลายทาง (COD " + codCfg.feePercent + "%)", feeSatang)
          : null
      };
    }

    /* ------------------------------------------------------------------ *
     * ตรวจขนาดพัสดุ (กว้าง×ยาว×สูง ซม.) กับเพดานของแต่ละบริการ
     * ใช้เมื่อส่ง dimsCm ครบ 3 ด้านมาเท่านั้น (ไม่ส่ง/ไม่ครบ = ไม่ตรวจขนาด)
     * คืน { ok: false, error, field: "dims" } เมื่อเกินขนาด เพื่อให้หน้าจอแยกออกจากกรณีน้ำหนักเกิน
     * ------------------------------------------------------------------ */
    function checkSize(limitKey, dimsCm) {
      if (!limitKey || !dimsCm) return { ok: true };
      const lim = data.sizeLimits && data.sizeLimits[limitKey];
      if (!lim || typeof lim !== "object") return { ok: true };
      const w = Number(dimsCm.width);
      const l = Number(dimsCm.length);
      const h = Number(dimsCm.height);
      if (![w, l, h].every(function (v) { return Number.isFinite(v) && v > 0; })) return { ok: true };

      const sum = w + l + h;
      const maxSide = Math.max(w, l, h);
      const girth = 2 * w + 2 * l + h; // (2×กว้าง + 2×ยาว) + สูง — สูตรของ Parcel
      const issues = [];
      const maxSideCm = Number(lim.maxSideCm);
      const maxSumCm = Number(lim.maxSumCm);
      const maxGirthCm = Number(lim.maxGirthCm);
      if (maxSideCm > 0 && maxSide > maxSideCm + 1e-9) {
        issues.push("ด้านยาวสุด " + trimNum(maxSide) + " ซม. (ไม่เกิน " + trimNum(maxSideCm) + " ซม.)");
      }
      if (maxSumCm > 0 && sum > maxSumCm + 1e-9) {
        issues.push("กว้าง+ยาว+สูง = " + trimNum(sum) + " ซม. (ไม่เกิน " + trimNum(maxSumCm) + " ซม.)");
      }
      if (maxGirthCm > 0 && girth > maxGirthCm + 1e-9) {
        issues.push("(2×กว้าง+2×ยาว)+สูง = " + trimNum(girth) + " ซม. (ไม่เกิน " + trimNum(maxGirthCm) + " ซม.)");
      }
      if (!issues.length) return { ok: true };
      return fail("เกินขนาด " + (lim.label || limitKey) + " — " + issues.join(" · "), "dims");
    }

    /* ------------------------------------------------------------------ *
     * 1) EMS ในประเทศ / eCo-Post  (น้ำหนัก + ปลายทาง + ตัวเลือก)
     * ------------------------------------------------------------------ */
    function calcWeightService(serviceId, params) {
      const p = params || {};
      const svc = S[serviceId];
      const isEms = serviceId === "EMS";
      if (!svc || (serviceId !== "EMS" && serviceId !== "ECOPOST")) {
        throw new Error("Unsupported weight service: " + serviceId);
      }
      const title = isEms ? "EMS ในประเทศ" : "eCo-Post";
      const weightG = normG(p.weightG);
      if (!Number.isFinite(weightG) || weightG <= 0) return fail("กรุณากรอกน้ำหนักให้มากกว่า 0", "weight");
      if (weightG > svc.maxG) {
        return fail("น้ำหนักเกินกำหนดของ " + title + " (สูงสุด " + trimNum(svc.maxG / 1000) + " กก.)", "weight");
      }
      const sizeCheck = checkSize(serviceId, p.dimsCm);
      if (!sizeCheck.ok) return sizeCheck;

      const lines = [];
      const notes = [];

      if (isEms) {
        const f = emsFreight(weightG);
        lines.push(line(f.baseLabel, bahtToSatang(f.baseBaht)));
      } else {
        const b = svc.brackets.find(function (x) { return weightG <= x.maxG; });
        lines.push(line("อัตรา eCo-Post " + rateTierText(b.label), bahtToSatang(b.price)));
      }

      const ctx = surchargeContext(serviceId, p);
      pushSurchargeLines(lines, notes, ctx);

      // บริการตอบรับ AR (EMS = แบบเดียว +12 / eCo-Post = AR ธรรมดา +3 หรือ AR แบบ tracking +8)
      const arRes = buildAr(serviceId, p.arType);
      if (!arRes.ok) return arRes;
      if (arRes.line) lines.push(arRes.line);

      // เก็บเงินปลายทาง (COD) — EMS เท่านั้น (eCo-Post ไม่มี)
      let codInfo = null;
      if (isEms && p.codAmountSatang > 0) {
        const codRes = buildCod(p.codAmountSatang);
        if (!codRes.ok) return codRes;
        codInfo = codRes.cod;
        if (codRes.chargeLine) lines.push(codRes.chargeLine);
      }

      return {
        ok: true,
        serviceId: serviceId,
        title: title,
        totalSatang: sumLines(lines),
        lines: lines,
        notes: notes,
        area: ctx.area,
        fuel: ctx.fuel,
        cod: codInfo,
        ar: arRes.ar,
        meta: { weightG: weightG, weightLabel: formatWeightG(weightG), destGroupId: ctx.destG, destPostcode: ctx.destPostcode }
      };
    }

    /* ------------------------------------------------------------------ *
     * 2) EMS ขนาดใหญ่ — ราคาเดียวกับ EMS ในประเทศ
     *    น้ำหนักที่ใช้คิดเงิน = max(น้ำหนักจริง, น้ำหนักปริมาตร)
     *    น้ำหนักปริมาตร (กก.) = กว้าง × ยาว × สูง (ซม.) ÷ 6000
     * ------------------------------------------------------------------ */
    function calcEMSLarge(params) {
      const p = params || {};
      const svc = S.EMS_LARGE;
      const ems = S.EMS;
      const maxKgText = trimNum(ems.maxG / 1000) + " กก.";

      const actualG = normG(p.weightG);
      if (!Number.isFinite(actualG) || actualG <= 0) return fail("กรุณากรอกน้ำหนักจริงให้มากกว่า 0", "weight");
      if (actualG > ems.maxG) {
        return fail("น้ำหนักจริง " + formatWeightG(actualG) + " เกิน " + maxKgText + " (อัตรา EMS สูงสุด " + maxKgText + ")", "weight");
      }

      const dims = p.dimsCm || {};
      const widthCm = Number(dims.width);
      const lengthCm = Number(dims.length);
      const heightCm = Number(dims.height);
      if (![widthCm, lengthCm, heightCm].every(function (v) { return Number.isFinite(v) && v > 0; })) {
        return fail("กรุณากรอกความกว้าง ความยาว และความสูงให้มากกว่า 0 ซม. (ครบทั้ง 3 ด้าน)", "dims");
      }
      const sizeCheck = checkSize("EMS_LARGE", dims);
      if (!sizeCheck.ok) return sizeCheck;

      // ปริมาตร (ซม.³) ÷ 6000 = กก. → แปลงเป็นกรัมโดยหาร 6 (ปัดเป็นทศนิยม 3 ตำแหน่งเหมือนน้ำหนักทั่วไป)
      const dimG = normG((widthCm * lengthCm * heightCm) / svc.dimDivisor * 1000);
      if (!Number.isFinite(dimG) || dimG <= 0) return fail("ขนาดที่กรอกไม่ถูกต้อง — กรุณาตรวจสอบตัวเลขอีกครั้ง", "dims");

      const chargeableG = Math.max(actualG, dimG);
      const chargedBy = dimG > actualG ? "volumetric" : "actual";
      const dimsText = trimNum(widthCm) + "×" + trimNum(lengthCm) + "×" + trimNum(heightCm);

      if (chargeableG > ems.maxG) {
        if (chargedBy === "volumetric") {
          return fail("น้ำหนักตามขนาด " + formatWeightG(dimG) + " (" + dimsText + " ซม.) เกิน " + maxKgText + " (อัตรา EMS สูงสุด " + maxKgText + ")", "dims");
        }
        return fail("น้ำหนักจริง " + formatWeightG(actualG) + " เกิน " + maxKgText + " (อัตรา EMS สูงสุด " + maxKgText + ")", "weight");
      }

      const f = emsFreight(chargeableG);
      const lines = [line(f.baseLabel, bahtToSatang(f.baseBaht))];
      const notes = [];
      const ctx = surchargeContext("EMS_LARGE", p);
      pushSurchargeLines(lines, notes, ctx);

      let codInfo = null;
      if (p.codAmountSatang > 0) {
        const codRes = buildCod(p.codAmountSatang);
        if (!codRes.ok) return codRes;
        codInfo = codRes.cod;
        if (codRes.chargeLine) lines.push(codRes.chargeLine);
      }

      return {
        ok: true,
        serviceId: "EMS_LARGE",
        title: "EMS ขนาดใหญ่",
        totalSatang: sumLines(lines),
        lines: lines,
        notes: notes,
        area: ctx.area,
        fuel: ctx.fuel,
        cod: codInfo,
        ar: null,
        dim: {
          actualG: actualG,
          dimG: dimG,
          chargeableG: chargeableG,
          chargedBy: chargedBy,
          widthCm: widthCm,
          lengthCm: lengthCm,
          heightCm: heightCm,
          divisor: svc.dimDivisor
        },
        meta: {
          weightG: chargeableG,
          weightLabel: formatWeightG(chargeableG),
          actualG: actualG,
          dimG: dimG,
          chargedBy: chargedBy,
          widthCm: widthCm,
          lengthCm: lengthCm,
          heightCm: heightCm,
          destGroupId: ctx.destG,
          destPostcode: ctx.destPostcode
        }
      };
    }

    /* ------------------------------------------------------------------ *
     * 3) จดหมาย/ของตีพิมพ์ธรรมดา + ไปรษณียบัตร + เอกสารผู้พิการทางสายตา
     * ------------------------------------------------------------------ */
    function calcOrdinaryMail(params) {
      const p = params || {};
      const om = S.ORDINARY_MAIL;
      const mailType = p.mailType;

      if (mailType === "POSTCARD") {
        const qty = Number(p.quantity);
        if (!Number.isInteger(qty) || qty < 1) return fail("กรุณากรอกจำนวนไปรษณียบัตร (อย่างน้อย 1 ใบ)", "quantity");
        if (qty > 100) return fail("จำนวนไปรษณียบัตรต่อบิลต้องไม่เกิน 100 ใบ", "quantity");
        const priceSatang = bahtToSatang(om.postcardPerCardBaht) * qty;
        return {
          ok: true,
          serviceId: "ORDINARY_MAIL",
          title: "ไปรษณียบัตร",
          totalSatang: priceSatang,
          lines: [line("ไปรษณียบัตร × " + qty + " ใบ (ใบละ " + om.postcardPerCardBaht + " บาท)", priceSatang)],
          notes: [],
          area: { applies: false, exempt: false, amountSatang: 0, groupId: null },
          fuel: { applies: false, amountSatang: 0 },
          cod: null,
          ar: null,
          meta: { mailType: mailType, quantity: qty }
        };
      }

      const weightG = normG(p.weightG);
      if (!Number.isFinite(weightG) || weightG <= 0) return fail("กรุณากรอกน้ำหนักให้มากกว่า 0", "weight");

      const titles = {
        ENVELOPE: "จดหมายธรรมดา (ซอง)",
        PACKAGE: "จดหมายธรรมดา (หีบห่อ)",
        PRINTED: "ของตีพิมพ์ธรรมดา",
        BLIND: "เอกสารสำหรับผู้พิการทางสายตา (ฟรี)"
      };
      if (!Object.prototype.hasOwnProperty.call(titles, mailType) || !titles[mailType]) return fail("ไม่รู้จักประเภทสิ่งส่ง", "type");
      const sizeKey = mailType === "ENVELOPE" ? "LETTER_ENVELOPE" : (mailType === "PRINTED" ? "LETTER_PRINTED" : null);
      if (sizeKey) {
        const sizeCheck = checkSize(sizeKey, p.dimsCm);
        if (!sizeCheck.ok) return sizeCheck;
      }

      let priceSatang = 0;
      let lines = [];

      if (mailType === "BLIND") {
        if (weightG > om.blindFreeMaxG) {
          return fail("เอกสารสำหรับผู้พิการทางสายตารับฝากได้ไม่เกิน 7 กก.", "weight");
        }
        lines = [line("ค่าบริการเอกสารสำหรับผู้พิการทางสายตา (ฟรี ถึง 7 กก.)", 0)];
      } else {
        const rate = ordinaryRate(mailType, weightG);
        if (!rate.ok) return fail(rate.error, "weight");
        priceSatang = bahtToSatang(rate.priceBaht);
        const rateName = om.rates[mailType].name;
        lines = [line("ค่า" + rateName + " (" + rate.label + ")", priceSatang)];
      }

      return {
        ok: true,
        serviceId: "ORDINARY_MAIL",
        title: titles[mailType],
        totalSatang: priceSatang,
        lines: lines,
        notes: [],
        area: { applies: false, exempt: false, amountSatang: 0, groupId: null },
        fuel: { applies: false, amountSatang: 0 },
        cod: null,
        ar: null,
        meta: { mailType: mailType, weightG: weightG, weightLabel: formatWeightG(weightG) }
      };
    }

    /* ------------------------------------------------------------------ *
     * 4) จดหมายลงทะเบียนในประเทศ / ของตีพิมพ์ลงทะเบียน
     * ------------------------------------------------------------------ */
    function calcRegisteredMail(params) {
      const p = params || {};
      const reg = S.REGISTERED_MAIL;
      const baseType = p.baseType;
      const titles = {
        ENVELOPE: "จดหมายลงทะเบียน (ซอง)",
        PACKAGE: "จดหมายลงทะเบียน (หีบห่อ)",
        PRINTED: "ของตีพิมพ์ลงทะเบียน"
      };
      const regNames = { ENVELOPE: "ซอง", PACKAGE: "หีบห่อ", PRINTED: "ของตีพิมพ์" };
      if (!Object.prototype.hasOwnProperty.call(titles, baseType) || !titles[baseType]) return fail("กรุณาเลือกประเภทสิ่งส่ง", "baseType");

      const weightG = normG(p.weightG);
      if (!Number.isFinite(weightG) || weightG <= 0) return fail("กรุณากรอกน้ำหนักให้มากกว่า 0", "weight");
      const sizeKey = baseType === "ENVELOPE" ? "LETTER_ENVELOPE" : (baseType === "PRINTED" ? "LETTER_PRINTED" : null);
      if (sizeKey) {
        const sizeCheck = checkSize(sizeKey, p.dimsCm);
        if (!sizeCheck.ok) return sizeCheck;
      }

      const rate = ordinaryRate(baseType, weightG);
      if (!rate.ok) return fail(rate.error, "weight");

      const rateName = S.ORDINARY_MAIL.rates[baseType].name;
      const feeBaht = reg.registrationFeeBaht[baseType];
      const lines = [
        line("ค่า" + rateName + " (" + rate.label + ")", bahtToSatang(rate.priceBaht)),
        line("ค่าลงทะเบียน (" + regNames[baseType] + ")", bahtToSatang(feeBaht))
      ];

      // บริการตอบรับ AR: AR ธรรมดา +3 หรือ AR แบบ tracking +8
      const arRes = buildAr("REGISTERED_MAIL", p.arType);
      if (!arRes.ok) return arRes;
      if (arRes.line) lines.push(arRes.line);

      return {
        ok: true,
        serviceId: "REGISTERED_MAIL",
        title: titles[baseType],
        totalSatang: sumLines(lines),
        lines: lines,
        notes: [],
        area: { applies: false, exempt: false, amountSatang: 0, groupId: null },
        fuel: { applies: false, amountSatang: 0 },
        cod: null,
        ar: arRes.ar,
        meta: { baseType: baseType, weightG: weightG, weightLabel: formatWeightG(weightG) }
      };
    }

    /* ------------------------------------------------------------------ *
     * 5) พัสดุไปรษณีย์ (F3 — สลับกับจดหมายลงทะเบียน 18 ธ.ค. 2569) 1 – 20 กก. — มีเลขติดตามในตัว แบบเดียว
     *    (ไม่มีตัวเลือก "พัสดุลงทะเบียน" / ไม่มีค่าลงทะเบียนเพิ่ม — แก้ไขตามเจ้าของร้าน 18 ธ.ค. 2569)
     * ------------------------------------------------------------------ */
    function calcParcel(params) {
      const p = params || {};
      const svc = S.PARCEL;
      const weightG = normG(p.weightG);
      if (!Number.isFinite(weightG) || weightG <= 0) return fail("กรุณากรอกน้ำหนักให้มากกว่า 0", "weight");
      if (weightG > svc.maxG) return fail("น้ำหนักเกินกำหนดของพัสดุไปรษณีย์ (สูงสุด " + svc.maxG / 1000 + " กก.)", "weight");
      const sizeCheck = checkSize("PARCEL", p.dimsCm);
      if (!sizeCheck.ok) return sizeCheck;

      const billedKg = Math.max(1, Math.ceil(Math.round(weightG * 1000) / MG_PER_KG));
      const baseBaht = svc.firstKgBaht + (billedKg - 1) * svc.perKgBaht;
      const lines = [line("ค่าพัสดุไปรษณีย์ (น้ำหนักปัดขึ้น " + billedKg + " กก.)", bahtToSatang(baseBaht))];

      // บริการตอบรับ AR: AR ธรรมดา +3 หรือ AR แบบ tracking +8
      const arRes = buildAr("PARCEL", p.arType);
      if (!arRes.ok) return arRes;
      if (arRes.line) lines.push(arRes.line);

      return {
        ok: true,
        serviceId: "PARCEL",
        title: "พัสดุไปรษณีย์ (Parcel)",
        totalSatang: sumLines(lines),
        lines: lines,
        notes: [],
        area: { applies: false, exempt: false, amountSatang: 0, groupId: null },
        fuel: { applies: false, amountSatang: 0 },
        cod: null,
        ar: arRes.ar,
        meta: { weightG: weightG, weightLabel: formatWeightG(weightG), billedKg: billedKg }
      };
    }

    /* ------------------------------------------------------------------ *
     * 6) ธนาณัติในประเทศ (ธรรมดา / EMS) และธนาณัติออนไลน์
     * ------------------------------------------------------------------ */
    function calcMoneyOrder(params) {
      const p = params || {};
      const mo = S.MONEY_ORDER;
      const type = p.type;
      const amountBaht = Number(p.amountBaht);

      if (!Number.isInteger(amountBaht) || amountBaht < mo.minBaht || amountBaht > mo.maxBaht) {
        return fail("วงเงินธนาณัติต้องอยู่ระหว่าง 1 – 50,000 บาทต่อฉบับ", "amount");
      }
      const amountSatang = bahtToSatang(amountBaht);

      if (type === "ONLINE") {
        const cfg = mo.online;
        const tier = cfg.tiers.find(function (t) { return amountBaht <= t.maxBaht; });
        if (!tier) return fail("วงเงินธนาณัติต้องอยู่ระหว่าง 1 – 50,000 บาทต่อฉบับ", "amount");
        const withMessage = Boolean(p.withMessage);
        const lines = [
          line("เงินต้นธนาณัติ (โอนให้ผู้รับ)", amountSatang),
          line("ค่าบริการธนาณัติออนไลน์ (รวม VAT แล้ว)", bahtToSatang(tier.feeBaht))
        ];
        if (withMessage) lines.push(line("ค่าฝากข้อความ (ไม่เกิน " + cfg.messageMaxChars + " ตัวอักษร)", bahtToSatang(cfg.messageFeeBaht)));

        return {
          ok: true,
          serviceId: "MONEY_ORDER",
          title: "ธนาณัติออนไลน์",
          totalSatang: sumLines(lines),
          lines: lines,
          notes: ["ผู้รับรายเดียวกันรับได้ไม่เกิน " + cfg.recipientDailyLimitBaht.toLocaleString("en-US") + " บาท/วัน (ระบบยังไม่ตรวจยอดสะสมรายวัน)"],
          area: { applies: false, exempt: false, amountSatang: 0, groupId: null },
          fuel: { applies: false, amountSatang: 0 },
          cod: null,
          ar: null,
          meta: { type: "ONLINE", amountBaht: amountBaht, withMessage: withMessage }
        };
      }

      if (type !== "STANDARD" && type !== "EMS") return fail("กรุณาเลือกประเภทธนาณัติ", "type");

      const cfg = mo.offline;
      const isEms = type === "EMS";
      const excess = Math.max(0, amountBaht - cfg.firstBaht);
      const steps = Math.ceil(excess / cfg.stepBaht);
      const feeBaht = cfg.firstFeeBaht + steps * cfg.stepFeeBaht;
      const feeSatang = bahtToSatang(feeBaht);
      const vatSatang = Math.round((feeSatang * cfg.vatPercent) / 100);

      const envRates = S.ORDINARY_MAIL.rates.ENVELOPE.brackets;
      const envFirst = envRates[0];
      const emsRates = S.EMS.brackets;
      const postageLines = [];
      let letterWeightG = null;

      // เลือกน้ำหนักซองจากตัวเลือกใน config (ตัวแรก = ค่าเริ่มต้น); ส่ง "ช่วงบนสุด" มาเป็นกรัม เช่น 10, 20, 100
      function pickEnvelopeMaxG(options, fallback) {
        const allowed = Array.isArray(options) && options.length ? options : [fallback];
        const chosen = (p.envelopeMaxG === undefined || p.envelopeMaxG === null || p.envelopeMaxG === "")
          ? allowed[0]
          : Number(p.envelopeMaxG);
        if (allowed.indexOf(chosen) === -1) return fail("ตัวเลือกน้ำหนักซองจดหมายไม่ถูกต้อง", "envelopeWeight");
        return { ok: true, maxG: chosen };
      }

      if (isEms) {
        // ธนาณัติ EMS: น้ำหนักซองเลือกได้ตามพิกัด EMS (ค่าเริ่มต้น = พิกัดแรก ไม่เกิน 20 กรัม)
        const pick = pickEnvelopeMaxG(cfg.emsLetterOptionsG, emsRates[0].maxG);
        if (!pick.ok) return pick;
        letterWeightG = pick.maxG;
        const emsBracket = emsRates.find(function (b) { return letterWeightG <= b.maxG; });
        if (!emsBracket) return fail("ไม่พบพิกัดน้ำหนักซอง EMS ในตารางราคา (กรุณาตรวจสอบตารางราคา EMS)", "envelopeWeight");
        const emsPostageLine = line("ค่าส่งซอง EMS (" + emsBracket.label + ")", bahtToSatang(emsBracket.price));
        postageLines.push(emsPostageLine);
        if (cfg.emsIncludeFuel && data.surcharges.fuel.enabled !== false && data.surcharges.fuel.amountBaht > 0) {
          const fuelSatang = bahtToSatang(data.surcharges.fuel.amountBaht);
          // mergeIntoPostage = true → รวมค่าเชื้อเพลิงเข้าบรรทัดค่าส่งซอง EMS (ไม่แสดงบรรทัดแยก)
          if (data.surcharges.fuel.mergeIntoPostage === true) emsPostageLine.amountSatang += fuelSatang;
          else postageLines.push(line(data.surcharges.fuel.label, fuelSatang));
        }
      } else if (cfg.standardIsRegistered) {
        // ธนาณัติธรรมดา = ส่งเป็นจดหมายลงทะเบียน → ค่าจดหมาย + ค่าลงทะเบียน (ซอง)
        // น้ำหนักซองเลือกได้จาก config (ค่าเริ่มต้น = ตัวแรก คือไม่เกิน 10 กรัม)
        const pick = pickEnvelopeMaxG(cfg.standardLetterOptionsG, envFirst.maxG);
        if (!pick.ok) return pick;
        letterWeightG = pick.maxG;
        const letterBracket = envRates.find(function (b) { return letterWeightG <= b.maxG; });
        if (!letterBracket) return fail("ไม่พบพิกัดน้ำหนักซองจดหมายในตารางราคา (กรุณาตรวจสอบตารางราคาจดหมายธรรมดา)", "envelopeWeight");
        const regFee = S.REGISTERED_MAIL.registrationFeeBaht.ENVELOPE;
        postageLines.push(line("ค่าจดหมาย (" + letterBracket.label + ")", bahtToSatang(letterBracket.price)));
        postageLines.push(line("ค่าลงทะเบียน (ซอง)", bahtToSatang(regFee)));
      } else {
        postageLines.push(line("ค่าซองจดหมายธรรมดา (" + envFirst.label + ")", bahtToSatang(envFirst.price)));
      }

      const lines = [
        line("เงินต้นธนาณัติ (โอนให้ผู้รับ)", amountSatang),
        line(
          "ค่าธรรมเนียมธนาณัติ (" + cfg.firstBaht.toLocaleString("en-US") + " แรก " + cfg.firstFeeBaht + " บาท" +
          (steps > 0 ? " + เกิน " + cfg.firstBaht.toLocaleString("en-US") + " ขั้นละ " + cfg.stepFeeBaht + " บาท × " + steps : "") + ")",
          feeSatang
        ),
        line("ภาษีมูลค่าเพิ่ม VAT " + cfg.vatPercent + "% (เฉพาะค่าธรรมเนียม)", vatSatang)
      ].concat(postageLines);

      return {
        ok: true,
        serviceId: "MONEY_ORDER",
        title: isEms ? "ธนาณัติ EMS" : "ธนาณัติธรรมดา",
        totalSatang: sumLines(lines),
        lines: lines,
        notes: [],
        area: { applies: false, exempt: false, amountSatang: 0, groupId: null },
        fuel: { applies: false, amountSatang: 0 },
        cod: null,
        ar: null,
        meta: {
          type: type,
          amountBaht: amountBaht,
          steps: steps,
          feeBeforeVatSatang: feeSatang,
          vatSatang: vatSatang,
          envelopeMaxG: letterWeightG,
          postageSatang: sumLines(postageLines),
          serviceFeeSatang: feeSatang + vatSatang + sumLines(postageLines)
        }
      };
    }

    /* ------------------------------------------------------------------ *
     * 7) เปรียบเทียบราคา 8 บริการ ตามน้ำหนัก (+ ปลายทาง + ขนาด EMS ขนาดใหญ่ ถ้ามี)
     *    row.status: "ok" = คิดราคาได้ | "na" = เกินกำหนด/คิดไม่ได้ | "need-dims" = รอกรอกขนาด EMS ขนาดใหญ่
     * ------------------------------------------------------------------ */
    function compare(params) {
      const p = params || {};
      const weightG = normG(p.weightG);
      if (!Number.isFinite(weightG) || weightG <= 0) return fail("กรุณากรอกน้ำหนักให้มากกว่า 0", "weight");

      // ขนาดพัสดุสำหรับ EMS ขนาดใหญ่ (ไม่บังคับ): ต้องครบ 3 ด้าน > 0 ซม. จึงจะคิดราคาแถวนี้
      let dims = null;
      if (p.dimsCm !== null && p.dimsCm !== undefined) {
        const w = Number(p.dimsCm.width);
        const l = Number(p.dimsCm.length);
        const h = Number(p.dimsCm.height);
        if ([w, l, h].every(function (v) { return Number.isFinite(v) && v > 0; })) {
          dims = { width: w, length: l, height: h };
        }
      }
      const dimsIncomplete = dims === null && (p.dimsIncomplete === true || (p.dimsCm !== null && p.dimsCm !== undefined));

      const ctx = { weightG: weightG, dimsCm: dims, destGroupId: p.destGroupId, destPostcode: p.destPostcode, originGroupId: p.originGroupId };
      const defs = [
        { key: "EMS", name: "EMS ในประเทศ", run: function () { return calcWeightService("EMS", ctx); } },
        { key: "EMS_LARGE", name: "EMS ขนาดใหญ่", emsLarge: true },
        { key: "ECOPOST", name: "eCo-Post", run: function () { return calcWeightService("ECOPOST", ctx); } },
        { key: "REGISTERED_MAIL", name: "จดหมายลงทะเบียนในประเทศ", run: function () { return calcRegisteredMail({ baseType: "ENVELOPE", weightG: weightG, dimsCm: dims }); } },
        { key: "PRINTED_REGISTERED", name: "ของตีพิมพ์ลงทะเบียน", run: function () { return calcRegisteredMail({ baseType: "PRINTED", weightG: weightG, dimsCm: dims }); } },
        { key: "PARCEL", name: "Parcel (พัสดุไปรษณีย์)", run: function () { return calcParcel({ weightG: weightG, dimsCm: dims }); } },
        { key: "ORDINARY", name: "จดหมายธรรมดา (ซอง)", run: function () { return calcOrdinaryMail({ mailType: "ENVELOPE", weightG: weightG, dimsCm: dims }); } },
        { key: "PRINTED", name: "ของตีพิมพ์ธรรมดา", run: function () { return calcOrdinaryMail({ mailType: "PRINTED", weightG: weightG, dimsCm: dims }); } }
      ];

      const rows = defs.map(function (d) {
        if (d.emsLarge) {
          if (!dims) {
            return {
              key: d.key,
              name: d.name,
              status: "need-dims",
              totalSatang: null,
              field: "dims",
              note: dimsIncomplete
                ? "กรอกขนาด กว้าง×ยาว×สูง ให้ครบ 3 ด้าน (ซม.)"
                : "ใส่ขนาด ก×ย×ส (ซม.) เพื่อคิดราคา"
            };
          }
          const q = calcEMSLarge({ weightG: weightG, dimsCm: dims, destGroupId: p.destGroupId, destPostcode: p.destPostcode, originGroupId: p.originGroupId });
          if (!q.ok) return { key: d.key, name: d.name, status: "na", totalSatang: null, field: q.field || null, note: q.error };
          const extras = [];
          if (q.fuel.applies) extras.push("เชื้อเพลิง +" + q.fuel.amountSatang / 100);
          if (q.area.applies) extras.push("พื้นที่พิเศษ +" + q.area.amountSatang / 100);
          const basis = "ใช้ " + formatWeightG(q.dim.chargeableG) + (q.dim.chargedBy === "volumetric" ? " (ตามขนาด)" : " (ตามน้ำหนักจริง)");
          return {
            key: d.key,
            name: d.name,
            status: "ok",
            totalSatang: q.totalSatang,
            field: null,
            note: (extras.length ? "รวม" + extras.join(" · ") + " · " : "") + basis,
            quote: q
          };
        }
        const q = d.run();
        if (!q.ok) return { key: d.key, name: d.name, status: "na", totalSatang: null, field: q.field || null, note: q.error };
        const extras = [];
        if (q.fuel && q.fuel.applies) extras.push("เชื้อเพลิง +" + q.fuel.amountSatang / 100);
        if (q.area && q.area.applies) extras.push("พื้นที่พิเศษ +" + q.area.amountSatang / 100);
        return {
          key: d.key,
          name: d.name,
          status: "ok",
          totalSatang: q.totalSatang,
          field: null,
          note: extras.length ? "รวม" + extras.join(" · ") : "ราคาปกติ",
          quote: q
        };
      });

      if (!rows.some(function (r) { return r.status === "ok"; })) {
        const dimsOnly = dims && rows.every(function (r) { return r.status === "na" && r.field === "dims"; });
        if (dimsOnly) return fail("ไม่มีบริการที่รองรับขนาดพัสดุนี้ (" + trimNum(dims.width) + "×" + trimNum(dims.length) + "×" + trimNum(dims.height) + " ซม.)", "dims");
        return fail("ไม่พบบริการที่รองรับน้ำหนักนี้ (บริการพื้นฐานสูงสุด 30 กก.)", "weight");
      }

      let cheapestKey = null;
      let maxTotalSatang = 0;
      rows.forEach(function (r) {
        if (r.status !== "ok") return;
        if (maxTotalSatang < r.totalSatang) maxTotalSatang = r.totalSatang;
        if (cheapestKey === null) { cheapestKey = r.key; return; }
        const cur = rows.find(function (x) { return x.key === cheapestKey; });
        if (r.totalSatang < cur.totalSatang) cheapestKey = r.key;
      });

      return {
        ok: true,
        weightG: weightG,
        weightLabel: formatWeightG(weightG),
        dimsUsed: dims,
        rows: rows,
        cheapestKey: cheapestKey,
        maxTotalSatang: maxTotalSatang
      };
    }

    /* ------------------------------------------------------------------ *
     * ตัวช่วยสำหรับหน้าจอชำระเงิน: ปุ่มจำนวนเงินที่รับมา
     * คืนค่ารายการสตางค์: [พอดี, ปัดขึ้น 20, 50, 100, 500, 1,000] (ไม่เกิน 5 ปุ่ม)
     * ------------------------------------------------------------------ */
    function cashSuggestions(remainingSatang) {
      const remaining = Math.max(0, Math.round(remainingSatang));
      if (remaining <= 0) return [];
      const list = [remaining];
      [20, 50, 100, 500, 1000].forEach(function (denomBaht) {
        if (list.length >= 5) return;
        const unit = denomBaht * 100;
        const up = Math.ceil(remaining / unit) * unit;
        if (up > remaining && list.indexOf(up) === -1) list.push(up);
      });
      return list;
    }

    return {
      getArea: getArea,
      areaAmount: areaAmount,
      getGroupName: getGroupName,
      resolveOriginGroup: resolveOriginGroup,
      describeOrigin: describeOrigin,
      ordinaryRate: ordinaryRate,
      calcWeightService: calcWeightService,
      calcEMSLarge: calcEMSLarge,
      calcOrdinaryMail: calcOrdinaryMail,
      calcRegisteredMail: calcRegisteredMail,
      calcParcel: calcParcel,
      calcMoneyOrder: calcMoneyOrder,
      compare: compare,
      cashSuggestions: cashSuggestions
    };
  }

  return {
    createPricing: createPricing,
    formatBaht: formatBaht,
    formatWeightG: formatWeightG
  };
});
