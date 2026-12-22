/* ============================================================================
 * CA POST — Master Data (Prototype v0.1)
 * ----------------------------------------------------------------------------
 * ไฟล์นี้เป็น "แหล่งข้อมูลราคาและเงื่อนไขเดียว" ของระบบ (Single Source of Truth)
 * เมื่อไปรษณีย์ไทยประกาศปรับราคา/เงื่อนไข -> แก้ที่ไฟล์นี้เท่านั้น แล้วรันเทสต์
 *   node --test tests/
 *
 * โครงสร้างการคิดเงิน:  อัตราฐาน (Base Rate) + ค่าธรรมเนียมผันแปร (Surcharges)
 *                       + บริการเสริม (Add-ons)
 *
 * ที่มาของข้อมูล:
 *  - ข้อมูล_POS_ไปรษณีย์ไทย.docx            (อัตรา EMS, eCo-Post, พัสดุ, ธนาณัติ, COD)
 *  - Thailand_Post_Domestic_Rate_Table...docx (จดหมาย/ของตีพิมพ์ ปี 2568)
 *  - รายชื่อพื้นที่พิเศษ...(+20 บาท/ชิ้น).docx (ลว. 10 พ.ย. 2569)
 *
 * จุดที่ยังรอข้อมูล/ต้องยืนยัน ดูรายการที่ spec/OPEN_QUESTIONS.md
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CA_DATA = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  return {
    meta: {
      version: "0.2.1",
      updated: "2026-12-22",
      currency: "THB",
      note: "บางอัตรา/เงื่อนไขยังรอการยืนยันจากเจ้าของร้าน/ไปรษณีย์ไทย"
    },

    /* ------------------------------------------------------------------ *
     * ช่องทางติดต่อผู้พัฒนา / แจ้งปัญหา (ไม่ได้ใช้ในโปรแกรมใบฝากรวม)
     * ---------------------------------------------------------------------------- */
    support: {
      hours: "",
      note: "",
      channels: []
    },

    /* ------------------------------------------------------------------ *
     * ข้อมูลร้านตั้งต้น (ตัวอย่างกลาง ๆ) — ตั้งค่าจริงได้ที่ปุ่ม "ตั้งค่า" ในโปรแกรม
     * ------------------------------------------------------------------ */
    shop: {
      name: "ร้านของฉัน",
      address: "",
      phone: "",
      // ข้อความท้ายใบเสร็จแบบเดิม (ใบเสร็จเก่า / ข้อมูลที่ยังไม่มี receiptFooter ใช้คู่นี้)
      receiptThanks: "ขอบคุณที่ใช้บริการ",
      receiptHours: "เปิดบริการ ทุกวัน ตั้งแต่ 07.30-21.00",
      // ข้อความท้ายใบเสร็จแบบหลายบรรทัด (ตั้งค่าได้ในหน้า Setting → ท้ายใบเสร็จ → เก็บจริงใน settings.receiptFooter)
      // แต่ละบรรทัด: { text, bold, italic, size: "sm" | "md" | "lg" } — เรียงจากบนลงล่าง
      receiptFooter: [
        { text: "ขอบคุณที่ใช้บริการ", bold: true, italic: false, size: "lg" },
        { text: "เปิดบริการ ทุกวัน ตั้งแต่ 07.30-21.00", bold: false, italic: false, size: "sm" }
      ],
      receiptPrefix: "CA",
      // ค่าบริการของร้าน: แยกตามตารางของแต่ละบริการ — ดู shopFee ใน brackets ของ EMS / eCo-Post
      // และ shopFeeTiers ของ Parcel / จดหมายลงทะเบียน / จดหมายธรรมดา · ธนาณัติออนไลน์ใช้ onlineShopFee
      // ต้นทางของร้าน ใช้ตรวจสอบข้อยกเว้น "ต้นทาง-ปลายทางอยู่กลุ่มพื้นที่เดียวกัน"
      // areaGroupId: null = ให้ระบบดูจากรหัสไปรษณีย์ (เฉพาะกลุ่มแบบเต็มรหัส 1–18)
      // ถ้าร้านอยู่ในพื้นที่แบบบางส่วน (กลุ่ม 19–34) ต้องระบุ areaGroupId เอง
      origin: { postcode: "10000", areaGroupId: null }
    },

    /* ------------------------------------------------------------------ *
     * ค่าธรรมเนียมผันแปร (Surcharges)
     * ------------------------------------------------------------------ */
    surcharges: {
      fuel: {
        amountBaht: 3,
        appliesTo: ["EMS", "EMS_LARGE", "ECOPOST"],
        // false = แสดงบรรทัด "ค่าเชื้อเพลิง" แยกในสรุป/ใบเสร็จ (ค่าเริ่มต้น)
        // true = รวมค่าเชื้อเพลิงเข้าบรรทัดค่าบริการไปรษณีย์ (บรรทัดอัตราค่าบริการหลัก) โดยไม่แสดงแยก — ยอดรวมเท่าเดิม
        mergeIntoPostage: false,
        label: "ค่าเชื้อเพลิง (ชั่วคราว)",
        note: "เริ่ม 16 เม.ย. 2569 — เฉพาะ EMS ในประเทศ (รวมขนาดใหญ่) และ eCo-Post"
      },
      specialArea: {
        amountBaht: 20,
        // อัตราเฉพาะกลุ่มพื้นที่ (คีย์ = รหัสกลุ่ม เช่น { "1": 25 } — ไม่ระบุ = ใช้ amountBaht)
        // อัตราเฉพาะรายรหัสไปรษณีย์ เก็บเป็น amountBaht ในรายการ specialAreas.full / partial (ชนะอัตรากลุ่ม)
        // ทั้งสองอย่างแก้ได้ใน Setting → ตารางราคา → พื้นที่พิเศษ
        groupPrices: {},
        appliesTo: ["EMS", "EMS_LARGE", "ECOPOST"],
        exemptSameGroup: true,
        label: "ค่าพื้นที่พิเศษ",
        reference: "ปณท รป.(รฝ.1)/1121 ลว. 10 พ.ย. 2569 — +20 บาท/ชิ้น ทุกน้ำหนัก"
      }
    },

    /* ------------------------------------------------------------------ *
     * บริการเสริม (Add-ons)
     * ------------------------------------------------------------------ */
    addons: {
      /* บริการตอบรับ AR (Advice of Receipt / ใบตอบรับการฝากส่ง)
       *  - EMS: แบบเดียว +12 บาท
       *  - eCo-Post / จดหมายลงทะเบียนในประเทศ / Parcel: 2 แบบ — AR ธรรมดา +3 บาท, AR แบบ tracking +8 บาท
       *  - ไม่มีใน EMS ขนาดใหญ่ (ตามที่เจ้าของร้านระบุเฉพาะ EMS), จดหมายธรรมดา และธนาณัติ
       *  - แก้ราคา/เพิ่มบริการได้ที่ options + services ด้านล่าง (pricing.js อ่านจากที่นี่)
       */
      ar: {
        options: {
          EMS: {
            amountBaht: 12,
            lineLabel: "ค่าบริการตอบรับ AR (EMS)",
            shortLabel: "AR +12",
            uiTitle: "บริการตอบรับ AR",
            uiDesc: "ใบตอบรับการฝากส่ง (Advice of Receipt) สำหรับ EMS"
          },
          STANDARD: {
            amountBaht: 3,
            lineLabel: "ค่าบริการตอบรับ AR ธรรมดา",
            shortLabel: "AR ธรรมดา +3",
            uiTitle: "AR ธรรมดา",
            uiDesc: "ใบตอบรับแบบธรรมดา"
          },
          TRACKING: {
            amountBaht: 8,
            lineLabel: "ค่าบริการตอบรับ AR แบบ tracking",
            shortLabel: "AR แบบ tracking +8",
            uiTitle: "AR แบบ tracking",
            uiDesc: "ใบตอบรับพร้อมเลขติดตาม"
          }
        },
        services: {
          EMS: ["EMS"],
          ECOPOST: ["STANDARD", "TRACKING"],
          REGISTERED_MAIL: ["STANDARD", "TRACKING"],
          PARCEL: ["STANDARD", "TRACKING"]
        }
      }
    },

    /* ------------------------------------------------------------------ *
     * ขนาดสูงสุดที่รับฝากต่อชิ้น (ซม.) — ใช้ตรวจเมื่อกรอกขนาดครบ 3 ด้าน
     *   maxSumCm   = กว้าง + ยาว + สูง
     *   maxSideCm  = ด้านที่ยาวที่สุด
     *   maxGirthCm = (2 × กว้าง + 2 × ยาว) + สูง (เฉพาะ Parcel)
     * ที่มา: ข้อมูล_POS_ไปรษณีย์ไทย.docx + เงื่อนไข EMS ในประเทศ (ปณท)
     *   EMS        : รวม 3 ด้าน ≤ 120 และด้านยาวสุด ≤ 60 (เกินได้เฉพาะ EMS ขนาดใหญ่)
     *   EMS_LARGE  : รวม 3 ด้าน ≤ 240
     *   ECOPOST    : รวม 3 ด้าน ≤ 120 และด้านยาวสุด ≤ 60
     *   PARCEL     : (2กว้าง+2ยาว)+สูง ≤ 300 และด้านยาวสุด ≤ 150
     *   LETTER_*   : ซองจดหมาย/ของตีพิมพ์ รวม 3 ด้าน ≤ 60
     * ------------------------------------------------------------------ */
    sizeLimits: {
      EMS: { label: "EMS ในประเทศ", maxSumCm: 120, maxSideCm: 60 },
      EMS_LARGE: { label: "EMS ขนาดใหญ่", maxSumCm: 240 },
      ECOPOST: { label: "eCo-Post", maxSumCm: 120, maxSideCm: 60 },
      PARCEL: { label: "Parcel", maxGirthCm: 300, maxSideCm: 150 },
      LETTER_ENVELOPE: { label: "จดหมายแบบซอง", maxSumCm: 60 },
      LETTER_PRINTED: { label: "ของตีพิมพ์", maxSumCm: 60 }
    },

    /* ------------------------------------------------------------------ *
     * บริการและอัตราค่าบริการ
     * ------------------------------------------------------------------ */
    services: {
      /* 2.1 EMS ในประเทศ (0 – 30 กก.) — อัตราฐาน (ยังไม่รวมค่าเชื้อเพลิง +3)
       * 41 ขั้นบันไดต่อเนื่องถึง 30 กก. (เกิน 20 กก. เป็นขั้นละ 1 กก.: 20–21 = 330, 21–22 = 340, …, 29–30 = 480)
       * แก้ขั้น/ราคาได้ในหน้า Setting → ตารางราคา (ใช้ตารางเดียวกันกับ EMS ขนาดใหญ่) */
      EMS: {
        id: "EMS",
        maxG: 30000,
        brackets: [
          { maxG: 20, price: 32, shopFee: 10, label: "ไม่เกิน 20 กรัม" },
          { maxG: 100, price: 37, shopFee: 12, label: "เกิน 20–100 กรัม" },
          { maxG: 250, price: 42, shopFee: 15, label: "เกิน 100–250 กรัม" },
          { maxG: 500, price: 52, shopFee: 17, label: "เกิน 250–500 กรัม" },
          { maxG: 1000, price: 67, shopFee: 22, label: "เกิน 500–1,000 กรัม" },
          { maxG: 1500, price: 82, shopFee: 28, label: "เกิน 1.0–1.5 กก." },
          { maxG: 2000, price: 97, shopFee: 33, label: "เกิน 1.5–2.0 กก." },
          { maxG: 2500, price: 100, shopFee: 39, label: "เกิน 2.0–2.5 กก." },
          { maxG: 3000, price: 105, shopFee: 44, label: "เกิน 2.5–3.0 กก." },
          { maxG: 3500, price: 110, shopFee: 51, label: "เกิน 3.0–3.5 กก." },
          { maxG: 5000, price: 120, shopFee: 58, label: "เกิน 3.5–5.0 กก." },
          { maxG: 5500, price: 130, shopFee: 66, label: "เกิน 5.0–5.5 กก." },
          { maxG: 6000, price: 140, shopFee: 73, label: "เกิน 5.5–6.0 กก." },
          { maxG: 6500, price: 150, shopFee: 82, label: "เกิน 6.0–6.5 กก." },
          { maxG: 7000, price: 160, shopFee: 91, label: "เกิน 6.5–7.0 กก." },
          { maxG: 7500, price: 170, shopFee: 100, label: "เกิน 7.0–7.5 กก." },
          { maxG: 8000, price: 180, shopFee: 109, label: "เกิน 7.5–8.0 กก." },
          { maxG: 8500, price: 190, shopFee: 118, label: "เกิน 8.0–8.5 กก." },
          { maxG: 9000, price: 200, shopFee: 127, label: "เกิน 8.5–9.0 กก." },
          { maxG: 9500, price: 210, shopFee: 138, label: "เกิน 9.0–9.5 กก." },
          { maxG: 10000, price: 220, shopFee: 148, label: "เกิน 9.5–10.0 กก." },
          { maxG: 11000, price: 230, shopFee: 159, label: "เกิน 10.0–11.0 กก." },
          { maxG: 12000, price: 240, shopFee: 170, label: "เกิน 11.0–12.0 กก." },
          { maxG: 13000, price: 250, shopFee: 170, label: "เกิน 12.0–13.0 กก." },
          { maxG: 14000, price: 260, shopFee: 170, label: "เกิน 13.0–14.0 กก." },
          { maxG: 15000, price: 270, shopFee: 170, label: "เกิน 14.0–15.0 กก." },
          { maxG: 16000, price: 280, shopFee: 170, label: "เกิน 15.0–16.0 กก." },
          { maxG: 17000, price: 290, shopFee: 170, label: "เกิน 16.0–17.0 กก." },
          { maxG: 18000, price: 300, shopFee: 170, label: "เกิน 17.0–18.0 กก." },
          { maxG: 19000, price: 310, shopFee: 170, label: "เกิน 18.0–19.0 กก." },
          { maxG: 20000, price: 320, shopFee: 170, label: "เกิน 19.0–20.0 กก." },
          // เกิน 20 กก. ถึง 30 กก.: คิดขั้นละ 1 กก. (ปัดขึ้น) — แสดงเป็นขั้นบันไดปกติในตารางเดียวกัน
          //   (ขั้นที่ 1–4 = +10 บาท/ขั้น, ขั้นที่ 5–10 = +20 บาท/ขั้น; แก้ขั้น/ราคาได้ในหน้า Setting)
          { maxG: 21000, price: 330, shopFee: 170, label: "เกิน 20–21 กก." },
          { maxG: 22000, price: 340, shopFee: 170, label: "เกิน 21–22 กก." },
          { maxG: 23000, price: 350, shopFee: 170, label: "เกิน 22–23 กก." },
          { maxG: 24000, price: 360, shopFee: 170, label: "เกิน 23–24 กก." },
          { maxG: 25000, price: 380, shopFee: 170, label: "เกิน 24–25 กก." },
          { maxG: 26000, price: 400, shopFee: 170, label: "เกิน 25–26 กก." },
          { maxG: 27000, price: 420, shopFee: 170, label: "เกิน 26–27 กก." },
          { maxG: 28000, price: 440, shopFee: 170, label: "เกิน 27–28 กก." },
          { maxG: 29000, price: 460, shopFee: 170, label: "เกิน 28–29 กก." },
          { maxG: 30000, price: 480, shopFee: 170, label: "เกิน 29–30 กก." }
        ],
        cod: { enabled: true, maxBaht: 30000, feePercent: 3, feeMode: "deduct_from_payout" }
        // feeMode: "deduct_from_payout" = หักจากยอดโอนคืนผู้ฝากส่ง (ไม่บวกในบิล)
        //          "charge_now"         = เรียกเก็บจากผู้ฝากส่งหน้าเคาน์เตอร์ (บวกในบิล)
      },

      /* EMS ขนาดใหญ่ — ใช้ตารางราคาเดียวกับ EMS ในประเทศ
       * แต่คิดน้ำหนักปริมาตร = กว้าง × ยาว × สูง (ซม.) ÷ 6000 (กก.)
       * แล้วใช้น้ำหนักที่มากกว่าระหว่าง "น้ำหนักจริง" กับ "น้ำหนักปริมาตร" เป็นน้ำหนักคิดเงิน
       * ราคาสูงสุดจึงเป็นไปตามตาราง EMS (30 กก.) */
      EMS_LARGE: {
        id: "EMS_LARGE",
        usesEmsRates: true,
        dimDivisor: 6000, // น้ำหนักปริมาตร (กก.) = กว้าง(ซม.) × ยาว(ซม.) × สูง(ซม.) ÷ 6000
        maxG: 30000,      // น้ำหนักคิดเงินสูงสุด (ใช้เพดานเดียวกับ EMS)
        note: "ใช้ตารางราคา EMS ในประเทศ + คิดน้ำหนักปริมาตร (ก×ย×ส ÷ 6000) โดยเลือกค่าที่มากกว่าน้ำหนักจริง"
      },

      /* 2.2 eCo-Post (0 – 10 กก.) — อัตราฐาน + ค่าบริการของร้านต่อขั้น
       * แก้ขั้น/ราคา/ค่าบริการร้านได้ในหน้า Setting → ตารางราคา */
      ECOPOST: {
        id: "ECOPOST",
        maxG: 10000,
        brackets: [
          { maxG: 20, price: 20, shopFee: 6, label: "ไม่เกิน 20 กรัม" },
          { maxG: 100, price: 22, shopFee: 7, label: "เกิน 20–100 กรัม" },
          { maxG: 250, price: 26, shopFee: 8, label: "เกิน 100–250 กรัม" },
          { maxG: 500, price: 30, shopFee: 9, label: "เกิน 250–500 กรัม" },
          { maxG: 1000, price: 40, shopFee: 12, label: "เกิน 500–1,000 กรัม" },
          { maxG: 1500, price: 60, shopFee: 18, label: "เกิน 1–1.5 กก." },
          { maxG: 2000, price: 60, shopFee: 20, label: "เกิน 1.5–2 กก." },
          { maxG: 3000, price: 80, shopFee: 25, label: "เกิน 2–3 กก." },
          { maxG: 4000, price: 80, shopFee: 30, label: "เกิน 3–4 กก." },
          { maxG: 6000, price: 160, shopFee: 40, label: "เกิน 4–6 กก." },
          { maxG: 10000, price: 160, shopFee: 50, label: "เกิน 6–10 กก." }
        ]
      },

      /* 2.3 ไปรษณีย์พื้นฐาน ปี 2568 (ไม่มีค่าเชื้อเพลิง) */
      ORDINARY_MAIL: {
        id: "ORDINARY_MAIL",
        maxPrintedG: 30000, // สมมติฐานเพื่อความปลอดภัยของระบบ (เอกสารไม่ระบุเพดาน)
        rates: {
          ENVELOPE: {
            name: "จดหมายแบบซอง",
            maxG: 2000,
            brackets: [
              { maxG: 10, price: 5, label: "ไม่เกิน 10 กรัม" },
              { maxG: 20, price: 6, label: "เกิน 10–20 กรัม" },
              { maxG: 100, price: 11, label: "เกิน 20–100 กรัม" },
              { maxG: 250, price: 17, label: "เกิน 100–250 กรัม" },
              { maxG: 500, price: 23, label: "เกิน 250–500 กรัม" },
              { maxG: 1000, price: 40, label: "เกิน 500–1,000 กรัม" },
              { maxG: 2000, price: 62, label: "เกิน 1,000–2,000 กรัม" }
            ]
          },
          PACKAGE: {
            name: "จดหมายแบบหีบห่อ",
            maxG: 2000,
            brackets: [
              { maxG: 500, price: 34, label: "ไม่เกิน 500 กรัม" },
              { maxG: 1000, price: 45, label: "เกิน 500–1,000 กรัม" },
              { maxG: 2000, price: 62, label: "เกิน 1,000–2,000 กรัม" }
            ]
          },
          PRINTED: {
            name: "ของตีพิมพ์",
            baseMaxG: 2000,
            brackets: [
              { maxG: 50, price: 4, label: "ไม่เกิน 50 กรัม" },
              { maxG: 100, price: 5, label: "เกิน 50–100 กรัม" },
              { maxG: 250, price: 8, label: "เกิน 100–250 กรัม" },
              { maxG: 500, price: 11, label: "เกิน 250–500 กรัม" },
              { maxG: 1000, price: 17, label: "เกิน 500–1,000 กรัม" },
              { maxG: 2000, price: 33, label: "เกิน 1,000–2,000 กรัม" }
            ],
            overBasePerKgBaht: 16, // เกิน 2,000 กรัม: +16 บาท ต่อทุก 1,000 กรัม (ปัดขึ้น)
            overBaseStepG: 1000
          }
        },
        postcardPerCardBaht: 3,
        blindFreeMaxG: 7000, // เอกสารสำหรับผู้พิการทางสายตา ฟรี ถึง 7 กก.
        // ค่าบริการของร้าน (ชุดเดียว ใช้ทั้ง ซอง/หีบห่อ/ของตีพิมพ์) — ตามน้ำหนัก
        shopFeeTiers: [
          { maxG: 10, shopFee: 5 }, { maxG: 20, shopFee: 5 }, { maxG: 50, shopFee: 5 }, { maxG: 100, shopFee: 5 },
          { maxG: 250, shopFee: 10 }, { maxG: 500, shopFee: 10 }, { maxG: 1000, shopFee: 15 }, { maxG: 2000, shopFee: 20 },
          { maxG: 3000, shopFee: 20 }, { maxG: 5000, shopFee: 20 }, { maxG: 10000, shopFee: 20 }, { maxG: 20000, shopFee: 20 },
          { maxG: 30000, shopFee: 20 }
        ]
      },

      /* จดหมายลงทะเบียนในประเทศ (F4 — สลับกับ Parcel 18 ธ.ค. 2569) = อัตราจดหมาย/ของตีพิมพ์ + ค่าลงทะเบียน */
      REGISTERED_MAIL: {
        id: "REGISTERED_MAIL",
        // ราคาเอกสารระบุ "เดิม +13 (ซอง) / +15 (กล่อง)" — รอยืนยันอัตราปัจจุบัน
        registrationFeeBaht: { ENVELOPE: 13, PACKAGE: 15, PRINTED: 15 },
        // ค่าบริการของร้าน (ชุดเดียว ใช้ทั้ง 3 ประเภทย่อย) — ตามน้ำหนัก
        shopFeeTiers: [
          { maxG: 10, shopFee: 5 }, { maxG: 20, shopFee: 5 }, { maxG: 50, shopFee: 5 }, { maxG: 100, shopFee: 5 },
          { maxG: 250, shopFee: 10 }, { maxG: 500, shopFee: 10 }, { maxG: 1000, shopFee: 15 }, { maxG: 2000, shopFee: 20 },
          { maxG: 3000, shopFee: 20 }, { maxG: 5000, shopFee: 20 }, { maxG: 10000, shopFee: 20 }, { maxG: 20000, shopFee: 20 },
          { maxG: 30000, shopFee: 20 }
        ]
      },

      /* พัสดุไปรษณีย์ (F3 — สลับกับจดหมายลงทะเบียน 18 ธ.ค. 2569) 1 – 20 กก. — มีเลขติดตามในตัว แบบเดียว
       * (แก้ไขตามเจ้าของร้าน 18 ธ.ค. 2569: ไม่มีตัวเลือก "พัสดุลงทะเบียน" / ไม่มีค่าลงทะเบียน +8 แล้ว) */
      PARCEL: {
        id: "PARCEL",
        minG: 1,
        maxG: 20000,
        firstKgBaht: 25,
        perKgBaht: 20,
        // ค่าบริการของร้านตามน้ำหนัก (ของ Parcel เท่านั้น) — เกินแถวสุดท้ายใช้ค่าของแถวสุดท้าย
        shopFeeTiers: [
          { maxG: 1000, shopFee: 10 }, { maxG: 2000, shopFee: 12 }, { maxG: 3000, shopFee: 15 }, { maxG: 4000, shopFee: 20 },
          { maxG: 5000, shopFee: 25 }, { maxG: 6000, shopFee: 25 }, { maxG: 7000, shopFee: 28 }, { maxG: 8000, shopFee: 32 },
          { maxG: 9000, shopFee: 36 }, { maxG: 10000, shopFee: 40 }, { maxG: 11000, shopFee: 44 }, { maxG: 12000, shopFee: 48 },
          { maxG: 13000, shopFee: 52 }, { maxG: 14000, shopFee: 56 }, { maxG: 15000, shopFee: 60 }, { maxG: 16000, shopFee: 64 },
          { maxG: 17000, shopFee: 68 }, { maxG: 18000, shopFee: 72 }, { maxG: 19000, shopFee: 76 }, { maxG: 20000, shopFee: 80 }
        ]
      },

      /* ธนาณัติในประเทศ / ออนไลน์ */
      MONEY_ORDER: {
        id: "MONEY_ORDER",
        minBaht: 1,
        maxBaht: 50000,
        // ค่าบริการของร้านสำหรับธนาณัติออนไลน์ (เหมาจ่ายต่อรายการ — ไม่อิงน้ำหนัก/ตารางบริการ)
        onlineShopFee: 20,
        offline: {
          firstBaht: 1000,
          firstFeeBaht: 10,
          stepBaht: 1000,
          stepFeeBaht: 2,
          vatPercent: 7,
          // ธนาณัติธรรมดา (ปัจจุบันส่งเป็น "จดหมายลงทะเบียน" ไม่ใช่จดหมายธรรมดา)
          // true = คิดค่าส่งซองเป็น ค่าจดหมาย (ซอง ≤10 ก.) + ค่าลงทะเบียน (ซอง) จากตาราง REGISTERED_MAIL
          standardIsRegistered: true,
          // ตัวเลือกน้ำหนักซองจดหมายของธนาณัติธรรมดา (กรัม): ตัวแรกคือค่าเริ่มต้น
          // 10 = "ไม่เกิน 10 กรัม" (ค่าจดหมาย 5 บาท), 20 = "เกิน 10–20 กรัม" (6 บาท), 100 = "เกิน 20–100 กรัม" (11 บาท)
          standardLetterOptionsG: [10, 20, 100],
          // ตัวเลือกน้ำหนักซองของธนาณัติ EMS (กรัม): ตัวแรกคือค่าเริ่มต้น
          // 20 = "ไม่เกิน 20 กรัม" (EMS 32 บาท), 100 = "เกิน 20–100 กรัม" (EMS 37 บาท)
          emsLetterOptionsG: [20, 100],
          emsIncludeFuel: true
        },
        online: {
          tiers: [
            { maxBaht: 10000, feeBaht: 50 },
            { maxBaht: 20000, feeBaht: 60 },
            { maxBaht: 30000, feeBaht: 70 },
            { maxBaht: 40000, feeBaht: 80 },
            { maxBaht: 50000, feeBaht: 90 }
          ],
          recipientDailyLimitBaht: 100000,
          messageFeeBaht: 10,
          messageMaxChars: 100
        }
      }
    },

    /* ------------------------------------------------------------------ *
     * พื้นที่พิเศษ +20 บาท/ชิ้น (เอกสาร ลว. 10 พ.ย. 2569 หน้า 1/4–2/4)
     *  - full    = กลุ่ม 1–18  ตรวจจากรหัสไปรษณีย์ 5 หลักได้ทันที (69 รายการ)
     *  - partial = กลุ่ม 19–34 ต้องยืนยันระดับตำบล/หมู่ที่/ชื่อเกาะ (16 รายการ)
     *  รวม 85 รายการ / 34 กลุ่มพื้นที่
     *  - รายการไม่บังคับ amountBaht = อัตราเฉพาะรหัสไปรษณีย์นั้น (ค่าเริ่มต้น = ใช้ amountBaht ของกลุ่ม/เริ่มต้น)
     *  - ค่าเริ่มต้นในไฟล์นี้เป็นค่าเริ่มต้นของระบบ — ผู้ใช้เพิ่ม/ลบพื้นที่และแก้อัตราได้ใน
     *    Setting → ตารางราคา → พื้นที่พิเศษ (เก็บจริงใน settings.specialArea)
     * ------------------------------------------------------------------ */
    specialAreas: {
      full: [
        // กลุ่ม 1 — พื้นที่ท่องเที่ยวพิเศษ (ภูเก็ต)
        { group: 1, postcode: "83000", office: "ภูเก็ต", province: "ภูเก็ต" },
        { group: 1, postcode: "83100", office: "กะรน", province: "ภูเก็ต" },
        { group: 1, postcode: "83110", office: "ถลาง", province: "ภูเก็ต" },
        { group: 1, postcode: "83120", office: "กะทู้", province: "ภูเก็ต" },
        { group: 1, postcode: "83130", office: "ราไวย์", province: "ภูเก็ต" },
        { group: 1, postcode: "83150", office: "ป่าตอง", province: "ภูเก็ต" },

        // กลุ่ม 2–10 — พื้นที่ห่างไกล
        { group: 2, postcode: "50250", office: "สะเมิง", province: "เชียงใหม่" },
        { group: 2, postcode: "50310", office: "อมก๋อย", province: "เชียงใหม่" },
        { group: 2, postcode: "50350", office: "เวียงแหง", province: "เชียงใหม่" },
        { group: 3, postcode: "55130", office: "ทุ่งช้าง", province: "น่าน" },
        { group: 3, postcode: "55220", office: "บ่อเกลือ", province: "น่าน" },
        { group: 4, postcode: "57170", office: "เวียงป่าเป้า", province: "เชียงราย" },
        { group: 4, postcode: "57180", office: "แม่สรวย", province: "เชียงราย" },
        { group: 4, postcode: "57260", office: "แม่เจดีย์", province: "เชียงราย" },
        { group: 4, postcode: "57310", office: "เวียงแก่น", province: "เชียงราย" },
        { group: 4, postcode: "57340", office: "ขุนตาล", province: "เชียงราย" },
        { group: 5, postcode: "58000", office: "แม่ฮ่องสอน", province: "แม่ฮ่องสอน" },
        { group: 5, postcode: "58110", office: "แม่สะเรียง", province: "แม่ฮ่องสอน" },
        { group: 5, postcode: "58120", office: "แม่ลาน้อย", province: "แม่ฮ่องสอน" },
        { group: 5, postcode: "58130", office: "ปาย", province: "แม่ฮ่องสอน" },
        { group: 5, postcode: "58140", office: "ขุนยวม", province: "แม่ฮ่องสอน" },
        { group: 5, postcode: "58150", office: "ปางมะผ้า", province: "แม่ฮ่องสอน" },
        { group: 6, postcode: "63150", office: "ท่าสองยาง", province: "ตาก" },
        { group: 6, postcode: "63170", office: "อุ้มผาง", province: "ตาก" },
        { group: 7, postcode: "71180", office: "ทองผาภูมิ", province: "กาญจนบุรี" },
        { group: 7, postcode: "71240", office: "สังขละบุรี", province: "กาญจนบุรี" },
        { group: 8, postcode: "94000", office: "ปัตตานี", province: "ปัตตานี" },
        { group: 8, postcode: "94110", office: "สายบุรี", province: "ปัตตานี" },
        { group: 8, postcode: "94120", office: "โคกโพธิ์", province: "ปัตตานี" },
        { group: 8, postcode: "94130", office: "ปะนาเระ", province: "ปัตตานี" },
        { group: 8, postcode: "94140", office: "มายอ", province: "ปัตตานี" },
        { group: 8, postcode: "94150", office: "ยะหริ่ง", province: "ปัตตานี" },
        { group: 8, postcode: "94160", office: "ยะรัง", province: "ปัตตานี" },
        { group: 8, postcode: "94170", office: "หนองจิก", province: "ปัตตานี" },
        { group: 8, postcode: "94180", office: "นาประดู่", province: "ปัตตานี" },
        { group: 8, postcode: "94190", office: "ปาลัส", province: "ปัตตานี" },
        { group: 8, postcode: "94220", office: "ไม้แก่น", province: "ปัตตานี" },
        { group: 8, postcode: "94230", office: "กะพ้อ", province: "ปัตตานี" },
        { group: 9, postcode: "95000", office: "ยะลา", province: "ยะลา" },
        { group: 9, postcode: "95110", office: "เบตง", province: "ยะลา" },
        { group: 9, postcode: "95120", office: "ยะหา", province: "ยะลา" },
        { group: 9, postcode: "95130", office: "บันนังสตา", province: "ยะลา" },
        { group: 9, postcode: "95140", office: "รามัน", province: "ยะลา" },
        { group: 9, postcode: "95150", office: "ธารโต", province: "ยะลา" },
        { group: 9, postcode: "95160", office: "ลำใหม่", province: "ยะลา" },
        { group: 9, postcode: "95170", office: "แม่หวาด", province: "ยะลา" },
        { group: 10, postcode: "96000", office: "นราธิวาส", province: "นราธิวาส" },
        { group: 10, postcode: "96110", office: "ตากใบ", province: "นราธิวาส" },
        { group: 10, postcode: "96120", office: "สุไหงโก-ลก", province: "นราธิวาส" },
        { group: 10, postcode: "96130", office: "ตันหยงมัส", province: "นราธิวาส" },
        { group: 10, postcode: "96140", office: "สุไหงปาดี", province: "นราธิวาส" },
        { group: 10, postcode: "96150", office: "รือเสาะ", province: "นราธิวาส" },
        { group: 10, postcode: "96160", office: "แว้ง", province: "นราธิวาส" },
        { group: 10, postcode: "96170", office: "บาเจาะ", province: "นราธิวาส" },
        { group: 10, postcode: "96180", office: "ยี่งอ", province: "นราธิวาส" },
        { group: 10, postcode: "96190", office: "สุคิริน", province: "นราธิวาส" },
        { group: 10, postcode: "96210", office: "ศรีสาคร", province: "นราธิวาส" },
        { group: 10, postcode: "96220", office: "ดุซงญอ", province: "นราธิวาส" },

        // กลุ่ม 11–18 — พื้นที่เกาะ (ทั้งรหัสไปรษณีย์)
        { group: 11, postcode: "20120", office: "เกาะสีชัง", province: "ชลบุรี" },
        { group: 12, postcode: "23170", office: "เกาะช้าง", province: "ตราด" },
        { group: 13, postcode: "81150", office: "เกาะลันตา", province: "กระบี่" },
        { group: 14, postcode: "81210", office: "เกาะพีพี", province: "กระบี่" },
        { group: 15, postcode: "82160", office: "เกาะยาว", province: "พังงา" },
        { group: 16, postcode: "84140", office: "เกาะสมุย", province: "สุราษฎร์ธานี" },
        { group: 16, postcode: "84310", office: "ละไม", province: "สุราษฎร์ธานี" },
        { group: 16, postcode: "84320", office: "เฉวง", province: "สุราษฎร์ธานี" },
        { group: 16, postcode: "84330", office: "แม่น้ำ", province: "สุราษฎร์ธานี" },
        { group: 17, postcode: "84280", office: "เกาะพะงัน", province: "สุราษฎร์ธานี" },
        { group: 18, postcode: "84360", office: "เกาะเต่า", province: "สุราษฎร์ธานี" }
      ],

      // กลุ่ม 19–34 — พื้นที่เกาะเฉพาะบางส่วนของรหัสไปรษณีย์ (ต้องยืนยันตำบล/หมู่ที่)
      partial: [
        { group: 19, moo: "7", subdistrict: "นาเกลือ", postcode: "20150", office: "บางละมุง", province: "ชลบุรี", island: "เกาะล้าน" },
        { group: 20, moo: "4", subdistrict: "เพ", postcode: "21160", office: "เพ", province: "ระยอง", island: "เกาะเสม็ด" },
        { group: 21, moo: "1–6", subdistrict: "เกาะกูด", postcode: "23000", office: "ตราด", province: "ตราด", island: "เกาะกูด" },
        { group: 22, moo: "1–2", subdistrict: "เกาะหมาก", postcode: "23120", office: "แหลมงอบ", province: "ตราด", island: "เกาะหมาก" },
        { group: 23, moo: "1–7", subdistrict: "เกาะศรีบอยา", postcode: "81130", office: "เหนือคลอง", province: "กระบี่", island: "เกาะศรีบอยา" },
        { group: 24, moo: "1–4", subdistrict: "เกาะปันหยี", postcode: "82000", office: "พังงา", province: "พังงา", island: "เกาะปันหยี" },
        { group: 25, moo: "1", subdistrict: "เกาะพลวย", postcode: "84220", office: "ดอนสัก", province: "สุราษฎร์ธานี", island: "เกาะพลวย" },
        { group: 26, moo: "11", subdistrict: "เกาะนกเภา", postcode: "84220", office: "ดอนสัก", province: "สุราษฎร์ธานี", island: "เกาะนกเภา" },
        { group: 27, moo: "1", subdistrict: "เกาะพยาม", postcode: "85000", office: "ระนอง", province: "ระนอง", island: "เกาะพยาม" },
        { group: 28, moo: "1–6", subdistrict: "เกาะสาหร่าย", postcode: "91000", office: "สตูล", province: "สตูล", island: "เกาะสาหร่าย" },
        { group: 29, moo: "1–3", subdistrict: "ปูยู", postcode: "91000", office: "สตูล", province: "สตูล", island: "ปูยู" },
        { group: 30, moo: "7–8", subdistrict: "เกาะสาหร่าย", postcode: "91110", office: "ละงู", province: "สตูล", island: "เกาะหลีเป๊ะ" },
        { group: 31, moo: "3", subdistrict: "ปากน้ำ", postcode: "91110", office: "ละงู", province: "สตูล", island: "เกาะบุโหลน" },
        { group: 32, moo: "1, 4, 5, 7", subdistrict: "เกาะลิบง", postcode: "92110", office: "กันตัง", province: "ตรัง", island: "เกาะลิบง" },
        { group: 33, moo: "2", subdistrict: "เกาะลิบง", postcode: "92110", office: "กันตัง", province: "ตรัง", island: "เกาะมุกด์" },
        { group: 34, moo: "1–4", subdistrict: "เกาะสุกร", postcode: "92120", office: "ปะเหลียน", province: "ตรัง", island: "เกาะสุกร" }
      ]
    }
  };
});
