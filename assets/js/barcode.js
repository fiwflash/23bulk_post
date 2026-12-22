/* ============================================================================
 * CA POST — ตัวช่วยอ่านบาร์โค้ด/เลขติดตามไปรษณีย์ไทย + กฎการจำแนกบริการ (pure functions)
 * ----------------------------------------------------------------------------
 * อ้างอิง: เอกสาร "รูปแบบบาร์โค้ดและเลขพัสดุไปรษณีย์ไทย (Barcode Patterns) สำหรับระบบ CA POS"
 *   - เลขมาตรฐาน UPU S10 13 หลัก: A2-N9-A2 เช่น EF582568151TH (โปรแกรมรับเฉพาะบริการในประเทศ → ลงท้าย TH)
 *   - ตรวจ Check Digit หลักที่ 11 (Weighted Modulus 11, น้ำหนัก 8 6 4 2 3 5 9 7)
 *   - แปลงแป้นพิมพ์ไทย (Kedmanee) → อังกฤษตัวพิมพ์ใหญ่ รองรับเครื่องยิงบาร์โค้ด USB HID
 *     ที่ยิงขณะเปิดภาษาไทยค้างไว้ (ทั้งระดับปกติและ Shift)
 *   - กฎการจำแนกบริการ (barcodeRules): รูปแบบอักษรนำหน้าแบบอ่านง่าย (ไม่ใช่ regex จริง)
 *     เช่น E · EF · EA-F · ?F · E, X → ปลายทาง "เข้าบริการ" / "ให้เลือกเอง" / "ไม่รับ"
 *     ลำดับความสำคัญ: ตัวอักษรตรงตัว (2) > ช่วงตัวอักษร (1) > ? (0) · คะแนนเท่ากันใช้แถวบนก่อน
 * ทำงานได้ทั้ง browser (window.CABarcode) และ Node (module.exports) โดยไม่แตะ DOM
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CABarcode = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // น้ำหนักคงที่ของ UPU S10 (หลักที่ 3–10 = d1..d8)
  const S10_WEIGHTS = [8, 6, 4, 2, 3, 5, 9, 7];
  const S10_REGEX = /^([A-Z])([A-Z])(\d{8})(\d)TH$/;
  const S10_FORMAT_ERROR = "รูปแบบเลขพัสดุไม่ถูกต้อง (ต้องเป็น 13 หลัก: 2 ตัวอักษร + 9 ตัวเลข ลงท้ายด้วย TH เช่น EF582568151TH)";

  // บริการปลายทางที่กฎเลือกได้ — เฉพาะ 5 บริการในประเทศที่มีช่องเลขติดตาม
  const SCAN_SERVICES = ["EMS", "EMS_LARGE", "ECOPOST", "PARCEL", "REGISTERED_MAIL"];
  const RULE_ACTIONS = ["services", "manual", "reject"];
  const BARCODE_RULES_VERSION = 1;
  const MAX_CUSTOM_RULES = 50;
  const MAX_RULE_NOTE = 120;

  // กฎเริ่มต้น (built-in) — ผู้ใช้แก้เป้าหมาย/ข้อความ/เปิด-ปิด/ย้ายลำดับได้ แต่ลบไม่ได้และล็อก pattern
  // V (ไปรษณีย์รับประกัน) ถูกยกเลิกแล้วจึงไม่อยู่ในตาราง · C = พัสดุระหว่างประเทศ → ไม่รับ (โปรแกรมรับเฉพาะในประเทศ)
  const BUILTIN_RULES = [
    { id: "builtin:E", pattern: "E", action: "services", services: ["EMS", "EMS_LARGE"], enabled: true },
    { id: "builtin:R", pattern: "R", action: "services", services: ["REGISTERED_MAIL"], enabled: true },
    { id: "builtin:O", pattern: "O", action: "services", services: ["ECOPOST"], enabled: true },
    { id: "builtin:P", pattern: "P", action: "services", services: ["PARCEL"], enabled: true },
    { id: "builtin:C", pattern: "C", action: "reject", note: "พัสดุระหว่างประเทศ (International Parcel) — โปรแกรมรับเฉพาะบริการในประเทศ", enabled: true }
  ];

  // Blocklist ขนส่งเอกชนในไทย — อ้างอิงเอกสาร "รูปแบบเลขพัสดุขนส่งเอกชนในไทย (Blocklist & Alert Patterns) สำหรับระบบ CA POS"
  // เรียงจากรูปแบบที่เจาะจงที่สุด → กว้างที่สุด (SPX ก่อน Flash เพราะทั้งคู่ขึ้นต้น TH · ตัวเลข 81/82/83/86 = J&T ก่อนกลุ่มตัวเลขล้วน)
  // ตรวจเฉพาะรหัสที่ไม่ใช่บาร์โค้ดไปรษณีย์ไทย (E/R/O/P + 9 ตัวเลข + TH) — regex เหล่านี้อยู่ภายในโค้ด ผู้ใช้ไม่ต้องพิมพ์ regex เอง
  const MAX_CUSTOM_COURIERS = 30;
  const MAX_COURIER_PREFIX = 12;
  const MAX_COURIER_NAME = 60;
  const COURIER_WHITELIST_REGEX = /^[EROP][A-Z]\d{9}TH$/;
  const COURIER_BLOCKLIST_BUILTIN = [
    {
      code: "SPX",
      name: "Shopee Express (SPX)",
      regex: /^(SPXTH[A-Z0-9]{8,14}|TH\d{12,13}[A-Z]?)$/,
      example: "SPXTH012345678912 / TH012345678912A",
      alertMessage: "ตรวจพบเลขพัสดุของ Shopee Express (SPX) — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "LEX",
      name: "Lazada Express (LEX)",
      regex: /^(LEXTH[A-Z0-9]{8,14}|\d{9}-\d{4})$/,
      example: "LEXTH1234567890 / 352677391-8799",
      alertMessage: "ตรวจพบเลขพัสดุของ Lazada Express (LEX) — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "NINJAVAN",
      name: "Ninja Van",
      regex: /^(NVTH|SHNV)[A-Z0-9]{8,14}$/,
      example: "NVTHAA00012345 / SHNV379696999",
      alertMessage: "ตรวจพบเลขพัสดุของ Ninja Van — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "KEX",
      name: "Kerry / KEX Express",
      regex: /^(KEX|KX|TBK|MNT|AUTO|SHP|SDOF|KERPU|RTSB)[A-Z0-9]{8,14}$/,
      example: "KEX12345678901 / TBK101901611 / KX12345678901",
      alertMessage: "ตรวจพบเลขพัสดุของ Kerry / KEX Express — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "BEST",
      name: "Best Express",
      regex: /^(BEXTH|BEX)\d{10,15}$/,
      example: "BEXTH1234567890 / BEX1234567890",
      alertMessage: "ตรวจพบเลขพัสดุของ Best Express — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "JT",
      name: "J&T Express",
      regex: /^(JTTH[A-Z0-9]{8,14}|JT\d{10,14}|8[1236]\d{10})$/,
      example: "820112345678 / JT1234567890 / JTTH1234567890",
      alertMessage: "ตรวจพบเลขพัสดุของ J&T Express — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "FLASH",
      name: "Flash Express",
      regex: /^(TH(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10,14}|\d{20})$/,
      example: "TH0876G5S6FA77 / TH02036TAUBS5",
      alertMessage: "ตรวจพบเลขพัสดุของ Flash Express — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "TH_PRIVATE_GENERIC",
      name: "ขนส่งเอกชนกลุ่มขึ้นต้น TH (Flash / SPX / LEX / J&T)",
      regex: /^TH[A-Z0-9]{10,16}$/,
      example: "TH123456789012345",
      alertMessage: "ตรวจพบเลขพัสดุที่ขึ้นต้น TH ซึ่งไม่ใช่บาร์โค้ดไปรษณีย์ไทย — อาจเป็น Flash / SPX / LEX / J&T · ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    },
    {
      code: "NUMERIC_PRIVATE_OR_EAN",
      name: "ขนส่งเอกชน (KEX / J&T / Best / Nim / DHL) หรือบาร์โค้ดสินค้า",
      regex: /^\d{10,14}$/,
      example: "1234567890 / 1234567890123",
      alertMessage: "เลข 10–14 หลักนี้ไม่ใช่บาร์โค้ดไปรษณีย์ไทย — อาจเป็นเลขขนส่งเอกชน (KEX / J&T / Best / Nim / DHL) หรือบาร์โค้ดสินค้า · ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
    }
  ];

  // แผนที่ "อักขระบนแป้นพิมพ์ไทย (Kedmanee) → ภาษาอังกฤษ" ตามตำแหน่งปุ่มจริง
  // สร้างจากผังคีย์บอร์ดไทย Kedmanee ของ Windows (ระดับปกติ + Shift) — ตัวอักษรเป็นตัวพิมพ์ใหญ่,
  // ตัวเลขไทย ๐–๙ แปลงเป็นเลขฮินดู-อารบิก 0–9
  const THAI_KEY_TO_EN = {
    "ก": "D", "ข": "-", "ฃ": "\\", "ค": "8", "ฅ": "|", "ฆ": "S", "ง": "'", "จ": "0", "ฉ": "C", "ช": "=",
    "ซ": ":", "ฌ": "G", "ญ": "P", "ฎ": "E", "ฏ": "D", "ฐ": "{", "ฑ": "R", "ฒ": "<", "ณ": "I", "ด": "F",
    "ต": "9", "ถ": "5", "ท": "M", "ธ": "T", "น": "O", "บ": "[", "ป": "X", "ผ": "Z", "ฝ": "/", "พ": "R",
    "ฟ": "A", "ภ": "4", "ม": ",", "ย": "P", "ร": "I", "ฤ": "A", "ฦ": "?", "ว": ";", "ศ": "L", "ษ": "K",
    "ส": "L", "ห": "S", "ฬ": ">", "อ": "V", "ฮ": "V", "ฯ": "O", "ะ": "T", "ั": "Y", "า": "K", "ำ": "E",
    "ิ": "B", "ี": "U", "ึ": "7", "ื": "N", "ุ": "6", "ู": "^", "ฺ": "B", "฿": "&", "เ": "G", "แ": "C",
    "โ": "F", "ใ": ".", "ไ": "W", "ๅ": "1", "ๆ": "Q", "็": "H", "่": "J", "้": "H", "๊": "U", "๋": "J",
    "์": "N", "ํ": "Y", "๐": "0", "๑": "1", "๒": "2", "๓": "3", "๔": "4", "๕": "5", "๖": "6", "๗": "7",
    "๘": "8", "๙": "9",
    // แป้น Kedmanee ปุ่ม 2 และ 3 (ไม่กด Shift) พิมพ์ได้ "/" และ "-" ซึ่งเป็น ASCII — ถ้าไม่แมป ตัวเลข 2/3 จะหายไปจากเลขติดตาม
    // (ใช้เฉพาะในเส้นทางที่มีอักษรไทยปนอยู่ — ข้อความ ASCII ล้วนถูกส่งกลับก่อนถึงตารางนี้ จึงไม่กระทบ "-" / "/" ที่ผู้ใช้พิมพ์เอง)
    "/": "2", "-": "3"
  };

  // แปลงข้อความให้เป็นภาษาอังกฤษตัวพิมพ์ใหญ่:
  //   - อักษรไทย/เลขไทย → อังกฤษ/เลขตามตำแหน่งปุ่ม Kedmanee
  //   - a-z → A-Z, ตัวเลข/ช่องว่าง/อักขระอื่นคงเดิม (ไม่แตะอักขระ ASCII อื่น ๆ เพื่อไม่ให้ '-' '/' '?' ฯลฯ ชนกับปุ่มไทย)
  const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;
  function toEnglishUpper(value) {
    const s = String(value == null ? "" : value);
    // ทางลัด: ข้อความ ASCII ล้วน (บาร์โค้ด/รหัสที่พิมพ์อังกฤษอยู่แล้ว) → ใช้ toUpperCase ทั้งก้อนในครั้งเดียว
    // (ไม่ต้องวนทีละตัวอักษร + ค้น object แป้นไทย — เร็วขึ้นมากสำหรับการ analyze ตารางหลักพันแถว)
    if (!THAI_CHAR_RE.test(s)) return s.toUpperCase();
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const mapped = THAI_KEY_TO_EN[ch];
      out += mapped !== undefined ? mapped : ch.toUpperCase();
    }
    return out;
  }

  // แปลงรหัสปุ่มจริง (KeyboardEvent.code) → อักขระอังกฤษตัวพิมพ์ใหญ่/ตัวเลข/ช่องว่าง/สัญลักษณ์ ASCII
  // ใช้แก้ปัญหาแป้นพิมพ์ไทยค้าง: ปุ่ม E (KeyE) ที่ได้ 'ำ' → 'E', ปุ่ม 5 (Digit5) ที่ได้ 'ถ' → '5'
  function keyToEnglishChar(code) {
    if (!code) return "";
    let m = /^Key([A-Z])$/.exec(code);
    if (m) return m[1];
    m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
    if (m) return m[1];
    switch (code) {
      case "Space": return " ";
      case "Minus": case "NumpadSubtract": return "-";
      case "Equal": return "=";
      case "BracketLeft": return "[";
      case "BracketRight": return "]";
      case "Backslash": return "\\";
      case "Semicolon": return ";";
      case "Quote": return "'";
      case "Comma": return ",";
      case "Period": case "NumpadDecimal": return ".";
      case "Slash": case "NumpadDivide": return "/";
      case "Backquote": return "`";
      case "NumpadAdd": return "+";
      case "NumpadMultiply": return "*";
      default: return "";
    }
  }

  // แปลงอักขระปุ่มจาก KeyboardEvent.key เป็นอักษรละตินตัวพิมพ์ใหญ่ตัวเดียวตามตำแหน่งปุ่มจริง
  //   - อังกฤษ a–z/A–Z → A–Z, ตัวเลข 0–9 → 0–9
  //   - ไทย Kedmanee (ปกติ/Shift) → ปุ่มละตินเดียวกัน เช่น "ฟ" (ปุ่ม A) → "A", "ฤ" (Shift+A) → "A", "ๅ" (ปุ่ม 1) → "1", "๕" → "5"
  // คืน "" ถ้าไม่ใช่อักษร/ตัวเลขตัวเดียว หรือแปลงแล้วไม่อยู่ใน A–Z/0–9
  function keyCharToLatin(key) {
    const s = String(key == null ? "" : key);
    if (s.length !== 1) return ""; // กัน named keys เช่น "Enter", "ArrowDown", "Backspace"
    const mapped = toEnglishUpper(s);
    return /^[A-Z0-9]$/.test(mapped) ? mapped : "";
  }

  // Check Digit หลักที่ 11 (UPU S10 Weighted Modulus 11):
  //   S = Σ(di × wi), r = S mod 11 → r=0 ได้ 5, r=1 ได้ 0, อื่น ๆ ได้ 11 - r
  function s10CheckDigit(serial8) {
    const s = String(serial8 == null ? "" : serial8);
    if (!/^\d{8}$/.test(s)) return null;
    let sum = 0;
    for (let i = 0; i < 8; i++) sum += Number(s[i]) * S10_WEIGHTS[i];
    const r = sum % 11;
    if (r === 0) return 5;
    if (r === 1) return 0;
    return 11 - r;
  }

  // เลขติดตามถัดไปตามมาตรฐาน UPU S10:
  //   - หลักที่ 3–10 (8 หลัก) = Serial Number → เพิ่มขึ้น 1 (รวมการทดหลัก เช่น 00000199 → 00000200)
  //   - หลักที่ 11 = Check Digit → คำนวณใหม่จาก Serial 8 หลักด้วยสูตร Weighted Modulus 11 (ไม่นำ Check Digit เดิมมาบวก)
  //   - หลักที่ 1–2 (Prefix) และ TH คงเดิม
  // ตัวอย่าง: "EI311912015TH" (serial 31191201, check 5) → "EI311912029TH" (serial 31191202, check 9)
  // คืนค่าเป็นรหัส 13 หลักไม่มีช่องว่าง หรือ "" ถ้ารูปแบบไม่ถูกต้องหรือลำดับเต็ม (99999999)
  function nextS10Tracking(rawInput) {
    const code = toEnglishUpper(rawInput).replace(/[^A-Z0-9]/g, "");
    const match = S10_REGEX.exec(code);
    if (!match) return "";
    const serial8 = match[3];
    if (serial8 === "99999999") return "";
    const nextSerial = String(Number(serial8) + 1).padStart(8, "0");
    const check = s10CheckDigit(nextSerial);
    return match[1] + match[2] + nextSerial + String(check) + "TH";
  }

  // จัดรูปแบบเลข 13 หลักเป็นสไตล์ Thailand Post: "EF582568151TH" → "EF 5825 6815 1 TH"
  function formatTrackingCode(code) {
    const c = String(code == null ? "" : code).replace(/\s+/g, "").toUpperCase();
    if (/^[A-Z]{2}\d{9}TH$/.test(c)) {
      return c.slice(0, 2) + " " + c.slice(2, 6) + " " + c.slice(6, 10) + " " + c.slice(10, 11) + " " + c.slice(11, 13);
    }
    return c;
  }

  /* --------------------------------------------------------------------------
   * รูปแบบการจำแนก (pattern) แบบอ่านง่าย — ไม่ใช่ regex จริง
   *   ตัวอักษร A–Z = ตรงตัว · ? = ตัวอักษรใดก็ได้ 1 ตัว · A-F = ช่วงตัวอักษร · , = หรือ
   *   แต่ละท่อนยาวได้ 1–2 ตำแหน่ง (หลักที่ 1–2 ของเลขติดตาม) เช่น E · EF · EA-F · ?F · E, X · ?
   * ------------------------------------------------------------------------ */

  function patternError(message) {
    return { ok: false, error: message };
  }

  function unsupportedPatternCharMessage(ch) {
    if (ch === "*") return "ไม่ต้องใส่ * — พิมพ์ตัวอักษรที่ต้องการตรง ๆ เช่น E (หมายถึงขึ้นต้นด้วย E) หรือใช้ ? แทนตัวอักษรใดก็ได้ 1 ตัว";
    if (ch >= "0" && ch <= "9") return "รูปแบบใช้ตัวอักษร A–Z เท่านั้น (หลักที่ 1–2 ของเลขติดตามเป็นตัวอักษร ไม่ใช่ตัวเลข)";
    return "ไม่รองรับอักขระ \"" + ch + "\" — ใช้ได้เฉพาะ A–Z, ? , - และ , (เช่น E, EF, EA-F, E, X)";
  }

  // แยกท่อนเดียว (ไม่มีจุลภาค) เป็น token: letter / range / any
  function tokenizePatternTerm(term) {
    const tokens = [];
    let i = 0;
    while (i < term.length) {
      const ch = term[i];
      if (ch === "?") {
        tokens.push({ type: "any" });
        i += 1;
        continue;
      }
      if (ch >= "A" && ch <= "Z") {
        if (term[i + 1] === "-") {
          const to = term[i + 2];
          if (!(to >= "A" && to <= "Z")) return { ok: false, error: "ช่วงตัวอักษรต้องเป็น A–Z เช่น A-F หรือ EA-F" };
          if (to < ch) return { ok: false, error: "ช่วงตัวอักษรต้องเรียงจากน้อยไปมาก เช่น A-F (ไม่ใช่ F-A)" };
          if (to === ch) tokens.push({ type: "letter", ch: ch });
          else tokens.push({ type: "range", from: ch, to: to });
          i += 3;
          continue;
        }
        tokens.push({ type: "letter", ch: ch });
        i += 1;
        continue;
      }
      return { ok: false, error: unsupportedPatternCharMessage(ch) };
    }
    return { ok: true, tokens: tokens };
  }

  function tokenCanonical(tok) {
    if (tok.type === "letter") return tok.ch;
    if (tok.type === "range") return tok.from + "-" + tok.to;
    return "?";
  }

  function tokenOfChar(ch) {
    if (ch === "?") return { type: "any" };
    return { type: "letter", ch: ch };
  }

  /**
   * ตรวจ + แปลงรูปแบบการจำแนกให้เป็นรูปแบบมาตรฐาน
   * คืน { ok:true, pattern, terms:[{ tokens, key }] } หรือ { ok:false, error }
   * ตัวอย่าง: "ea-f , x" → { pattern:"EA-F, X" } · "E?" → "E" · "??" → "?" · "A-A" → "A"
   */
  function parseBarcodePattern(rawInput) {
    const up = toEnglishUpper(rawInput == null ? "" : rawInput);
    const trimmed = up.trim();
    if (!trimmed) return patternError("กรุณากรอกรูปแบบ เช่น E, EF หรือ EA-F");
    const parts = trimmed.split(",");
    const terms = [];
    const seenTerms = {};
    const canonicalParts = [];
    for (let p = 0; p < parts.length; p++) {
      const rawTerm = parts[p].replace(/\s+/g, "");
      if (!rawTerm) return patternError("มีจุลภาคเกินหรือช่องว่างระหว่างจุลภาค — ตัวอย่างที่ถูกต้อง: E, X");
      const tokRes = tokenizePatternTerm(rawTerm);
      if (!tokRes.ok) return patternError(tokRes.error);
      let tokens = tokRes.tokens;
      if (!tokens.length) return patternError("กรุณากรอกรูปแบบ เช่น E, EF หรือ EA-F");
      if (tokens.length > 2) return patternError("ระบุได้ไม่เกิน 2 ตัวอักษรนำหน้า (หลักที่ 1–2 ของเลขติดตาม) เช่น E, EF หรือ EA-F");
      // ตัด ? ที่ต่อท้ายออก (ไม่ระบุตำแหน่งถัดไป = ตัวอักษรใดก็ได้อยู่แล้ว) → E? = E · ?? = ?
      while (tokens.length && tokens[tokens.length - 1].type === "any") tokens.pop();
      if (!tokens.length) tokens = [{ type: "any" }];
      const canonTokens = tokens.map(tokenCanonical);
      const key = canonTokens.join("|");
      if (seenTerms[key]) continue;
      seenTerms[key] = true;
      terms.push({ tokens: tokens, key: key });
      canonicalParts.push(canonTokens.join(""));
    }
    if (!terms.length) return patternError("กรุณากรอกรูปแบบ เช่น E, EF หรือ EA-F");
    return { ok: true, pattern: canonicalParts.join(", "), terms: terms };
  }

  // อธิบายท่อนเดียวเป็นภาษาไทย เช่น [E, range A-F] → "EA ถึง EF" · [?] → "ตัวอักษรใดก็ได้"
  function describePatternTerm(term) {
    const t = term.tokens;
    const first = t[0];
    const second = t[1] || null;
    if (!second) {
      if (first.type === "letter") return first.ch;
      if (first.type === "range") return first.from + " ถึง " + first.to;
      return "ตัวอักษรใดก็ได้";
    }
    if (first.type === "letter") {
      if (second.type === "letter") return first.ch + second.ch;
      if (second.type === "range") return first.ch + second.from + " ถึง " + first.ch + second.to;
      return first.ch;
    }
    if (first.type === "range") {
      if (second.type === "letter") return first.from + " ถึง " + first.to + " ตามด้วย " + second.ch;
      if (second.type === "range") return first.from + " ถึง " + first.to + " ตามด้วย " + second.from + " ถึง " + second.to;
      return first.from + " ถึง " + first.to;
    }
    // first = any
    if (second.type === "letter") return "ตัวอักษรใดก็ได้ ตามด้วย " + second.ch;
    if (second.type === "range") return "ตัวอักษรใดก็ได้ ตามด้วย " + second.from + " ถึง " + second.to;
    return "ตัวอักษรใดก็ได้";
  }

  // คำอธิบายภาษาไทยของทั้งรูปแบบ เช่น "EA-F, X" → "ขึ้นต้นด้วย EA ถึง EF หรือ X" (คืน "" ถ้ารูปแบบไม่ถูกต้อง)
  function describeBarcodePattern(pattern) {
    const parsed = parseBarcodePattern(pattern);
    if (!parsed.ok) return "";
    const text = parsed.terms.map(describePatternTerm).join(" หรือ ");
    return "ขึ้นต้นด้วย" + (text.indexOf("ตัวอักษรใดก็ได้") === 0 ? "" : " ") + text;
  }

  // คะแนนความเฉพาะเจาะจงต่อท่อน: ตัวอักษรตรงตัว = 2 · ช่วงตัวอักษร = 1 · ? = 0 (ทั้งรูปแบบใช้ค่ามากสุดของท่อน)
  function specificityOfParsedPattern(parsed) {
    if (!parsed || !parsed.ok) return -1;
    let best = 0;
    parsed.terms.forEach(function (term) {
      let score = 0;
      term.tokens.forEach(function (tok) {
        if (tok.type === "letter") score += 2;
        else if (tok.type === "range") score += 1;
      });
      if (score > best) best = score;
    });
    return best;
  }

  function patternSpecificity(pattern) {
    return specificityOfParsedPattern(parseBarcodePattern(pattern));
  }

  function tokenMatchesChar(tok, ch) {
    if (!tok || tok.type === "any") return true;
    if (tok.type === "letter") return ch === tok.ch;
    return ch >= tok.from && ch <= tok.to;
  }

  function parsedPatternMatches(parsed, first, second) {
    if (!parsed || !parsed.ok) return false;
    return parsed.terms.some(function (term) {
      const t = term.tokens;
      if (!tokenMatchesChar(t[0], first)) return false;
      if (t[1] && !tokenMatchesChar(t[1], second)) return false;
      return true;
    });
  }

  // ทดสอบว่า prefix 2 ตัวอักษร (เช่น "EF") ตรงกับรูปแบบหรือไม่
  function patternMatches(pattern, prefix) {
    const parsed = parseBarcodePattern(pattern);
    if (!parsed.ok) return false;
    const p = String(prefix == null ? "" : toEnglishUpper(prefix)).replace(/[^A-Z]/g, "");
    if (!p) return false;
    return parsedPatternMatches(parsed, p[0], p[1] || "");
  }

  function tokenFirstChar(tok) {
    if (!tok) return "A";
    if (tok.type === "letter") return tok.ch;
    if (tok.type === "range") return tok.from;
    return "A";
  }

  // ตัวอย่าง prefix 2 ตัวอักษรที่ตรงกับแต่ละท่อน (ใช้โชว์ตัวอย่างใต้ช่องกรอกใน Setting)
  function termExamplePrefixes(term) {
    const t = term.tokens;
    const a = t[0];
    const b = t[1] || null;
    if (!b) {
      if (a.type === "letter") return [a.ch + "A"];
      if (a.type === "range") {
        const out = [];
        for (let c = a.from.charCodeAt(0); c <= a.to.charCodeAt(0) && out.length < 3; c++) out.push(String.fromCharCode(c) + "A");
        return out;
      }
      return ["AA"];
    }
    if (a.type === "letter" && b.type === "range") {
      const out = [a.ch + b.from];
      if (b.to !== b.from) out.push(a.ch + b.to);
      return out;
    }
    if (a.type === "range") {
      const out = [a.from + tokenFirstChar(b)];
      if (a.to !== a.from) out.push(a.to + tokenFirstChar(b));
      return out;
    }
    return [tokenFirstChar(a) + tokenFirstChar(b)];
  }

  // ตัวอย่างเลขติดตาม 13 หลักที่ถูกรูปแบบ S10 (serial 12345678 → check digit 5) เช่น "EA123456785TH"
  function patternExamples(pattern, max) {
    const parsed = parseBarcodePattern(pattern);
    if (!parsed.ok) return [];
    const limit = max || 3;
    const out = [];
    const seen = {};
    parsed.terms.forEach(function (term) {
      termExamplePrefixes(term).forEach(function (pf) {
        if (out.length >= limit || seen[pf]) return;
        const prefix2 = (pf + "AA").slice(0, 2).replace(/[^A-Z]/g, "A");
        seen[pf] = true;
        out.push(prefix2 + "12345678" + s10CheckDigit("12345678") + "TH");
      });
    });
    return out.slice(0, limit);
  }

  /* --------------------------------------------------------------------------
   * กฎการจำแนกบริการ (barcodeRules) — built-in + custom
   * ------------------------------------------------------------------------ */

  function cleanRuleNote(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, MAX_RULE_NOTE);
  }

  function normalizeRuleServices(list) {
    const have = {};
    if (Array.isArray(list)) {
      list.forEach(function (svc) {
        if (SCAN_SERVICES.indexOf(svc) !== -1) have[svc] = true;
      });
    }
    return SCAN_SERVICES.filter(function (svc) { return have[svc]; });
  }

  function cloneRule(r) {
    const out = { id: r.id, pattern: r.pattern, action: r.action, enabled: r.enabled !== false };
    if (r.action === "services") out.services = normalizeRuleServices(r.services);
    else out.note = cleanRuleNote(r.note);
    return out;
  }

  function defaultBarcodeRules() {
    return { version: BARCODE_RULES_VERSION, rules: BUILTIN_RULES.map(cloneRule) };
  }

  function buildRule(id, pattern, raw, def) {
    const action = RULE_ACTIONS.indexOf(raw && raw.action) !== -1 ? raw.action : (def ? def.action : "manual");
    const out = { id: id, pattern: pattern, action: action, enabled: !(raw && raw.enabled === false) };
    if (action === "services") {
      if (raw && Array.isArray(raw.services)) out.services = normalizeRuleServices(raw.services);
      else if (def && Array.isArray(def.services)) out.services = def.services.slice();
      else out.services = [];
    } else {
      if (raw && raw.note !== undefined) out.note = cleanRuleNote(raw.note);
      else if (def && def.note) out.note = cleanRuleNote(def.note);
      else out.note = "";
    }
    return out;
  }

  /**
   * ทำความสะอาด/รวมกฎ: built-in ยึด pattern ตามโค้ด (ไม่รับ pattern จากผู้ใช้) + เติม built-in ที่ขาด
   * + ตัด built-in ที่ไม่มีในเวอร์ชันนี้ (เช่น V ที่ยกเลิก) + ตรวจ custom (pattern ต้องผ่าน, ไม่ซ้ำ, ไม่เกิน 50 แถว)
   * คืน { version, rules:[{ id, pattern, action, enabled, services? | note? }] }
   */
  function normalizeBarcodeRules(raw) {
    const rawRules = raw && Array.isArray(raw.rules) ? raw.rules : (Array.isArray(raw) ? raw : []);
    const defById = {};
    BUILTIN_RULES.forEach(function (d) { defById[d.id] = d; });
    const out = [];
    const seenIds = {};
    const patternIndex = {};
    let customCount = 0;

    function addCandidate(rule, isBuiltin) {
      const existingIdx = patternIndex[rule.pattern];
      if (existingIdx !== undefined) {
        // กฎ built-in ชนะ custom ที่ใช้ pattern ซ้ำ (แทนที่ตำแหน่งเดิม) — custom ซ้ำกันเองตัวแรกชนะ
        if (isBuiltin && out[existingIdx].id.indexOf("builtin:") !== 0) out[existingIdx] = rule;
        return false;
      }
      patternIndex[rule.pattern] = out.length;
      out.push(rule);
      return true;
    }

    rawRules.forEach(function (r) {
      if (!r || typeof r !== "object") return;
      const id = String(r.id == null ? "" : r.id).trim();
      const isBuiltin = id.indexOf("builtin:") === 0;
      if (isBuiltin) {
        const def = defById[id];
        if (!def || seenIds[id]) return;
        seenIds[id] = true;
        addCandidate(buildRule(id, def.pattern, r, def), true);
        return;
      }
      if (customCount >= MAX_CUSTOM_RULES) return;
      const parsed = parseBarcodePattern(r.pattern);
      if (!parsed.ok) return;
      if (patternIndex[parsed.pattern] !== undefined) return;
      let rid = id;
      if (!rid || rid.indexOf("builtin:") === 0 || seenIds[rid]) {
        let n = customCount + 1;
        while (seenIds["rule_auto_" + n]) n += 1;
        rid = "rule_auto_" + n;
      }
      const built = buildRule(rid, parsed.pattern, r, null);
      if (addCandidate(built, false)) {
        seenIds[rid] = true;
        customCount += 1;
      }
    });

    // เติม built-in ที่ขาด (เวอร์ชันใหม่เพิ่มกฎใหม่ / ข้อมูลเก่าที่ไม่มีกฎ)
    BUILTIN_RULES.forEach(function (def) {
      if (seenIds[def.id]) return;
      seenIds[def.id] = true;
      addCandidate(cloneRule(def), true);
    });

    return { version: BARCODE_RULES_VERSION, rules: out };
  }

  // เลือกกฎที่ตรงกับรหัส (2 ตัวอักษรนำหน้า) — คะแนนเฉพาะเจาะจงสูงสุดชนะ · เท่ากันใช้แถวบนก่อน · ข้ามกฎที่ปิดใช้
  function findMatchingRule(parsed, normalizedRules) {
    const first = parsed.code ? parsed.code[0] : parsed.first;
    const second = parsed.code ? parsed.code[1] : parsed.second;
    let best = null;
    let bestSpec = -1;
    normalizedRules.rules.forEach(function (rule) {
      if (!rule.enabled) return;
      const pp = parseBarcodePattern(rule.pattern);
      if (!pp.ok || !parsedPatternMatches(pp, first, second)) return;
      const spec = specificityOfParsedPattern(pp);
      if (spec > bestSpec) {
        bestSpec = spec;
        best = rule;
      }
    });
    return best;
  }

  /**
   * ตรวจและแยกข้อมูลบาร์โค้ด/เลขติดตาม (ไม่แก้ state ใด ๆ) — ตรวจเฉพาะรูปแบบ S10 + Check Digit
   * (การจำแนกบริการเป็นหน้าที่ของ routeBarcode(parsed, rules))
   * คืนค่า:
   *   ไม่ผ่านรูปแบบ: { ok:false, code, display, error }
   *   ผ่านรูปแบบ: { ok:true, code, display, first, second, prefix, serial8, checkDigit, expectedCheckDigit, checkDigitValid }
   * หมายเหตุ: Check Digit ไม่ตรงเป็นเพียงคำเตือน (checkDigitValid=false) ไม่บล็อกการเปิดบริการ
   */
  function parseBarcode(rawInput) {
    const display = toEnglishUpper(rawInput).trim().replace(/\s+/g, " ");
    const code = display.replace(/[^A-Z0-9]/g, "");
    const match = S10_REGEX.exec(code);
    if (!match) {
      return { ok: false, code: code, display: display, error: formatBarcodeError(code) };
    }
    const first = match[1];
    const second = match[2];
    const serial8 = match[3];
    const checkDigit = Number(match[4]);
    const expected = s10CheckDigit(serial8);
    return {
      ok: true,
      code: code,
      display: display,
      first: first,
      second: second,
      prefix: first + second,
      serial8: serial8,
      checkDigit: checkDigit,
      expectedCheckDigit: expected,
      checkDigitValid: checkDigit === expected
    };
  }

  // ข้อความ error ที่เป็นมิตรขึ้นตามกรณี (ลงท้ายไม่ใช่ TH / ขึ้นต้นด้วยเลขศูนย์ 0 แทน O)
  function formatBarcodeError(code) {
    const nonThai = /^[A-Z]{2}\d{9}([A-Z]{2})$/.exec(code);
    if (nonThai && nonThai[1] !== "TH") {
      return "ไม่ใช่รหัสไปรษณีย์ไทย (ลงท้าย " + nonThai[1] + " ไม่ใช่ TH) — โปรแกรมรับเฉพาะบริการในประเทศ";
    }
    if (/^0[A-Z]\d{9}TH$/.test(code)) {
      return S10_FORMAT_ERROR + " — หลักที่ 1 ต้องเป็นตัวอักษร: ถ้าหมายถึง eCo-Post ต้องใช้ตัวอักษร O ไม่ใช่เลขศูนย์ 0";
    }
    return S10_FORMAT_ERROR;
  }

  /**
   * เลือกปลายทางจากผล parseBarcode + กฎการจำแนก (barcodeRules)
   * คืนค่า:
   *   { type:"service", svc, rule }                          → เปิดบริการเดียวทันที
   *   { type:"choose", candidates:[...], rule }              → ให้เลือกจากหลายบริการในกฎ
   *   { type:"manual", reason:"rule"|"no-target", rule, note } → กฎสั่งให้เลือกบริการเอง / กฎไม่ได้เลือกบริการ
   *   { type:"manual", reason:"unknown", rule:null }         → ไม่ตรงกฎไหนเลย
   *   { type:"reject", rule, note }                          → กฎ "ไม่รับ" (เช่น C = ระหว่างประเทศ)
   *   { type:"invalid" }                                     → บาร์โค้ดผิดรูปแบบ
   */
  function routeBarcode(parsed, rules) {
    if (!parsed || !parsed.ok) return { type: "invalid" };
    const norm = normalizeBarcodeRules(rules);
    const rule = findMatchingRule(parsed, norm);
    if (!rule) return { type: "manual", reason: "unknown", rule: null };
    if (rule.action === "reject") return { type: "reject", rule: rule, note: rule.note || "" };
    if (rule.action === "manual") return { type: "manual", reason: "rule", rule: rule, note: rule.note || "" };
    const list = normalizeRuleServices(rule.services || []);
    if (!list.length) return { type: "manual", reason: "no-target", rule: rule, note: "" };
    if (list.length === 1) return { type: "service", svc: list[0], rule: rule };
    return { type: "choose", candidates: list, rule: rule };
  }

  /* --------------------------------------------------------------------------
   * Blocklist ขนส่งเอกชน (Alert Patterns) — ตรวจหลังไม่ใช่บาร์โค้ดไปรษณีย์ไทย
   * ------------------------------------------------------------------------ */

  // รายการขนส่งเริ่มต้น (สำหรับ UI Setting — คืนสำเนาอ่านอย่างเดียว)
  function courierBlocklistBuiltins() {
    return COURIER_BLOCKLIST_BUILTIN.map(function (e) {
      return { code: e.code, name: e.name, pattern: e.regex.source, example: e.example, alertMessage: e.alertMessage };
    });
  }

  // ค่าเริ่มต้น: เปิดดักจับทั้ง 9 รูปแบบ + เสียงเตือนเปิด + ไม่มีขนส่งที่เพิ่มเอง
  function defaultCourierBlocklist() {
    const builtin = {};
    COURIER_BLOCKLIST_BUILTIN.forEach(function (e) { builtin[e.code] = true; });
    return { sound: true, builtin: builtin, custom: [] };
  }

  // ทำความสะอาดค่า Blocklist: built-in เปิดเป็นค่าเริ่มต้น (เก็บเฉพาะ code ที่รู้จัก) · custom: name ≤60, prefix A–Z0–9 2–12 ตัว (ไม่ซ้ำ), ≤30 รายการ
  function normalizeCourierBlocklist(raw) {
    const def = defaultCourierBlocklist();
    if (!raw || typeof raw !== "object") return def;
    const out = { sound: raw.sound !== false, builtin: {}, custom: [] };
    COURIER_BLOCKLIST_BUILTIN.forEach(function (e) {
      const v = raw.builtin && typeof raw.builtin === "object" ? raw.builtin[e.code] : undefined;
      out.builtin[e.code] = v !== false;
    });
    const seenPrefix = {};
    const seenId = {};
    const rawCustom = Array.isArray(raw.custom) ? raw.custom : [];
    rawCustom.forEach(function (c) {
      if (!c || typeof c !== "object" || out.custom.length >= MAX_CUSTOM_COURIERS) return;
      const prefix = toEnglishUpper(c.prefix == null ? "" : c.prefix).replace(/[^A-Z0-9]/g, "").slice(0, MAX_COURIER_PREFIX);
      if (prefix.length < 2 || seenPrefix[prefix]) return;
      const name = String(c.name == null ? "" : c.name).replace(/\s+/g, " ").trim().slice(0, MAX_COURIER_NAME);
      if (!name) return;
      let id = String(c.id == null ? "" : c.id).trim();
      if (!id || seenId[id]) {
        let n = out.custom.length + 1;
        while (seenId["courier_" + n]) n += 1;
        id = "courier_" + n;
      }
      seenPrefix[prefix] = true;
      seenId[id] = true;
      out.custom.push({ id: id, name: name, prefix: prefix, enabled: c.enabled !== false });
    });
    return out;
  }

  function normalizeBlocklistCode(rawInput) {
    return toEnglishUpper(rawInput == null ? "" : rawInput).trim().replace(/\s+/g, "");
  }

  /**
   * ตรวจว่าบาร์โค้ดเป็นของขนส่งเอกชนที่ร้านไม่รับหรือไม่ (Blocklist & Alert)
   * - ขึ้นต้นด้วย E/R/O/P + 9 ตัวเลข + ลงท้าย TH = บาร์โค้ดไปรษณีย์ไทย → ไม่บล็อก (carrier "THAILAND_POST")
   * - ตรงกับรูปแบบขนส่งเอกชน (built-in เรียงเฉพาะเจาะจง → กว้าง; เคารพธงเปิด/ปิด) → { blocked:true, name, alertMessage, ... }
   * - ตรงกับขนส่งที่ร้านเพิ่มเอง (ขึ้นต้นด้วย prefix) → { blocked:true, source:"custom", prefix, ... }
   * - ไม่ตรงเลย → { blocked:false, carrier:"UNKNOWN" }
   * หมายเหตุ: คงเครื่องหมาย '-' ไว้ (รูปแบบ Lazada Express เช่น 352677391-8799)
   */
  function checkBlockedCourier(rawInput, blocklist) {
    const code = normalizeBlocklistCode(rawInput);
    if (!code) return { blocked: false, carrier: "EMPTY" };
    if (COURIER_WHITELIST_REGEX.test(code)) {
      return {
        blocked: false,
        carrier: "THAILAND_POST",
        message: "รูปแบบตรงกับไปรษณีย์ไทย (ส่งต่อไปตรวจ Check Digit)"
      };
    }
    const bl = normalizeCourierBlocklist(blocklist);
    for (let i = 0; i < COURIER_BLOCKLIST_BUILTIN.length; i++) {
      const entry = COURIER_BLOCKLIST_BUILTIN[i];
      if (bl.builtin[entry.code] === false) continue;
      if (entry.regex.test(code)) {
        return {
          blocked: true,
          source: "builtin",
          code: entry.code,
          name: entry.name,
          pattern: entry.regex.source,
          barcode: code,
          alertTitle: "ห้ามรับฝากส่ง!",
          alertMessage: entry.alertMessage
        };
      }
    }
    for (let j = 0; j < bl.custom.length; j++) {
      const c = bl.custom[j];
      if (!c.enabled) continue;
      if (code.indexOf(c.prefix) === 0) {
        return {
          blocked: true,
          source: "custom",
          code: c.id,
          name: c.name,
          prefix: c.prefix,
          pattern: "ขึ้นต้นด้วย " + c.prefix,
          barcode: code,
          alertTitle: "ห้ามรับฝากส่ง!",
          alertMessage: "ตรวจพบเลขพัสดุของ " + c.name + " (" + code + ") — ร้านรับเฉพาะไปรษณีย์ไทยเท่านั้น"
        };
      }
    }
    return { blocked: false, carrier: "UNKNOWN" };
  }

  /**
   * คัดกรองบาร์โค้ดแบบครบขั้นตอน (Whitelist-first + Blocklist Alert) — ใช้ทั้งหน้าเลือกบริการและกล่องทดสอบใน Setting
   * คืนค่า:
   *   { status:"blocked", parsed, route:null, blocked:{ name, alertMessage, barcode, ... } } → ห้ามรับฝากส่ง! (ขนส่งเอกชน)
   *   { status:"ok", parsed:{ ok:true, ... }, route:{ type:"service"|"choose"|"manual"|"reject", ... }, blocked:null } → ใช้กฎการจำแนกตามปกติ
   *   { status:"invalid", parsed:{ ok:false, error }, route:null, blocked:null } → รูปแบบไม่ถูกต้อง (ไม่ใช่ทั้งไปรษณีย์ไทยและ Blocklist)
   * ขั้นตอน: (1) ตรวจ S10 + กฎการจำแนกก่อน — ถ้าตรงกฎที่มีอยู่ (รวมกฎที่ร้านเพิ่มเอง เช่น E/R/O/P) = บาร์โค้ดไปรษณีย์ไทย ใช้กฎนั้นทันที
   *          (2) ถ้าไม่ใช่ S10 หรือไม่ตรงกฎใดเลย → ตรวจ Blocklist ขนส่งเอกชน (blocklist)
   *          (3) ไม่ตรงทั้งสองฝั่ง → invalid
   */
  function classifyBarcode(rawInput, rules, blocklist) {
    const parsed = parseBarcode(rawInput);
    if (parsed.ok) {
      const route = routeBarcode(parsed, rules);
      const unknownRule = route.type === "manual" && route.reason === "unknown";
      if (!unknownRule) return { status: "ok", parsed: parsed, route: route, blocked: null };
      const blocked = checkBlockedCourier(rawInput, blocklist);
      if (blocked.blocked) return { status: "blocked", parsed: parsed, route: null, blocked: blocked };
      return { status: "ok", parsed: parsed, route: route, blocked: null };
    }
    const blocked = checkBlockedCourier(rawInput, blocklist);
    if (blocked.blocked) return { status: "blocked", parsed: parsed, route: null, blocked: blocked };
    return { status: "invalid", parsed: parsed, route: null, blocked: null };
  }

  return {
    S10_WEIGHTS: S10_WEIGHTS,
    THAI_KEY_TO_EN: THAI_KEY_TO_EN,
    SCAN_SERVICES: SCAN_SERVICES,
    RULE_ACTIONS: RULE_ACTIONS,
    MAX_CUSTOM_RULES: MAX_CUSTOM_RULES,
    MAX_RULE_NOTE: MAX_RULE_NOTE,
    MAX_CUSTOM_COURIERS: MAX_CUSTOM_COURIERS,
    MAX_COURIER_PREFIX: MAX_COURIER_PREFIX,
    MAX_COURIER_NAME: MAX_COURIER_NAME,
    toEnglishUpper: toEnglishUpper,
    keyCharToLatin: keyCharToLatin,
    keyToEnglishChar: keyToEnglishChar,
    s10CheckDigit: s10CheckDigit,
    nextS10Tracking: nextS10Tracking,
    formatTrackingCode: formatTrackingCode,
    parseBarcodePattern: parseBarcodePattern,
    describeBarcodePattern: describeBarcodePattern,
    patternSpecificity: patternSpecificity,
    patternMatches: patternMatches,
    patternExamples: patternExamples,
    defaultBarcodeRules: defaultBarcodeRules,
    normalizeBarcodeRules: normalizeBarcodeRules,
    parseBarcode: parseBarcode,
    routeBarcode: routeBarcode,
    courierBlocklistBuiltins: courierBlocklistBuiltins,
    defaultCourierBlocklist: defaultCourierBlocklist,
    normalizeCourierBlocklist: normalizeCourierBlocklist,
    checkBlockedCourier: checkBlockedCourier,
    classifyBarcode: classifyBarcode
  };
});
