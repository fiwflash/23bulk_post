/* ============================================================================
 * CA POST — ตรรกะ virtual scroll สำหรับตารางรับฝากจำนวนมาก (pure functions)
 * ----------------------------------------------------------------------------
 * ใช้ได้ทั้ง browser (window.CAVirtualWindow) และ Node (module.exports)
 *   computeWindow({ total, scrollTop, viewH, rowH, overscan, current, pinnedIndex })
 *     → { start, end, pinnedIndex, changed, first, last }  (end เป็น exclusive)
 *     - คำนวณช่วงแถวที่จะเรนเดอร์จริงตามตำแหน่งเลื่อน; คงช่วงเดิมไว้ถ้ายังครอบพื้นที่มองเห็น + เผื่อขอบ
 *     - pinnedIndex = แถวที่มี input โฟกัสอยู่ (ต้องคงไว้ใน DOM แม้อยู่นอกช่วงที่มองเห็น)
 *   buildLayout({ total, start, end, pinnedIndex })
 *     → รายการ [{ type:"gap", rows } | { type:"row", index }] เรียงตามลำดับแถวจริง
 *       (gap = แถว spacer สูง rows × rowH; pinned นอกช่วงจะถูกแทรกตามลำดับแถวจริง)
 *   indexAtY({ clientY, viewportTop, scrollTop, headerH, rowH, total })
 *     → ลำดับแถว (0-based) ใต้ตำแหน่งเมาส์ คำนวณจากเรขาคณิตอย่างเดียว (ไม่พึ่ง DOM ที่เรนเดอร์เฉพาะช่วง)
 *       จำเป็นสำหรับลากเลือกหลายช่องข้ามแถว/ข้ามหน้าจอ
 *   scrollTopForIndex(index, { rowH, viewH, headerH, scrollTop, total })
 *     → scrollTop ที่น้อยที่สุดที่ทำให้แถวนั้นมองเห็นได้ครบ (ไม่โดนหัวตาราง sticky บัง)
 *   visibleInfo({ total, scrollTop, viewH, rowH })
 *     → { first, last } แถวที่มองเห็น (1-based สำหรับแสดงข้อความ)
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CAVirtualWindow = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function toInt(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : (fallback || 0);
  }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function normalize(o) {
    o = o || {};
    const total = Math.max(0, toInt(o.total, 0));
    const rowH = Number(o.rowH) > 0 ? Number(o.rowH) : 52;
    const viewH = Math.max(1, Number(o.viewH) > 0 ? Number(o.viewH) : 1);
    const overscan = Math.max(0, o.overscan == null ? 8 : toInt(o.overscan, 8));
    const maxScroll = Math.max(0, total * rowH - viewH);
    const scrollTop = clamp(Number(o.scrollTop) > 0 ? Number(o.scrollTop) : 0, 0, maxScroll);
    const pinnedIndex = Number.isInteger(o.pinnedIndex) && o.pinnedIndex >= 0 && o.pinnedIndex < total ? o.pinnedIndex : -1;
    return { total: total, rowH: rowH, viewH: viewH, overscan: overscan, maxScroll: maxScroll, scrollTop: scrollTop, pinnedIndex: pinnedIndex };
  }

  function visibleInfo(o) {
    o = o || {};
    const total = Math.max(0, toInt(o.total, 0));
    if (!total) return { first: 0, last: 0, total: 0, pages: 0 };
    const rowH = Number(o.rowH) > 0 ? Number(o.rowH) : 52;
    const viewH = Math.max(1, Number(o.viewH) > 0 ? Number(o.viewH) : 1);
    const maxScroll = Math.max(0, total * rowH - viewH);
    const scrollTop = clamp(Number(o.scrollTop) > 0 ? Number(o.scrollTop) : 0, 0, maxScroll);
    const first = clamp(Math.floor(scrollTop / rowH), 0, total - 1);
    const last = clamp(Math.ceil((scrollTop + viewH) / rowH), first + 1, total);
    return { first: first + 1, last: last, total: total, pages: 0 };
  }

  function computeWindow(o) {
    const n = normalize(o);
    if (!n.total) return { start: 0, end: 0, pinnedIndex: -1, changed: false, first: 0, last: 0, total: 0 };
    const vis = visibleInfo({ total: n.total, scrollTop: n.scrollTop, viewH: n.viewH, rowH: n.rowH });
    const visFirst = vis.first - 1;
    const visLast = vis.last; // exclusive
    const curIn = o.current || null;
    let cur = null;
    if (curIn && Number.isFinite(curIn.start) && Number.isFinite(curIn.end)) {
      const cs = clamp(Math.trunc(curIn.start), 0, n.total);
      const ce = clamp(Math.trunc(curIn.end), cs, n.total);
      if (ce > cs) cur = { start: cs, end: ce };
    }
    const edge = n.overscan >= 2 ? 2 : 0;
    const curPinned = o.current && Number.isInteger(o.current.pinnedIndex) ? o.current.pinnedIndex : -1;
    const pinnedOutside = n.pinnedIndex >= 0 && (!cur || n.pinnedIndex < cur.start || n.pinnedIndex >= cur.end) ? n.pinnedIndex : -1;
    const curPinnedOutside = cur && curPinned >= 0 && (curPinned < cur.start || curPinned >= cur.end) ? curPinned : -1;
    const topOk = cur && (cur.start === 0 ? cur.start <= visFirst : (visFirst - cur.start) >= edge);
    const bottomOk = cur && (cur.end === n.total ? cur.end >= visLast : (cur.end - visLast) >= edge);
    if (cur && pinnedOutside === curPinnedOutside && topOk && bottomOk) {
      return { start: cur.start, end: cur.end, pinnedIndex: n.pinnedIndex, changed: false, first: visFirst + 1, last: visLast, total: n.total };
    }
    const start = Math.max(0, visFirst - n.overscan);
    const end = Math.min(n.total, visLast + n.overscan);
    const changed = !cur || cur.start !== start || cur.end !== end || pinnedOutside !== curPinnedOutside;
    return { start: start, end: end, pinnedIndex: n.pinnedIndex, changed: changed, first: visFirst + 1, last: visLast, total: n.total };
  }

  // รายการแถวที่จะเรนเดอร์จริง + ช่องว่าง (spacer) ตามลำดับแถวจริง
  function buildLayout(o) {
    o = o || {};
    const total = Math.max(0, toInt(o.total, 0));
    if (!total) return [];
    let start = clamp(toInt(o.start, 0), 0, total);
    let end = clamp(toInt(o.end, 0), start, total);
    if (end === start) { end = Math.min(total, start + 1); }
    const pinned = Number.isInteger(o.pinnedIndex) && o.pinnedIndex >= 0 && o.pinnedIndex < total ? o.pinnedIndex : -1;
    const items = [];
    let cursor = 0;
    function pushGap(upto) {
      if (upto > cursor) { items.push({ type: "gap", rows: upto - cursor }); cursor = upto; }
    }
    function pushRow(idx) {
      if (idx < cursor) return;
      pushGap(idx);
      items.push({ type: "row", index: idx });
      cursor = idx + 1;
    }
    if (pinned >= 0 && pinned < start) pushRow(pinned);
    for (let i = start; i < end; i++) pushRow(i);
    if (pinned >= end) pushRow(pinned);
    pushGap(total);
    return items;
  }

  function indexAtY(o) {
    o = o || {};
    const total = Math.max(0, toInt(o.total, 0));
    if (!total) return -1;
    const rowH = Number(o.rowH) > 0 ? Number(o.rowH) : 52;
    const headerH = Math.max(0, Number(o.headerH) || 0);
    const scrollTop = Math.max(0, Number(o.scrollTop) || 0);
    const relY = Math.max(0, (Number(o.clientY) || 0) - (Number(o.viewportTop) || 0));
    // แถว i อยู่ที่ content y = headerH + i*rowH; พื้นที่เนื้อหาที่เห็นเริ่มที่ scrollTop
    const contentY = scrollTop + Math.max(0, relY - headerH);
    return clamp(Math.floor(contentY / rowH), 0, total - 1);
  }

  function scrollTopForIndex(index, o) {
    o = o || {};
    const total = Math.max(0, toInt(o.total, 0));
    if (!total) return 0;
    const rowH = Number(o.rowH) > 0 ? Number(o.rowH) : 52;
    const viewH = Math.max(1, Number(o.viewH) > 0 ? Number(o.viewH) : 1);
    const headerH = Math.max(0, Number(o.headerH) || 0);
    // ความสูงเนื้อหาจริง = หัวตาราง (thead, sticky) + ทุกแถว → แถวล่างสุดเลื่อนให้เห็นได้จริง (เดิมลืม headerH → สั้นไป 86px)
    const maxScroll = Math.max(0, headerH + total * rowH - viewH);
    const cur = clamp(Number(o.scrollTop) > 0 ? Number(o.scrollTop) : 0, 0, maxScroll);
    const idx = clamp(toInt(index, 0), 0, total - 1);
    // แถว idx อยู่ที่ viewport y = headerH + idx*rowH - scrollTop; ต้องการให้อยู่ใน [headerH, viewH)
    const rowTop = idx * rowH;
    const rowBottom = (idx + 1) * rowH;
    let next = cur;
    if (rowTop - cur < 0) next = rowTop;
    else if (rowBottom - cur > viewH - headerH) next = rowBottom - (viewH - headerH);
    return clamp(next, 0, maxScroll);
  }

  return {
    computeWindow: computeWindow,
    buildLayout: buildLayout,
    indexAtY: indexAtY,
    scrollTopForIndex: scrollTopForIndex,
    visibleInfo: visibleInfo
  };
});
