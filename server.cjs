#!/usr/bin/env node
/* ============================================================================
 * 23BULK POST — Local Data Server (standalone prototype, Node.js built-ins only)
 * ----------------------------------------------------------------------------
 * หน้าที่:
 *   - เสิร์ฟหน้าเว็บ (index.html + assets/) ที่ http://127.0.0.1:<port>
 *   - เก็บข้อมูลลงโฟลเดอร์ data/ ข้างโปรแกรม
 *       data/settings.json     การตั้งค่าร้าน/ต้นทาง/ค่าเชื้อเพลิง/ preset ผู้ฝากส่ง
 *       data/bulk-draft.json    ร่างตารางรายการฝากรวม (กันข้อมูลหายเมื่อปิดหน้าต่าง)
 *       data/meta.json          เวลาสร้าง/อัปเดตล่าสุด
 *   - ไม่มีใบเสร็จ/การชำระเงิน/ประวัติการขาย — โปรแกรมนี้ทำเฉพาะใบฝากรวม
 *
 * รัน:  node server.cjs [--no-open] [--port=8793]
 * env:  BULK_POST_PORT, BULK_POST_DATA_DIR, BULK_POST_NO_OPEN
 * ========================================================================== */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const ROOT = __dirname;
const ASSETS_DIR = path.join(ROOT, "assets");
const DATA_DIR = process.env.BULK_POST_DATA_DIR ? path.resolve(process.env.BULK_POST_DATA_DIR) : path.join(ROOT, "data");
const HOST = "127.0.0.1";
const APP_NAME = "BULK-POST";
const APP_VERSION = "0.1.0";
const API_REV = 1;
const SERVER_CODE_HASH = (function () {
  try { return crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex").slice(0, 16); } catch (err) { return ""; }
})();

const MAX_BODY_BYTES = 3 * 1024 * 1024; // 3 MB
const BULK_DRAFT_MAX_BYTES = 2 * 1024 * 1024;
const BULK_DRAFT_MAX_ROWS = 5000;

function argValue(name) {
  const pref = "--" + name + "=";
  const hit = process.argv.find((a) => a.indexOf(pref) === 0);
  return hit ? hit.slice(pref.length) : null;
}
const PORT = Number(argValue("port") || process.env.BULK_POST_PORT || 8793);
const NO_OPEN = process.argv.includes("--no-open") || process.env.BULK_POST_NO_OPEN === "1";

const P = {
  settings: path.join(DATA_DIR, "settings.json"),
  bulkDraft: path.join(DATA_DIR, "bulk-draft.json"),
  meta: path.join(DATA_DIR, "meta.json")
};

/* ----------------------------------------------------------------------------
 * Helpers
 * -------------------------------------------------------------------------- */

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

// อ่าน JSON พร้อมแยก "ไม่มีไฟล์" ออกจาก "มีไฟล์แต่เสีย" — ไฟล์เสียจะไม่ถูกเขียนทับเงียบ ๆ
function readJsonStatus(file, fallback) {
  let raw;
  try {
    if (!fs.existsSync(file)) return { exists: false, ok: true, value: fallback, error: "" };
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    return { exists: true, ok: false, value: fallback, error: err.message };
  }
  if (!raw.trim()) return { exists: true, ok: false, value: fallback, error: "ไฟล์ว่างเปล่า" };
  try {
    return { exists: true, ok: true, value: JSON.parse(raw), error: "" };
  } catch (err) {
    return { exists: true, ok: false, value: fallback, error: err.message };
  }
}

function readJson(file, fallback) {
  const st = readJsonStatus(file, fallback);
  return st.ok ? st.value : fallback;
}

function writeJsonAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const data = JSON.stringify(obj, null, 2);
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
  const fd = fs.openSync(tmp, "wx");
  let ok = false;
  try {
    fs.writeFileSync(fd, data, "utf8");
    try { fs.fsyncSync(fd); } catch (err) { /* fsync อาจไม่รองรับบนบางไดรฟ์ */ }
    ok = true;
  } finally {
    fs.closeSync(fd);
    if (!ok) { try { fs.unlinkSync(tmp); } catch (err2) { /* noop */ } }
  }
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (err2) { /* noop */ }
    throw err;
  }
}

function touchMeta() {
  const now = new Date().toISOString();
  const prev = readJson(P.meta, null);
  writeJsonAtomic(P.meta, {
    app: APP_NAME,
    version: APP_VERSION,
    schemaVersion: 1,
    createdAt: prev && prev.createdAt ? prev.createdAt : now,
    updatedAt: now
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on("data", function (chunk) {
      if (done) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        done = true;
        reject(httpError(413, "ข้อมูลที่ส่งมามีขนาดใหญ่เกินกำหนด (" + Math.round(MAX_BODY_BYTES / 1024 / 1024) + " MB)"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", function () {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) { resolve({}); return; }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch (err) {
        reject(httpError(400, "ข้อมูล JSON ไม่ถูกต้อง"));
      }
    });
    req.on("error", function (err) {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function isLocalHostHeader(hostHeader) {
  const raw = String(hostHeader || "").trim().toLowerCase();
  if (!raw) return false;
  let host = raw;
  const m = /^\[([^\]]+)\](?::\d+)?$/.exec(raw);
  if (m) host = m[1];
  else if (raw.indexOf(":") !== -1) host = raw.split(":")[0];
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function isLocalOrigin(originHeader) {
  if (originHeader === undefined || originHeader === null || originHeader === "") return true;
  const o = String(originHeader).trim().toLowerCase();
  if (o === "null") return false;
  try {
    const u = new URL(o);
    return (u.protocol === "http:" || u.protocol === "https:") && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1");
  } catch (err) {
    return false;
  }
}

/* ----------------------------------------------------------------------------
 * API
 * -------------------------------------------------------------------------- */

async function handleApi(req, res, pathname) {
  const method = req.method || "GET";

  if (pathname === "/api/health" && method === "GET") {
    return sendJson(res, 200, {
      ok: true, app: APP_NAME, version: APP_VERSION, apiRev: API_REV, codeHash: SERVER_CODE_HASH,
      dataDir: DATA_DIR, time: new Date().toISOString()
    });
  }

  if (pathname === "/api/state" && method === "GET") {
    const readErrors = [];
    const readStateFile = function (key, file) {
      const st = readJsonStatus(file, null);
      if (!st.ok) readErrors.push({ key: key, file: path.basename(file), error: st.error });
      return st.ok ? st.value : null;
    };
    const draft = readJson(P.bulkDraft, null);
    return sendJson(res, 200, {
      ok: true,
      app: APP_NAME,
      version: APP_VERSION,
      apiRev: API_REV,
      dataDir: DATA_DIR,
      settings: readStateFile("settings", P.settings),
      bulkDraft: draft && Array.isArray(draft.rows) ? draft : null,
      readErrors: readErrors
    });
  }

  if (pathname === "/api/settings" && method === "PUT") {
    const body = await readBody(req);
    const settings = body.settings;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw httpError(400, "ข้อมูลการตั้งค่าไม่ถูกต้อง");
    const st = readJsonStatus(P.settings, null);
    if (st.exists && !st.ok) {
      throw httpError(409, "ไฟล์การตั้งค่าเดิม (settings.json) อ่านไม่ได้หรือเสียหาย — ระบบไม่เขียนทับเพื่อป้องกันข้อมูลหาย: " + st.error);
    }
    writeJsonAtomic(P.settings, settings);
    touchMeta();
    return sendJson(res, 200, { ok: true, settings: settings });
  }

  if (pathname === "/api/bulk-draft" && method === "PUT") {
    const body = await readBody(req);
    const raw = body.draft;
    if (raw === null || raw === undefined) {
      try { fs.unlinkSync(P.bulkDraft); } catch (err) { if (err.code !== "ENOENT") throw err; }
      touchMeta();
      return sendJson(res, 200, { ok: true, cleared: true });
    }
    if (typeof raw !== "object" || Array.isArray(raw)) throw httpError(400, "ข้อมูลร่างรายการไม่ถูกต้อง");
    if (raw.rows !== undefined && !Array.isArray(raw.rows)) throw httpError(400, "ข้อมูลร่างรายการไม่ถูกต้อง (rows ต้องเป็นรายการ)");
    const rows = Array.isArray(raw.rows) ? raw.rows : [];
    if (rows.length > BULK_DRAFT_MAX_ROWS) {
      throw httpError(413, "ร่างรายการมีแถวเกินกำหนดสูงสุด " + BULK_DRAFT_MAX_ROWS + " แถว");
    }
    const clean = { version: 1, savedAt: new Date().toISOString(), rows: rows };
    if (Buffer.byteLength(JSON.stringify(clean), "utf8") > BULK_DRAFT_MAX_BYTES) {
      throw httpError(413, "ร่างรายการมีขนาดใหญ่เกินกำหนด (" + Math.round(BULK_DRAFT_MAX_BYTES / 1024) + " KB)");
    }
    writeJsonAtomic(P.bulkDraft, clean);
    touchMeta();
    return sendJson(res, 200, { ok: true, rows: rows.length, savedAt: clean.savedAt });
  }

  throw httpError(404, "ไม่พบ API ที่ร้องขอ");
}

/* ----------------------------------------------------------------------------
 * Static files (เฉพาะ index.html และ assets/ — ไม่เปิด data/ หรือไฟล์ระบบ)
 * -------------------------------------------------------------------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml; charset=utf-8",
  ".ico": "image/x-icon",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

function serveStatic(req, res, pathname) {
  const method = req.method || "GET";
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Allow": "GET, HEAD" });
    res.end("Method Not Allowed");
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (err) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  if (rel === "/" || rel === "") rel = "/index.html";
  let file;
  if (rel === "/index.html") {
    file = path.join(ROOT, "index.html");
  } else if (rel.indexOf("/assets/") === 0) {
    const sub = rel.slice("/assets/".length);
    file = path.resolve(ASSETS_DIR, sub);
    if (file !== ASSETS_DIR && file.indexOf(ASSETS_DIR + path.sep) !== 0) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
  } else {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff"
  };
  res.writeHead(200, headers);
  if (method === "HEAD") { res.end(); return; }
  const stream = fs.createReadStream(file);
  stream.on("error", function () {
    try { res.destroy(); } catch (err) { /* noop */ }
  });
  stream.pipe(res);
}

/* ----------------------------------------------------------------------------
 * HTTP server
 * -------------------------------------------------------------------------- */

const server = http.createServer(function (req, res) {
  const reqHost = req.headers && req.headers.host;
  const reqOrigin = req.headers && req.headers.origin;
  if (!isLocalHostHeader(reqHost) || !isLocalOrigin(reqOrigin)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: false, error: "ปฏิเสธคำขอจากต้นทางที่ไม่ใช่เครื่องนี้" }));
    return;
  }
  let url;
  try { url = new URL(req.url, "http://127.0.0.1"); } catch (err) {
    res.writeHead(400); res.end(); return;
  }
  const pathname = url.pathname;
  if (pathname.indexOf("/api/") === 0) {
    Promise.resolve()
      .then(function () { return handleApi(req, res, pathname); })
      .catch(function (err) {
        const status = err && err.statusCode ? err.statusCode : 500;
        console.error("[api] " + req.method + " " + pathname + " → " + status + " " + (err && err.message));
        if (!res.headersSent) sendJson(res, status, { ok: false, error: (err && err.message) || "เกิดข้อผิดพลาดในเซิร์ฟเวอร์" });
        else { try { res.end(); } catch (e) { /* noop */ } }
      });
    return;
  }
  serveStatic(req, res, pathname);
});

/* ----------------------------------------------------------------------------
 * เปิดเบราว์เซอร์เป็นหน้าต่างแอป (Chrome/Edge) + เริ่มเซิร์ฟเวอร์
 * -------------------------------------------------------------------------- */

function openBrowser(url) {
  if (NO_OPEN) return;
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const local = process.env.LOCALAPPDATA || "";
  const candidates = [
    path.join(pf, "Google\\Chrome\\Application\\chrome.exe"),
    path.join(pf86, "Google\\Chrome\\Application\\chrome.exe"),
    path.join(local, "Google\\Chrome\\Application\\chrome.exe"),
    path.join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
    path.join(pf, "Microsoft\\Edge\\Application\\msedge.exe")
  ];
  const exe = candidates.find(function (p) { return p && fs.existsSync(p); });
  try {
    if (exe) {
      const child = spawn(exe, ["--app=" + url, "--window-size=1366,840"], { detached: true, stdio: "ignore" });
      child.on("error", function (err) { console.error("[open browser] " + err.message + " — please open this URL manually: " + url); });
      child.unref();
    } else {
      const child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
      child.on("error", function (err) { console.error("[open browser] " + err.message + " — please open this URL manually: " + url); });
      child.unref();
    }
  } catch (err) {
    console.error("[open browser] " + err.message + " — please open this URL manually: " + url);
  }
}

if (require.main === module) {
  try {
    ensureDir(DATA_DIR);
  } catch (err) {
    console.error("[23BULK POST] Failed to prepare data folder: " + (err && err.message ? err.message : String(err)));
    process.exit(1);
  }
  const onListening = function () {
    const actualPort = server.address().port;
    const url = "http://" + HOST + ":" + actualPort + "/";
    console.log("23BULK POST local server: " + url);
    console.log("Data folder: " + DATA_DIR);
    console.log("Keep this window open while using the app. Close it to stop the server.");
    openBrowser(url);
  };
  server.on("error", function (err) {
    if (err.code === "EADDRINUSE") {
      const req = http.get({ host: HOST, port: PORT, path: "/api/health", timeout: 1500 }, function (res) {
        let raw = "";
        res.on("data", function (c) { raw += c; });
        res.on("end", function () {
          let health = null;
          try { health = JSON.parse(raw); } catch (e) { health = null; }
          if (!health || health.app !== APP_NAME) {
            console.error("[23BULK POST] Port " + PORT + " is already in use by another program — close that program or run with --port=8794");
            process.exit(1);
            return;
          }
          const sameCode = health.apiRev === API_REV && health.codeHash === SERVER_CODE_HASH;
          if (sameCode) {
            console.log("[23BULK POST] Server is already running at http://" + HOST + ":" + PORT + "/ — opening the existing window");
            openBrowser("http://" + HOST + ":" + PORT + "/");
            process.exit(0);
          }
          console.error("[23BULK POST] An older server is still running on port " + PORT + " — close its console window and run start-bulk.bat again.");
          process.exit(2);
        });
      });
      req.on("error", function () { console.error("[23BULK POST] Port " + PORT + " is already in use (not by this app) — try start-bulk.bat --port=8794"); process.exit(1); });
      req.on("timeout", function () { req.destroy(); console.error("[23BULK POST] Port " + PORT + " is already in use — try start-bulk.bat --port=8794"); process.exit(1); });
      return;
    }
    console.error("[23BULK POST] Failed to start server: " + err.message);
    process.exit(1);
  });
  server.listen(PORT, HOST, onListening);
}

module.exports = { server, DATA_DIR, P, HOST, PORT, APP_NAME, API_REV, SERVER_CODE_HASH };
