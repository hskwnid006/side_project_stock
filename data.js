/* 讀取股價資料檔（由 GitHub Actions 的 tools/update_prices.py 產生），轉成計算引擎要的格式。 */
(function (root) {
  "use strict";

  const isNum = (x) => typeof x === "number" && Number.isFinite(x);

  /* rec：prices/<代號>.json 的內容；intraday：intraday.json（可省略）
   * 回傳 { dates, close, dividend, split }：收盤價與股利依「之後的分割」換算成分割後的單位（跟 Yahoo 一樣）。 */
  function toEngineMarket(rec, sym, intraday) {
    const rows = new Map();
    rec.d.forEach((d, i) => rows.set(d, { close: isNum(rec.c[i]) ? rec.c[i] : null, div: 0, split: 0 }));
    for (const [d, v] of Object.entries(rec.div || {})) {
      if (!rows.has(d)) rows.set(d, { close: null, div: 0, split: 0 });
      rows.get(d).div = v;
    }
    for (const [d, v] of Object.entries(rec.split || {})) {
      if (!rows.has(d)) rows.set(d, { close: null, div: 0, split: 0 });
      rows.get(d).split = v;
    }
    // 盤中價：今天收盤資料還沒出來時，用盤中最新成交價當作今天的價格
    if (intraday && intraday.p && isNum(intraday.p[sym]) && intraday.date) {
      const lastClosed = rec.d.length ? rec.d[rec.d.length - 1] : "";
      if (intraday.date > lastClosed) {
        if (!rows.has(intraday.date)) rows.set(intraday.date, { close: null, div: 0, split: 0 });
        rows.get(intraday.date).close = intraday.p[sym];
      }
    }
    const dates = [...rows.keys()].sort();
    const splits = dates.filter((d) => rows.get(d).split > 0 && rows.get(d).split !== 1);
    const factorAfter = (d) => {
      let f = 1.0;
      for (const s of splits) if (s > d) f *= rows.get(s).split;
      return f;
    };
    const out = { dates, close: [], dividend: [], split: [] };
    for (const d of dates) {
      const r = rows.get(d);
      const f = splits.length ? factorAfter(d) : 1.0;
      out.close.push(r.close === null ? null : r.close / f);
      out.dividend.push(r.div ? r.div / f : 0);
      out.split.push(r.split || 0);
    }
    return out;
  }

  // 最後一筆有收盤價的日期與時間說明
  function lastPriceInfo(recs, intraday) {
    let last = "";
    for (const rec of Object.values(recs)) {
      for (let i = rec.d.length - 1; i >= 0; i--) if (isNum(rec.c[i])) { if (rec.d[i] > last) last = rec.d[i]; break; }
    }
    if (intraday && intraday.date && intraday.date > last) return { date: intraday.date, time: intraday.time, intraday: true };
    return { date: last, time: "", intraday: false };
  }

  /* 把「瀏覽器裡存的完整股價」和 recent.json 的最近幾天合併。
   * recent（r）裡有的日期以 r 為準；r 的視窗（from 以後）裡的除權息也以 r 為準。 */
  function mergeRecent(base, r, from) {
    if (!r) return base;
    const rows = new Map();
    base.d.forEach((d, i) => rows.set(d, base.c[i]));
    r.d.forEach((d, i) => rows.set(d, r.c[i]));
    const d = [...rows.keys()].sort();
    const keepOld = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => !from || k < from));
    return { ...base, d, c: d.map((x) => rows.get(x)),
      div: { ...keepOld(base.div), ...(r.div || {}) }, split: { ...keepOld(base.split), ...(r.split || {}) } };
  }

  root.PnlData = { toEngineMarket, lastPriceInfo, mergeRecent };
})(typeof window !== "undefined" ? window : globalThis);
