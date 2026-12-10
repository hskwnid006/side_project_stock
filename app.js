/* 我的台股損益：網頁版畫面（純前端，資料存在瀏覽器的 localStorage）。 */
(function () {
  "use strict";
  const E = window.PnlEngine, D = window.PnlData;
  const STORE_KEY = (window.PNL_CONFIG || {}).storeKey || "side_project_stock.v1";
  const SYNC_KEY = STORE_KEY + ".sync";     // 雲端同步的設定（repo、通行碼）只存在這台裝置
  const PCACHE_KEY = STORE_KEY + ".prices2"; // 股價快取
  const WEEKDAYS = "一二三四五六日";
  const C = { ink: "#1C1C1E", muted: "#8E8E93", line: "#E5E5EA", up: "#e53935", down: "#1e9e4a", neutral: "#8a8886" };
  const TRADE_COLUMNS = ["日期", "代號", "名稱", "買賣", "股數", "價格", "手續費", "交易稅", "備註"];
  const DIV_COLUMNS = ["日期", "代號", "實收金額", "備註"];

  // ------------------------------------------------------------ 小工具
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const on = (el, type, fn) => el && el.addEventListener(type, fn);
  const onAll = (sel, root, type, fn) => $$(sel, root).forEach((el) => el.addEventListener(type, (e) => fn(el, e)));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
  const roundTo = (v, d) => { const m = 10 ** d; return Math.round(v * m) / m; };
  const NF = {};
  const fmt = (v, d = 0) => {
    if (!isNum(v)) return "-";
    if (roundTo(v, d) === 0) v = 0;
    NF[d] = NF[d] || new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    return NF[d].format(v);
  };
  const signed = (v, d = 0) => (!isNum(v) ? "-" : roundTo(v, d) === 0 ? fmt(0, d) : (v > 0 ? "+" : "") + fmt(v, d));
  const pct = (v, empty = "-") => (isNum(v) ? signed(v, 2) + "%" : empty);
  const cls = (v, d = 0) => (!isNum(v) || roundTo(v, d) === 0 ? "zero" : v > 0 ? "up" : "down");
  const colorOf = (v) => ({ zero: C.neutral, up: C.up, down: C.down }[cls(v)]);
  const shortNum = (v, sign) => {
    const s = sign && v > 0 ? "+" : "";
    return Math.abs(v) >= 1e4 ? `${s}${fmt(v / 1e4, 1)}萬` : `${s}${fmt(v, 0)}`;
  };
  const cell = (v, d = 0) => `<span class="${cls(v, d)}">${signed(v, d)}</span>`;
  const msgBox = (m) => (m ? `<div class="msg ${m[0]}">${esc(m[1])}</div>` : "");
  const isTyping = () => { const a = document.activeElement; return !!a && /INPUT|SELECT|TEXTAREA/.test(a.tagName); };
  const readJSON = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || "null") || fallback; } catch (e) { return fallback; } };

  // ------------------------------------------------------------ 日期（一律用台灣時間）
  const TPE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  function taipeiParts(at = new Date()) {
    const p = {};
    for (const x of TPE.formatToParts(at)) p[x.type] = x.value;
    return { date: `${p.year}-${p.month}-${p.day}`, ymd: p.year + p.month + p.day, hh: p.hour, mm: p.minute, ss: p.second };
  }
  const toUTC = (ds) => { const [y, m, d] = ds.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  const addDays = (ds, n) => new Date(toUTC(ds) + n * 86400000).toISOString().slice(0, 10);
  const weekdayIdx = (ds) => (new Date(toUTC(ds)).getUTCDay() + 6) % 7; // 0 = 星期一
  const slash = (ds) => ds.replace(/-/g, "/");
  const dayLabel = (ds) => `${slash(ds)}（${WEEKDAYS[weekdayIdx(ds)]}）`;
  const mdLabel = (ds) => `${ds.slice(5, 7)}/${ds.slice(8)}（${WEEKDAYS[weekdayIdx(ds)]}）`;
  function taipeiNow() {
    const p = taipeiParts();
    return { date: p.date, hh: +p.hh, mm: +p.mm, weekday: weekdayIdx(p.date), time: `${p.hh}:${p.mm}`, stamp: `${p.ymd}-${p.hh}${p.mm}` };
  }
  const tenMinBucket = () => { const t = taipeiNow(); return `${t.date}-${t.hh}-${Math.floor(t.mm / 10)}`; };

  // ------------------------------------------------------------ 線條圖示
  const IC = {
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    filter: '<path d="M3 5h18M7 12h10M10 19h4"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    upload: '<path d="M12 21V9"/><path d="m7 14 5-5 5 5"/><path d="M5 3h14"/>',
    save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v5h8V3"/><path d="M8 21v-7h8v7"/>',
    chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="1"/><path d="M8 7V4h8v3"/><path d="M3 13h18"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="1"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  };
  const icon = (n) => `<svg class="ic" viewBox="0 0 24 24">${IC[n]}</svg>`;

  // ------------------------------------------------------------ 使用者資料（存在這個瀏覽器）
  function normDB(j) {
    j = j && typeof j === "object" ? j : {};
    const rows = (a, cols) => (Array.isArray(a) ? a : []).map((r) => Object.fromEntries(cols.map((c) => [c, r[c] == null ? "" : String(r[c])])));
    return {
      trades: rows(j.trades, TRADE_COLUMNS),
      dividends: rows(j.dividends, DIV_COLUMNS),
      settings: { ...E.DEFAULT_SETTINGS, ...(j.settings || {}) },
      recent: Array.isArray(j.recent) ? j.recent.filter((s) => E.isValidSymbol(s)).slice(0, 10) : [],
      lastBackup: j.lastBackup || null,
    };
  }
  const loadDB = () => normDB(readJSON(STORE_KEY, null));
  function saveDB() {
    localStorage.setItem(STORE_KEY, JSON.stringify(db));
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    schedulePush();
  }
  function pushRecent(code) {
    db.recent = [code, ...db.recent.filter((s) => s !== code)].slice(0, 10);
    saveDB();
  }
  const exportPayload = () => ({ app: "side_project_stock", version: 1, exported: new Date().toISOString(),
    trades: db.trades, dividends: db.dividends, settings: db.settings, recent: db.recent });
  const backupJSON = () => JSON.stringify(exportPayload(), null, 1);

  let db = loadDB();
  // 畫面狀態（不存檔）
  const ui = {
    tab: "overview", viewAnim: false,
    range: "全部", ctAll: false,                                 // 總覽
    holdView: "cur", holdOpen: new Set(),                        // 持股
    dailyRows: 20, dailySel: null, dailyPick: "", dailyClosed: false, // 每日
    qa: { date: taipeiNow().date, symbol: "", side: "買", price: "", shares: "", fee: "" }, // 新增交易
    qaMsg: null, qaConfirm: null,
    pgSize: 50, pgNo: 1, fSym: [], fName: [], openFilter: null,   // 全部交易
    editing: null, edConfirm: null, editMsg: null, editDone: null, lastDeleted: null,
    divDraft: null, divMsg: null, setDraft: null, setMsg: null, backupMsg: null,
    syncMsg: null, syncRepo: "", loadedBucket: "",
  };
  // 換了一份資料（匯入、從雲端載入）：清掉還沒存的草稿
  const resetDrafts = () => Object.assign(ui, { divDraft: null, setDraft: null, editing: null, lastDeleted: null });

  // 手機版：螢幕寬度 760px 以下換成手機排版（底部導覽、卡片、精簡清單）
  const MQ = window.matchMedia("(max-width: 760px)");
  const isMobile = () => MQ.matches;
  MQ.addEventListener("change", () => render());

  // ------------------------------------------------------------ 股價資料
  // 過去的收盤價、除權息、分割、股票名稱跟 FinMind 拿，存在瀏覽器（持有的每天補最近幾天、已出清的一週一次）；
  // 今天的價格跟鉅亨網拿即時價。
  let names = {};          // 代號 → 名稱（FinMind）
  const symCache = {};     // 代號 → FinMind 組好的股價資料
  let intraday = null;     // 鉅亨網即時價
  let liveAt = 0;
  let loadError = null;    // 完全讀不到股價
  let loadNote = null;     // 讀不到最新資料、先用上次存的資料
  let result = null;       // 計算結果
  const priceCache = readJSON(PCACHE_KEY, {});
  function savePriceCache() {
    try { localStorage.setItem(PCACHE_KEY, JSON.stringify(priceCache)); } catch (e) { /* 空間不夠就不存，下次再下載 */ }
  }

  const FM_URL = "https://api.finmindtrade.com/api/v4/data";
  const FM_START = "2025-01-01";
  async function fm(dataset, params = {}, tries = 3) {
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(`${FM_URL}?${new URLSearchParams({ dataset, ...params })}`, { cache: "no-store" });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.status !== 200) throw new Error(r.status === 402 || r.status === 429 ? "FinMind 查詢次數暫時用完" : `FinMind 回應錯誤（${r.status}）`);
        return j.data || [];
      } catch (e) {
        lastErr = e instanceof TypeError ? new Error("連不上 FinMind，可能是網路不穩或今天的查詢次數用完") : e;
        if (i < tries - 1) await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
      }
    }
    throw lastErr;
  }

  // 一天只抓一次的全市場資料（股票名稱、分割）；抓不到就先用上次的
  async function oncePerDay(key, load) {
    const today = taipeiNow().date, c = priceCache[key];
    if (c && c.day === today) return c.data;
    try {
      priceCache[key] = { day: today, data: await load() };
      return priceCache[key].data;
    } catch (e) { return c ? c.data : null; }
  }

  async function loadNames() {
    const map = await oncePerDay("names", async () => {
      const m = {};
      for (const x of await fm("TaiwanStockInfo")) if (x.stock_id && x.stock_name) m[String(x.stock_id).toUpperCase()] = x.stock_name;
      return m;
    });
    savePriceCache();
    names = { ...(map || {}) }; // 名稱抓不到不影響計算
  }

  // 某一檔：跟 FinMind 拿股價（有舊資料就只補最近 10 天以後）和除權息，組成資料
  async function fmSymbol(sym, old, splits) {
    const lastD = old && old.d.length ? old.d[old.d.length - 1] : null;
    const start = lastD ? addDays(lastD, -10) : FM_START;
    const prices = await fm("TaiwanStockPrice", { data_id: sym, start_date: start });
    const results = await fm("TaiwanStockDividendResult", { data_id: sym, start_date: FM_START });
    const detail = D.needsDetail(results) ? await fm("TaiwanStockDividend", { data_id: sym, start_date: "2024-01-01" }) : [];
    return D.buildRecFromFinMind(sym, old, start, prices, results, detail, splits);
  }

  // 即時股價：鉅亨網的報價可以讓網頁直接讀（一次拿全部股票）
  const LIVE_URL = "https://ws.api.cnyes.com/ws/api/v1/quote/quotes/";
  async function fetchLive(symbols) {
    const r = await fetch(`${LIVE_URL}${symbols.map((s) => `TWS:${s}:STOCK`).join(",")}?column=G`, { cache: "no-store" });
    if (!r.ok) throw new Error(`鉅亨網回應錯誤（${r.status}）`);
    const p = {};
    let ts = 0;
    for (const d of (await r.json()).data || []) {
      const code = String(d["200010"] || "").trim().toUpperCase(), px = Number(d["6"]);
      if (code && px > 0) { p[code] = px; ts = Math.max(ts, Number(d["200007"]) || 0); }
    }
    if (!ts || !Object.keys(p).length) return null;
    const t = taipeiParts(new Date(ts * 1000));
    return { date: t.date, time: `${t.hh}:${t.mm}:${t.ss}`, fetched: new Date().toISOString(), p, source: "live" };
  }

  async function loadPrices(symbols, held, forceLive) {
    loadError = null; loadNote = null;
    const today = taipeiNow().date;
    // 今天的價格：一分鐘內抓過、而且每一檔都有，就不用再抓（例如剛新增一筆交易）；讀不到就先用最近的收盤價
    const liveFresh = intraday && Date.now() - liveAt < 60000 && symbols.every((s) => s in intraday.p);
    if (forceLive || !liveFresh) {
      try { intraday = await fetchLive(symbols); liveAt = Date.now(); } catch (e) { intraday = null; }
    }
    // 過去的價格、除權息、分割：還持有的每天更新、已出清的一週一次
    const cache = (priceCache.syms = priceCache.syms || {});
    const ageDays = (c) => (c && c.day ? (toUTC(today) - toUTC(c.day)) / 86400000 : Infinity);
    const stale = symbols.filter((s) => ageDays(cache[s]) >= (held.has(s) ? 1 : 7));
    if (stale.length) {
      const splits = await oncePerDay("splits", () => fm("TaiwanStockSplitPrice", { start_date: FM_START }));
      const queue = stale.slice();
      await Promise.all(Array.from({ length: 4 }, async () => { // 一次最多同時查 4 檔，對 FinMind 比較友善
        while (queue.length) {
          const s = queue.shift(), c = cache[s];
          try {
            if (!splits) throw new Error("連不上 FinMind");
            cache[s] = { day: today, rec: await fmSymbol(s, c ? c.rec : null, splits), src: "finmind" };
          } catch (e) {
            if (c) loadNote = e.message; // 先用上次存的資料
            else loadError = e;
          }
        }
      }));
    }
    for (const s of symbols) symCache[s] = cache[s] ? cache[s].rec : null;
    for (const s of Object.keys(cache)) if (!symbols.includes(s)) delete cache[s]; // 不再需要的就不存
    savePriceCache();
    ui.loadedBucket = tenMinBucket();
  }

  // 名稱：FinMind 的名稱優先，其次是交易紀錄裡填的
  function knownNames() {
    const out = {};
    for (const r of db.trades) if (!E.isBlank(r["代號"]) && !E.isBlank(r["名稱"])) out[String(r["代號"]).trim().toUpperCase()] = String(r["名稱"]);
    return out;
  }
  function lookupName(code) {
    code = String(code || "").trim().toUpperCase();
    return names[code] || knownNames()[code] || "";
  }

  async function recompute(forceLive = false) {
    const s = db.settings;
    const norm = E.normalizeTrades(db.trades, s);
    const syms = [...new Set(norm.trades.map((t) => t.symbol))].sort();
    const net = {}; // 股數加總大於 0 = 還持有
    for (const x of norm.trades) net[x.symbol] = (net[x.symbol] || 0) + (x.side === "buy" ? x.shares : -x.shares);
    if (syms.length) await loadPrices(syms, new Set(syms.filter((x) => net[x] > 0)), forceLive);
    const market = {}, recs = {};
    for (const sym of syms) {
      const rec = symCache[sym];
      if (rec && Array.isArray(rec.d)) market[sym] = D.toEngineMarket(rec, sym, intraday);
      if (rec) recs[sym] = rec;
    }
    const r = E.compute(norm.trades, db.dividends, market, s, names, taipeiNow().date);
    // 比照元大 app：總損益、未實現損益扣掉「當天收盤全部賣出」的預估手續費＋交易稅（當日損益不受影響）
    for (const d of r.daily) { d["未實現損益"] -= d["預估賣出成本"]; d["總損益"] -= d["預估賣出成本"]; }
    const detailByDate = new Map();
    for (const x of r.detail) { if (!detailByDate.has(x.date)) detailByDate.set(x.date, []); detailByDate.get(x.date).push(x); }
    result = { ...r, trades: norm.trades, problems: norm.problems, market, detailByDate, priceInfo: D.lastPriceInfo(recs, intraday) };
    render();
  }

  // ------------------------------------------------------------ 畫面骨架：大標題＋膠囊導覽（手機在底部）
  const TABS = [["overview", "總覽", "chart"], ["hold", "持股", "briefcase"], ["daily", "每日", "calendar"],
    ["trades", "交易", "list"], ["settings", "設定", "gear"]];
  const VIEWS = { overview: renderOverview, hold: renderHold, daily: renderDaily, trades: renderTrades, settings: renderSettings };

  function render() {
    if (!VIEWS[ui.tab]) ui.tab = "overview";
    const title = TABS.find((t) => t[0] === ui.tab)[1];
    const top = $("#topbar");
    top.innerHTML = `<div class="tb"><div class="tb-l"><h2 class="pt">${title}</h2><span class="pt-sub">${ui.tab === "overview" && result ? priceShort() : ""}</span></div>
      <div class="tb-r"><nav class="tabs" data-slide="nav">${TABS.map(([k, n, ic]) => `<button data-tab="${k}" class="${ui.tab === k ? "on" : ""}">${icon(ic)}<span>${n}</span></button>`).join("")}</nav>
      <span class="sync-status">${esc(syncStatusText())}</span></div></div>` + syncBar() + backupBar();
    bindSync(top);
    bindDock($(".tabs", top));
    on($("#bb-download", top), "click", downloadBackup);
    const view = $("#view");
    $$(".js-plotly-plot", view).forEach((g) => Plotly.purge(g)); // 舊圖表要先清掉，不然會一直留在記憶體裡
    if (!result) { view.innerHTML = '<p class="caption">載入中…</p>'; return; }
    VIEWS[ui.tab](view);
    afterRender(view);
  }

  function goTab(tab) {
    const changed = ui.tab !== tab;
    Object.assign(ui, { tab, openFilter: null, viewAnim: changed });
    render();
    if (changed) window.scrollTo(0, 0); // 換分頁時回到最上面
  }

  // ------------------------------------------------------------ 手感動畫（參考 Liquid Glass：選中的位置滑過去、按下微縮、數字更新時浮上來）
  // 有開「減少動態效果」的裝置就不動，只直接切換。
  const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)");
  const slidePos = new Map();
  // 一組切換（導覽、膠囊、買進／賣出…）裡放一個「選中框」，從上次的位置滑到新的位置
  function slideTo(box, animate = true) {
    const sel = box.querySelector(":scope > .on");
    let ind = box.querySelector(":scope > .ind");
    if (!sel) { if (ind) ind.remove(); box.classList.remove("has-ind"); return; }
    if (!ind) { ind = document.createElement("span"); ind.setAttribute("aria-hidden", "true"); box.prepend(ind); }
    ind.className = "ind " + (box.classList.contains("tabs") ? "fill" : "ring");
    ind.dataset.tone = sel.classList.contains("buy") ? "buy" : sel.classList.contains("sell") ? "sell" : "";
    box.classList.add("has-ind");
    const key = box.dataset.slide, from = slidePos.get(key);
    const to = { l: sel.offsetLeft, t: sel.offsetTop, w: sel.offsetWidth, h: sel.offsetHeight };
    const place = (r) => Object.assign(ind.style, { transform: `translate(${r.l}px, ${r.t}px)`, width: `${r.w}px`, height: `${r.h}px` });
    const moving = animate && from && !REDUCED.matches && ["l", "t", "w", "h"].some((k) => from[k] !== to[k]);
    ind.style.transition = "none";
    place(moving ? from : to);
    void ind.offsetWidth; // 先放在舊位置，再開始滑
    ind.style.transition = "";
    if (moving) requestAnimationFrame(() => place(to));
    slidePos.set(key, to);
  }
  const slideAll = (animate) => $$("[data-slide]").forEach((b) => slideTo(b, animate));
  window.addEventListener("resize", () => slideAll(false));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => slideAll(false));

  // 數字變了（例如盤中每 2 分鐘更新）就從模糊裡浮上來；大數字一個字一個字出來
  const numPrev = new Map();
  function animateNumbers() {
    $$("[data-n]").forEach((el) => {
      const k = el.dataset.n, txt = el.textContent.trim(), prev = numPrev.get(k);
      numPrev.set(k, txt);
      if (prev === undefined || prev === txt || REDUCED.matches) return;
      if (el.classList.contains("big")) el.innerHTML = [...txt].map((c, i) => `<span class="ch" style="animation-delay:${i * 22}ms">${esc(c)}</span>`).join("");
      else el.classList.add("num-in");
    });
  }

  function afterRender(view) {
    slideAll(true);
    animateNumbers();
    if (ui.viewAnim && !REDUCED.matches) { view.classList.remove("view-in"); void view.offsetWidth; view.classList.add("view-in"); }
    ui.viewAnim = false;
  }

  // 導覽列：除了點，也可以按住左右拖曳，選中框跟著手指走（會微微泡起來），放開就切到手指底下那一頁
  function bindDock(nav) {
    const btns = $$("button[data-tab]", nav);
    const under = (x) => btns.find((b) => { const r = b.getBoundingClientRect(); return x >= r.left && x <= r.right; });
    btns.forEach((b) => b.addEventListener("click", () => goTab(b.dataset.tab)));
    let st = null;
    nav.addEventListener("pointerdown", (e) => { if (e.button === 0) st = { x0: e.clientX, id: e.pointerId, drag: false }; });
    nav.addEventListener("pointermove", (e) => {
      if (!st || e.pointerId !== st.id || (!st.drag && Math.abs(e.clientX - st.x0) < 8)) return;
      const ind = nav.querySelector(":scope > .ind");
      if (!ind) return;
      if (!st.drag) { st.drag = true; nav.classList.add("dragging"); try { nav.setPointerCapture(e.pointerId); } catch (err) { /* 無所謂 */ } }
      const nr = nav.getBoundingClientRect(), w = ind.offsetWidth, h = ind.offsetHeight, pad = 6;
      const t = (slidePos.get("nav") || {}).t || 0;
      const l = Math.max(pad, Math.min(nr.width - w - pad, e.clientX - nr.left - w / 2));
      ind.style.transform = `translate(${l}px, ${t}px)`;
      st.pos = { l, t, w, h };
      const b = under(e.clientX);
      btns.forEach((x) => x.classList.toggle("hov", x === b));
      e.preventDefault();
    });
    const end = (e) => {
      if (!st || e.pointerId !== st.id) return;
      const s = st; st = null;
      if (!s.drag) return;
      nav.classList.remove("dragging");
      nav.dataset.justDragged = "1";
      setTimeout(() => { delete nav.dataset.justDragged; }, 350);
      if (s.pos) slidePos.set("nav", s.pos); // 從放開的位置滑到新分頁
      const b = under(e.clientX) || btns.find((x) => x.classList.contains("hov"));
      if (b) goTab(b.dataset.tab); else render();
    };
    nav.addEventListener("pointerup", end);
    nav.addEventListener("pointercancel", end);
    // 拖曳放開後瀏覽器可能還會送一個「點擊」，不要讓它再切一次
    nav.addEventListener("click", (e) => { if (nav.dataset.justDragged) { e.stopPropagation(); e.preventDefault(); } }, true);
  }

  function backupBar() {
    if (!db.trades.length) return "";
    if (syncOn() && SYNC.state !== "error") return ""; // 有雲端同步（含版本紀錄）就等於有備份
    const days = db.lastBackup ? Math.floor((Date.now() - new Date(db.lastBackup).getTime()) / 86400000) : null;
    if (days !== null && days < 7) return "";
    const txt = days === null ? "還沒有下載過備份。" : `已經 ${days} 天沒有下載備份了。`;
    return `<div class="msg warn"><div class="row"><span>${txt}你的資料只存在這個瀏覽器裡，建議定期下載備份。</span>
      <span class="acts"><button class="btn" id="bb-download">${icon("download")}下載備份</button></span></div></div>`;
  }

  // ------------------------------------------------------------ 總覽
  function priceShort() {
    const p = result.priceInfo;
    if (!p || !p.date) return "還沒有股價資料";
    const t = p.intraday ? intraday.time || "" : "";
    return p.intraday && t < "13:30:00" ? `${mdLabel(p.date)}${esc(t.slice(0, 5))} 即時價` : `${mdLabel(p.date)}收盤價 13:30`;
  }

  function allWarnings() {
    const w = [...result.problems, ...result.warnings];
    if (loadError) w.unshift(`股價資料讀取失敗（${loadError.message}），請檢查網路後重新整理網頁。`);
    else if (loadNote) w.unshift(`暫時讀不到最新股價（${loadNote}），先顯示上次的資料，稍後會自動再試。`);
    return w;
  }

  // 圖上標出各月的高峰（間隔太近的只留比較高的），最高點寫「最高」
  function peakLabels(dates, vals, sign) {
    const n = vals.length, gap = isMobile() ? 30 : 10; // 手機畫面窄，標籤間隔拉大
    if (!n) return null;
    const byMonth = new Map();
    for (let i = 0; i < n; i++) {
      let mx = -Infinity;
      for (let k = Math.max(0, i - gap); k <= Math.min(n - 1, i + gap); k++) mx = Math.max(mx, vals[k]);
      if (vals[i] !== mx) continue;
      const m = dates[i].slice(0, 7);
      if (!byMonth.has(m) || vals[i] > vals[byMonth.get(m)]) byMonth.set(m, i);
    }
    const cands = [...byMonth.values()];
    let top = 0;
    for (let i = 1; i < n; i++) if (vals[i] > vals[top]) top = i;
    if (!cands.includes(top)) cands.push(top);
    const order = cands.map((i, k) => [i, k]).sort((a, b) => vals[b[0]] - vals[a[0]] || a[1] - b[1]).map((x) => x[0]);
    const kept = [];
    for (const i of order) if (kept.every((k) => Math.abs(i - k) >= gap)) kept.push(i);
    kept.sort((a, b) => a - b);
    return { x: kept.map((i) => dates[i]), y: kept.map((i) => vals[i]),
      text: kept.map((i) => (i === top ? `<b>最高 ${shortNum(vals[i], sign)}</b>` : shortNum(vals[i], sign))) };
  }
  function peakTrace(dates, vals, sign, extra = {}) {
    const p = peakLabels(dates, vals, sign);
    if (!p) return [];
    return [{ type: "scatter", x: p.x, y: p.y, mode: "markers+text", text: p.text, textposition: "top center",
      textfont: { size: 11, color: C.ink }, marker: { size: 6, color: C.ink }, showlegend: false, hoverinfo: "skip", cliponaxis: false, ...extra }];
  }

  // 圖表共用設定
  const baseLayout = (h) => ({
    height: h, hovermode: "x unified", margin: { t: 20, b: 20, l: 60, r: 20 },
    paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: '"Noto Sans TC", sans-serif', color: C.ink, size: 12 },
    legend: { orientation: "h", y: 1.08 },
  });
  const axis = (extra = {}) => ({ gridcolor: C.line, linecolor: C.line, zerolinecolor: C.line, ...extra });
  const xAxis = (extra = {}) => axis({ type: "date", rangebreaks: [{ bounds: ["sat", "mon"] }], dtick: "M1", tickformat: "%Y/%m", ...extra });
  // 手機：圖表不能拖曳、放大，手指滑動就是捲動頁面；點一下可以看數字
  const plotCfg = () => ({ displayModeBar: false, responsive: true, ...(isMobile() ? { scrollZoom: false, doubleClick: false } : {}) });
  // 手機：左邊的數字改成「萬」為單位、字小一點，圖就能寬一點
  function wanTicks(lo, hi) {
    const raw = (hi - lo) / 4;
    if (!(raw > 0)) return {};
    const p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) || 10 * p;
    const vals = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) vals.push(Math.round(v));
    const d = step % 10000 === 0 ? 0 : step % 1000 === 0 ? 1 : 2;
    return { tickmode: "array", tickvals: vals, ticktext: vals.map((v) => (v === 0 ? "0" : `${fmt(v / 1e4, d)}萬`)) };
  }
  function mobileLayout(layout, heightM) {
    if (!isMobile()) return layout;
    const out = { ...layout, height: heightM, dragmode: false, margin: { t: 36, b: 24, l: 46, r: 22 },
      legend: { ...layout.legend, y: 1.14, font: { size: 11 } } };
    for (const k of ["xaxis", "yaxis", "yaxis2"]) {
      if (!layout[k]) continue;
      out[k] = { ...layout[k], fixedrange: true, tickfont: { size: 10 } };
      if (k !== "xaxis" && Array.isArray(out[k].range)) { Object.assign(out[k], wanTicks(...out[k].range)); delete out[k].dtick; }
    }
    if (out.xaxis) { delete out.xaxis.dtick; out.xaxis.nticks = 5; } // 手機上月份刻度太密，改成自動、最多約 5 個
    return out;
  }

  // 持股整理：目前持有（含扣預估賣出成本後的損益、報酬率）、已出清；依市值由大到小
  function holdingRows() {
    const s = db.settings;
    const rows = result.holdings.map((h) => ({ ...h, 名稱: h["名稱"] || names[h["代號"]] || "" }));
    const cur = rows.filter((h) => h["持股"] > 0).map((h) => {
      const sell = E.estimatedSellCost(h["代號"], h["市值"], s);
      const basis = h["市值"] - h["未實現損益"];
      const pnl = h["未實現損益"] - sell;
      return { ...h, sell, basis, pnl, pct: basis > 0 ? pnl / basis * 100 : null };
    }).sort((a, b) => b["市值"] - a["市值"]);
    const closed = rows.filter((h) => h["持股"] === 0).map((h) => {
      let lastSell = "";
      for (const t of result.trades) if (t.symbol === h["代號"] && t.side === "sell" && t.date > lastSell) lastSell = t.date;
      return { ...h, lastSell };
    }).sort((a, b) => (a.lastSell < b.lastSell ? 1 : -1));
    return { cur, closed, mvSum: sum(cur, (h) => h["市值"]) };
  }

  // 某一天有變動的各檔明細（有持股、有賺賠或當天賣出）
  const dayDetail = (day) => (result.detailByDate.get(day) || []).filter((x) => x.shares > 0 || Math.abs(x.day_pnl) >= 0.5 || x.sold);
  const symName = (sym, kn) => names[sym] || kn[sym] || sym;

  // 各檔當日損益長條：中間一條線，賺的往右（紅）、賠的往左（綠）；
  // limit 檔以外先合併成「其他 N 檔」，點一下展開全部（再點收起），記住開關狀態
  function contribRows(day, limit = 0, detail = false) {
    if (day === result.daily[0].date) return '<p class="caption">這天是期初持股的起點，沒有前一天可以比較。</p>';
    const det = dayDetail(day).sort((a, b) => Math.abs(b.day_pnl) - Math.abs(a.day_pnl) || b.day_pnl - a.day_pnl);
    if (!det.length) return '<p class="caption">這天沒有明細資料。</p>';
    const kn = knownNames();
    const top = limit && det.length > limit ? det.slice(0, limit) : det;
    const rest = det.slice(top.length);
    const mx = Math.max(...top.map((x) => Math.abs(x.day_pnl)), 1);
    const row = (x) => {
      const v = x.day_pnl, w = Math.min(50, 50 * Math.abs(v) / mx);
      const prev = isNum(x.close) && isNum(x.close_chg) ? x.close - x.close_chg : NaN;
      const chg = prev > 0 ? x.close_chg / prev * 100 : NaN;
      const sub = detail ? `<small class="num">收盤 ${fmt(x.close, 2)}${isNum(chg) ? `　<span class="${cls(chg, 2)}">${pct(chg)}</span>` : ""}</small>` : "";
      const bar = Math.abs(v) < 0.5 ? "" : `<i class="${v > 0 ? "pos" : "neg"}" style="${v > 0 ? "left" : "right"}:50%;width:${Math.max(w, 1.2).toFixed(1)}%"></i>`;
      return `<div class="ct"><span class="ct-n"><b>${esc(symName(x.symbol, kn))}</b>${x.sold ? ' <span class="tag">賣出</span>' : ""}${sub}</span>
        <div class="ct-bar">${bar}</div><span class="ct-v num ${cls(v)}" data-n="ct-${day}-${esc(x.symbol)}">${signed(v)}</span></div>`;
    };
    if (!rest.length) return top.map(row).join("");
    const restSum = sum(rest, (x) => x.day_pnl);
    return `<div class="ctw ${ui.ctAll ? "open" : ""}">${top.map(row).join("")}
      <div class="ct-more"><div class="ct-more-in">${rest.map(row).join("")}</div></div>
      <button class="ct ct-rest" data-ctall type="button"><span class="ct-n"><span class="ct-lbl-c">其他 ${rest.length} 檔</span><span class="ct-lbl-o">收起</span></span>
        <span class="ct-chev">${icon("down")}</span><span class="ct-v num ${cls(restSum)}"><span class="ct-lbl-c">${signed(restSum)}</span></span></button></div>`;
  }
  const bindContrib = (root) => onAll("[data-ctall]", root, "click", (b) => {
    ui.ctAll = !ui.ctAll;
    b.closest(".ctw").classList.toggle("open", ui.ctAll);
  });

  // 最近 5 個交易日的迷你長條
  function miniWeek() {
    const d = result.daily, rows = d.slice(Math.max(1, d.length - 5));
    if (!rows.length) return "";
    const mx = Math.max(...rows.map((x) => Math.abs(x["當日損益"])), 1);
    return `<div class="wk">${rows.map((x) => {
      const v = x["當日損益"], c = { up: "pos", down: "neg", zero: "nil" }[cls(v)];
      return `<i class="${c}" style="height:${Math.max(3, 36 * Math.abs(v) / mx).toFixed(0)}px" title="${slash(x.date)} ${signed(v)}"></i>`;
    }).join("")}</div>`;
  }

  const divTotal = (log, prefix) => sum(log.filter((x) => String(x["日期"]).startsWith(prefix)), (x) => Number(x["實收(估)"]) || 0);
  const divThisYear = () => divTotal(result.divLog || [], taipeiNow().date.slice(0, 4));

  const RANGES = { "1個月": 30, "3個月": 91, "6個月": 182, "今年": null, "1年": 365, "全部": 0 };

  function renderOverview(el) {
    const days = result.daily;
    if (!days.length) {
      el.innerHTML = '<div class="msg info">還沒有交易紀錄。請到「交易紀錄」分頁新增你的買賣紀錄，或到「設定」分頁匯入備份。</div>';
      return;
    }
    const last = days[days.length - 1], end = last.date;
    const prevMv = days.length > 1 ? days[days.length - 2]["市值"] : 0;
    const dayPnl = last["當日損益"], dayPct = prevMv > 0 ? dayPnl / prevMv * 100 : null;
    const start = ui.range === "今年" ? `${end.slice(0, 4)}-01-01` : RANGES[ui.range] === 0 ? days[0].date : addDays(end, -RANGES[ui.range]);
    const view = days.filter((d) => d.date >= start);
    const before = days.filter((d) => d.date < start);
    const base = before.length ? before[before.length - 1] : null;
    const periodPnl = last["總損益"] - (base ? base["總損益"] : 0);
    const mvStart = base ? base["市值"] : view[0]["市值"], mvNow = last["市值"];
    const { cur } = holdingRows();
    const holdList = cur.length ? cur.map((h) => `<div class="lrow" data-go="hold"><div class="t"><b>${esc(h["名稱"] || h["代號"])}</b>
        <small class="num">${esc(h["代號"])}・市值 ${fmt(h["市值"])}</small></div>
        <div class="v num"><small>報酬率</small><b class="${cls(h.pct, 2)}" data-n="hp-${esc(h["代號"])}">${pct(h.pct)}</b></div></div>`).join("")
      : '<p class="caption">目前沒有持股。</p>';

    el.innerHTML = `${allWarnings().map((w) => `<div class="msg warn">${esc(w)}</div>`).join("")}
      <div class="ov"><div class="ov-l">
        <section class="card hero2 o1"><div class="h-l"><span>當日損益</span><span>${mdLabel(end)}</span></div>
          <div class="h-row"><div><div class="big num ${cls(dayPnl)}" data-n="day">${signed(dayPnl)}</div>
            ${dayPct === null ? "" : `<div class="pc num ${cls(dayPct, 2)}" data-n="daypct">${pct(dayPct)}</div>`}</div>
            <div class="wk-box"><small>最近 5 天</small>${miniWeek()}</div></div>
          <div class="who">${contribRows(end, 5)}</div></section>
        <section class="card o3"><div class="card-h"><b>持股</b><span>依市值・共 ${cur.length} 檔</span></div><div class="llist">${holdList}</div></section>
      </div><div class="ov-r">
        <div class="stats3 o2">
          <div class="card stat"><small>未實現損益</small><b class="num ${cls(last["未實現損益"])}" data-n="unr0">${signed(last["未實現損益"])}</b>
            <i class="num">總損益<span class="${cls(last["總損益"])}">${signed(last["總損益"])}</span></i></div>
          <div class="card stat"><small>目前市值</small><b class="num" data-n="mv">${fmt(mvNow)}</b><i class="num">持股成本 ${fmt(last["持股成本"])}</i></div>
          <div class="card stat"><small>已實現（含股利）</small><b class="num ${cls(last["已實現損益"])}">${signed(last["已實現損益"])}</b>
            <i class="num">今年股利 ${fmt(divThisYear())}</i></div>
        </div>
        <section class="card o4"><div class="card-h"><b>目前市值</b>
          <div class="chips sm" data-slide="range">${Object.keys(RANGES).map((k) => `<button data-range="${k}" class="${ui.range === k ? "on" : ""}">${k}</button>`).join("")}</div></div>
          <div class="kv num">${fmt(mvNow)} 元<span class="${cls(mvNow - mvStart)}">區間 ${signed(mvNow - mvStart)}</span></div>
          <div id="chart-mv" class="chart"></div>
          <p class="caption">市值會因為股價漲跌而變動，也會因為買進或賣出而變動；灰色虛線是持股成本，市值線在虛線上方代表目前帳面是賺的。</p></section>
        <section class="card o5"><div class="card-h"><b>區間損益</b><span class="big2 num ${cls(periodPnl)}">${signed(periodPnl)} 元</span></div>
          <div id="chart-pnl" class="chart"></div></section>
        <p class="caption o6">總損益、未實現損益已扣除預估賣出成本 ${fmt(last["預估賣出成本"])} 元（手續費 0.1425% ＋ 交易稅），算法同元大 app 庫存頁的「不含息報酬」。
          累計手續費 ${fmt(last["累計手續費"])} 元・累計交易稅 ${fmt(last["累計交易稅"])} 元・股價來源：收盤價和除權息用 FinMind（資料來自證交所、櫃買中心），即時價用鉅亨網。</p>
      </div></div>`;
    onAll("[data-range]", el, "click", (b) => { ui.range = b.dataset.range; render(); });
    onAll("[data-go]", el, "click", (r) => { ui.holdView = "cur"; goTab(r.dataset.go); });
    bindContrib(el);
    drawCharts(el, view);
  }

  function drawCharts(el, view) {
    const xs = view.map((d) => d.date);
    // 月份刻度：區間越長，間隔越大，避免擠在一起
    const spanM = (toUTC(xs[xs.length - 1]) - toUTC(xs[0])) / (30.4 * 86400000);
    const tick = { dtick: spanM > 24 ? "M6" : spanM > 12 ? "M3" : spanM > 6 ? "M2" : "M1" };
    const col = (k) => view.map((d) => d[k]);

    const mv = col("市值");
    Plotly.newPlot($("#chart-mv", el), [
      { type: "scatter", x: xs, y: mv, name: "市值", line: { color: C.ink, width: 2 }, fill: "tozeroy", fillcolor: "rgba(28,28,30,.05)",
        hovertemplate: "%{x|%Y-%m-%d}<br>市值 %{y:,.0f}<extra></extra>" },
      { type: "scatter", x: xs, y: col("持股成本"), name: "持股成本", line: { color: C.muted, width: 1, dash: "dot" },
        hovertemplate: "持股成本 %{y:,.0f}<extra></extra>" },
      ...peakTrace(xs, mv, false),
    ], mobileLayout({ ...baseLayout(340), xaxis: xAxis(tick), yaxis: axis({ tickformat: ",.0f", range: [0, Math.max(...mv) * 1.12] }) }, 300), plotCfg());

    const tot = col("總損益"), unr = col("未實現損益"), dp = col("當日損益");
    const lo = Math.min(...tot, ...unr, 0), hi = Math.max(...tot, ...unr, 0);
    const y1 = axis({ domain: [0.34, 1], tickformat: ",.0f", range: [lo - (hi - lo) * 0.05, hi + (hi - lo) * 0.12] });
    const baseStep = Number(db.settings.chart_y_step) || 0;
    if (baseStep > 0) { // 自訂級距：太密（超過 10 格）就依 1、2、5 倍放大
      let step = baseStep;
      for (let k = 1; (hi - lo) / step > 10; k++) step = baseStep * 10 ** Math.floor(k / 3) * [1, 2, 5][k % 3];
      y1.dtick = step;
    }
    const dpLo = Math.min(...dp, 0), dpHi = Math.max(...dp, 0), dpPad = (dpHi - dpLo) * 0.08 || 1;
    Plotly.newPlot($("#chart-pnl", el), [
      { type: "scatter", x: xs, y: tot, name: "總損益", line: { color: C.ink, width: 2 },
        hovertemplate: "%{x|%Y-%m-%d}<br>總損益 %{y:,.0f}<extra></extra>" },
      { type: "scatter", x: xs, y: unr, name: "未實現損益", line: { color: C.muted, width: 1, dash: "dot" },
        hovertemplate: "未實現損益 %{y:,.0f}<extra></extra>" },
      ...peakTrace(xs, tot, true),
      { type: "bar", x: xs, y: dp, name: "當日損益", marker: { color: dp.map(colorOf) }, yaxis: "y2",
        hovertemplate: "%{x|%Y-%m-%d}<br>當日 %{y:+,.0f}<extra></extra>" },
    ], mobileLayout({ ...baseLayout(480), legend: { orientation: "h", y: 1.06 }, xaxis: xAxis({ anchor: "y2", ...tick }), yaxis: y1,
      yaxis2: axis({ domain: [0, 0.28], tickformat: ",.0f", range: [dpLo - dpPad, dpHi + dpPad] }),
      shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y", y0: 0, y1: 0, line: { color: C.muted, width: 1 } }] }, 470), plotCfg());
  }

  // ------------------------------------------------------------ 持股（持有中／已出清／股利）
  function holdCard(x, mvSum) {
    const code = esc(x["代號"]), w = mvSum > 0 ? x["市值"] / mvSum * 100 : 0;
    return `<div class="card hc2 ${ui.holdOpen.has(x["代號"]) ? "open" : ""}" data-hc="${code}">
      <div class="top"><h4>${esc(x["名稱"] || x["代號"])}<small class="num">${code}・${fmt(x["持股"])} 股</small></h4>
        <span class="num muted">市值 ${fmt(x["市值"])}${icon("down")}</span></div>
      <div class="m"><div><small>今日損益</small><b class="num ${cls(x["今日損益"])}" data-n="hct-${code}">${signed(x["今日損益"])}</b></div>
        <div><small>未實現損益</small><b class="num ${cls(x.pnl)}" data-n="hcp-${code}">${signed(x.pnl)} <em>${pct(x.pct, "")}</em></b></div></div>
      <div class="more"><div class="more-in">
        <div class="track"><i style="width:${w.toFixed(1)}%"></i></div>
        <div class="hf num"><span>占總市值 ${w.toFixed(1)}%</span><span>收盤 ${fmt(x["收盤價"], 2)} <span class="${cls(x["今日漲跌"], 2)}">${isNum(x["今日漲跌"]) ? signed(x["今日漲跌"], 2) : ""}</span>・均價 ${fmt(x["平均成本"], 2)}</span></div>
        <div class="hf num"><span>已實現（含股利）<span class="${cls(x["已實現損益(含股利)"])}">${signed(x["已實現損益(含股利)"])}</span></span><span>預估賣出成本 ${fmt(x.sell)}</span></div>
      </div></div></div>`;
  }

  function renderHold(el) {
    const mobile = isMobile();
    let view = ui.holdView;
    if (!mobile && view === "closed") view = "cur"; // 電腦版：已出清直接列在下面
    const { cur, closed, mvSum } = holdingRows();
    const chips = mobile ? [["cur", `持有中 ${cur.length}`], ["closed", `已出清 ${closed.length}`], ["divs", "股利"]]
      : [["cur", `持股 ${cur.length}`], ["divs", "股利"]];
    let h = `<div class="chips hv" data-slide="hv">${chips.map(([k, t]) => `<button data-hv="${k}" class="${view === k ? "on" : ""}">${t}</button>`).join("")}</div>`;
    const done = (html) => {
      el.innerHTML = html;
      onAll("[data-hv]", el, "click", (b) => { ui.viewAnim = ui.holdView !== b.dataset.hv; ui.holdView = b.dataset.hv; render(); });
    };
    if (view === "divs") { done(h + '<div id="divs-box"></div>'); renderDivs($("#divs-box", el)); return; }
    if (!result.holdings.length) { done(h + '<div class="msg info">尚無資料。</div>'); return; }
    if (view === "cur") {
      const unr = sum(cur, (x) => x.pnl), cost = sum(cur, (x) => x.basis), today = sum(cur, (x) => Number(x["今日損益"]) || 0);
      h += `<section class="card hero2 hsum"><div class="h-l"><span>未實現損益</span><span></span></div>
        <div class="big num ${cls(unr)}" data-n="unr">${signed(unr)}</div>
        <div class="hs-sub num">成本 ${fmt(cost)}・市值 ${fmt(mvSum)}・今日 <span class="${cls(today)}">${signed(today)}</span></div></section>
        <div class="hgrid">${cur.map((x) => holdCard(x, mvSum)).join("")}</div>
        <p class="caption">點一下卡片可以看收盤價、均價、已實現、佔總市值。「未實現損益」已扣除以收盤價全部賣出的預估手續費（原價 0.1425%）＋交易稅，算法與元大 app 庫存頁相同。請對照 app 的庫存股數，確認紀錄沒有漏記。</p>`;
    }
    if ((view === "closed" || !mobile) && closed.length) {
      const total = sum(closed, (x) => x["已實現損益(含股利)"]);
      h += `<section class="card"><div class="card-h"><b>已出清</b><span class="num">${closed.length} 檔・已實現 <span class="${cls(total)}">${signed(total)}</span></span></div>
        <div class="llist cols">${closed.map((x) => `<div class="lrow"><div class="t"><b>${esc(x["名稱"] || x["代號"])}</b>
          <small class="num">${esc(x["代號"])}${x.lastSell ? `・最後賣出 ${slash(x.lastSell)}` : ""}${x["累計股利"] ? `・股利 ${fmt(x["累計股利"])}` : ""}</small></div>
          <div class="v num"><small>已實現</small><b class="${cls(x["已實現損益(含股利)"])}">${signed(x["已實現損益(含股利)"])}</b></div></div>`).join("")}</div></section>`;
    } else if (view === "closed") h += '<p class="caption">還沒有已出清的股票。</p>';
    done(h);
    // 點一下卡片展開／收起詳細小字（記住開著哪幾檔，盤中更新也不會收回去）
    onAll("[data-hc]", el, "click", (c) => {
      const k = c.dataset.hc, open = !ui.holdOpen.has(k);
      if (open) ui.holdOpen.add(k); else ui.holdOpen.delete(k);
      c.classList.toggle("open", open);
    });
  }

  // ------------------------------------------------------------ 每日損益
  function renderDaily(el) {
    const days = result.daily;
    if (!days.length) { el.innerHTML = '<div class="msg info">尚無資料。</div>'; return; }
    const mobile = isMobile();
    const dd = days.map((d, i) => {
      const prev = i > 0 ? days[i - 1]["市值"] : null;
      return { date: d.date, pnl: i > 0 ? d["當日損益"] : null, pct: prev > 0 ? d["當日損益"] / prev * 100 : null };
    }).reverse();
    const first = days[0].date, today = taipeiNow().date;
    let shown, note = "", foot = "";
    if (ui.dailyPick) {
      const ts = ui.dailyPick;
      const hit = dd.filter((r) => r.date === ts);
      if (hit.length) shown = hit;
      else {
        const before = dd.filter((r) => r.date < ts).slice(0, 1);
        const after = dd.filter((r) => r.date > ts).slice(-1);
        note = !after.length ? `${dayLabel(ts)} 還沒有資料（可能還沒開盤，或收盤價還沒更新），以下是前一個交易日：`
          : `${dayLabel(ts)} 沒有開盤（${weekdayIdx(ts) >= 5 ? "週末" : "國定假日或休市"}），以下是前後最接近的交易日：`;
        shown = [...after, ...before];
      }
    } else {
      const k = Math.min(ui.dailyRows, dd.length);
      shown = dd.slice(0, k);
      foot = `${k < dd.length ? '<button class="btn wide" id="more">再顯示 20 天</button>' : ""}
        <p class="caption">最近 ${k} 個交易日（共 ${dd.length} 個）。點任一天，${mobile ? "下方展開" : "右邊顯示"}當天是哪幾檔讓你賺／賠。當日漲跌% = 當日損益 ÷ 前一個交易日的市值。</p>`;
    }
    const sel = shown.some((r) => r.date === ui.dailySel) ? ui.dailySel : shown.length ? shown[0].date : null;
    const open = mobile && !ui.dailyClosed ? sel : null; // 手機：選中的那天在下方展開
    const y = today.slice(0, 4);
    const dlabel = (ds) => (ds.slice(0, 4) === y ? ds.slice(5).replace("-", "/") : slash(ds));
    el.innerHTML = `<div class="daily2"><div>
      <div class="dsearch"><label class="f">搜尋日期<input type="date" id="dpick" min="${first}" max="${today}" value="${esc(today >= first ? today : first)}"></label>
        <button class="btn" id="dclear" ${ui.dailyPick ? "" : "disabled"}>清除日期</button></div>
      ${note ? `<div class="msg warn">${esc(note)}</div>` : ""}
      <section class="card dlist">${shown.map((r) => `<div class="drow ${r.date === sel ? "on" : ""}" data-day="${r.date}">
        <span class="d"><b class="num">${dlabel(r.date)}</b><small>週${WEEKDAYS[weekdayIdx(r.date)]}</small></span>
        <span class="p num ${cls(r.pct, 2)}">${pct(r.pct)}</span>
        <span class="v num ${cls(r.pnl)}">${signed(r.pnl)}</span>${icon(r.date === open ? "down" : "right")}</div>
        ${r.date === open ? `<div class="dexp">${contribRows(r.date, 0, true)}</div>` : ""}`).join("")}</section>${foot}</div>
      ${mobile ? "" : '<section class="card hero2 dsel" id="ddetail"></section>'}</div>`;
    // 日期欄的「預設值」固定是今天；iPhone 日曆的「重置」會跳回今天，等於清除日期（顯示最近的日子）
    const dp = $("#dpick", el);
    if (ui.dailyPick) dp.value = ui.dailyPick;
    const onPick = () => {
      const next = !dp.value || dp.value === today ? "" : dp.value;
      if (next === ui.dailyPick) return;
      ui.dailyPick = next; ui.dailySel = null; render();
    };
    dp.addEventListener("change", onPick);
    dp.addEventListener("input", onPick);
    on($("#dclear", el), "click", () => { ui.dailyPick = ""; render(); });
    on($("#more", el), "click", () => { ui.dailyRows += 20; render(); });
    onAll(".drow[data-day]", el, "click", (tr) => {
      ui.dailyClosed = mobile && tr.dataset.day === open; // 手機：再點一次已展開的那一天就收起來
      ui.dailySel = tr.dataset.day; render();
    });
    if (!mobile && sel) renderDayDetail($("#ddetail", el), sel, dd.find((r) => r.date === sel));
  }

  // 電腦版：右邊顯示選中那天（大數字＋各檔貢獻＋明細表）
  function renderDayDetail(el, day, row) {
    let h = `<div class="h-l"><span>${dayLabel(day)} 當日損益</span><span></span></div>`;
    if (row && row.pnl !== null) h += `<div class="big num ${cls(row.pnl)}">${signed(row.pnl)}</div>${row.pct === null ? "" : `<div class="pc num ${cls(row.pct, 2)}">${pct(row.pct)}</div>`}`;
    if (day === result.daily[0].date) { el.innerHTML = h + '<p class="caption">這天是期初持股的起點，沒有前一天可以比較，所以沒有當日損益。</p>'; return; }
    const det = dayDetail(day).sort((a, b) => b.day_pnl - a.day_pnl);
    if (!det.length) { el.innerHTML = h + '<p class="caption">沒有明細資料。</p>'; return; }
    const kn = knownNames();
    el.innerHTML = h + `<div class="who">${contribRows(day, 0)}</div>
      <table class="dtbl num"><thead><tr><th class="l">名稱</th><th>收盤價</th><th>漲跌</th><th>當日損益</th><th class="l">備註</th></tr></thead><tbody>
      ${det.map((x) => `<tr><td class="l">${esc(symName(x.symbol, kn))}</td><td>${fmt(x.close, 2)}</td>
        <td>${isNum(x.close_chg) ? cell(x.close_chg, 2) : "-"}</td><td>${cell(x.day_pnl)}</td><td class="l">${x.sold ? "賣出" : ""}</td></tr>`).join("")}
      <tr class="total"><td class="l">合計</td><td></td><td></td><td>${cell(sum(det, (x) => x.day_pnl))}</td><td></td></tr></tbody></table>
      <p class="caption">各股加總 = 當日損益；當天賣出的股票，賣出的賺賠也算在當天。</p>`;
  }

  // ------------------------------------------------------------ 交易紀錄
  const firstWord = (s) => { s = String(s || "").trim(); return s ? s.split(/\s+/)[0].toUpperCase() : ""; };
  const nameOrMissing = (code) => (code ? lookupName(code) || "查無此代號" : "");

  function addTrade() {
    const q = ui.qa;
    const fail = (kind, text) => { ui.qaMsg = [kind, text]; render(); };
    const symbol = (q.symbol || "").trim().toUpperCase();
    if (!symbol || !q.shares || !q.price) return fail("error", "請填代號、股數和成交價。");
    if (!E.isValidSymbol(symbol)) return fail("error", `代號「${symbol}」格式不正確（應為 4～6 位數字，ETF 可帶一個英文字母，例如 2330、00631L）。`);
    let feeVal;
    try { feeVal = E.parseAmount(q.fee); } catch (e) {
      return fail("error", `手續費「${q.fee}」不正確：請填 0 以上的數字（例如 20），或留空讓系統自動計算。`);
    }
    const day = E.normDate(q.date), qty = Math.trunc(Number(q.shares)), price = Number(q.price);
    if (!day || !(qty > 0) || !(price > 0)) return fail("error", "日期、股數或成交價不正確。");
    // 賣超、重複新增：先提醒，再按一次才真的新增
    const sig = JSON.stringify([day, symbol, q.side, qty, price, feeVal]);
    if (ui.qaConfirm !== sig) {
      const issues = [];
      if (q.side === "賣") {
        const held = E.sharesHeldOn(result.trades, result.market, symbol, day);
        if (qty > held + 1e-6) issues.push(`${slash(day)} 當天你只持有 ${fmt(held)} 股 ${symbol}，卻要賣出 ${fmt(qty)} 股。`);
      }
      const sideEn = q.side === "賣" ? "sell" : "buy";
      if (result.trades.some((t) => t.date === day && t.symbol === symbol && t.side === sideEn && t.shares === qty && Math.abs(t.price - price) < 1e-9))
        issues.push("已經有一筆一模一樣的交易（同日期、代號、買賣、股數、價格）。");
      if (issues.length) {
        ui.qaConfirm = sig;
        return fail("warn", issues.join(" ") + " 如果確定沒錯，請再按一次「新增這筆交易」。");
      }
    }
    ui.qaConfirm = null;
    const name = lookupName(symbol);
    db.trades.push({ 日期: day, 代號: symbol, 名稱: name, 買賣: q.side, 股數: String(qty), 價格: String(price),
      手續費: feeVal === null ? "" : String(feeVal), 交易稅: "", 備註: "" });
    pushRecent(symbol); // 會順便存檔
    ui.qaMsg = ["ok", `已新增：${q.side} ${symbol} ${name} ${qty} 股 @ ${q.price}`];
    Object.assign(q, { symbol: "", price: "", shares: "", fee: "" });
    recompute();
  }

  // 一筆交易算出來的金額（手續費、交易稅沒填就自動算）
  function rowValues(r) {
    const s = db.settings;
    const symbol = String(r["代號"]).trim().toUpperCase();
    const shares = Math.trunc(E.toNumber(r["股數"])), price = E.toNumber(r["價格"]);
    if (!Number.isFinite(shares) || !Number.isFinite(price)) return { symbol, shares: 0, price: 0, amount: 0, fee: 0, tax: 0, isSell: false };
    const amount = Math.floor(shares * price + 1e-9);
    const isSell = ["賣", "賣出"].includes(String(r["買賣"]).trim());
    const fee = E.isBlank(r["手續費"]) ? E.calcFee(amount, shares, s) : E.toNumber(r["手續費"]);
    const tax = !isSell ? 0 : E.isBlank(r["交易稅"]) ? E.calcTax(amount, symbol, s) : E.toNumber(r["交易稅"]);
    return { symbol, shares, price, amount, fee, tax, isSell };
  }

  function renderTrades(el) {
    const q = ui.qa;
    const radio = (v, c, label) => `<label class="${c} ${q.side === v ? "on" : ""}"><input type="radio" name="qa-side" value="${v}" ${q.side === v ? "checked" : ""}>${label}</label>`;
    el.innerHTML = `<div class="trades2"><section class="card quickadd"><div class="card-h"><b>新增交易</b></div>
      <div class="seg side" data-slide="side">${radio("買", "buy", "買進")}
        ${radio("賣", "sell", "賣出")}</div>
      <div class="form-grid qa1">
        <label class="f">日期<input type="date" id="qa-date" value="${esc(q.date)}"></label>
        <label class="f">代號<input id="qa-symbol" list="recent-list" autocomplete="off" placeholder="${isMobile() ? "例如 2330" : "輸入代號，或點選最近搜尋"}" value="${esc(q.symbol)}">
          <datalist id="recent-list">${db.recent.map((c) => `<option value="${esc(c)}">${esc(c)}  ${esc(lookupName(c))}</option>`).join("")}</datalist></label>
        <label class="f">名稱（自動帶出）<input id="qa-name" readonly tabindex="-1" value="${esc(nameOrMissing((q.symbol || "").trim().toUpperCase()))}"></label>
      </div>
      <div class="form-grid qa2">
        <label class="f">成交價<input type="number" id="qa-price" min="0" step="0.01" placeholder="例如 1450.00" value="${esc(q.price)}"></label>
        <label class="f">股數（1 張 = 1000 股）<input type="number" id="qa-shares" min="1" step="1" placeholder="例如 1000" value="${esc(q.shares)}"></label>
        <label class="f">手續費（留空自動計算）<input id="qa-fee" value="${esc(q.fee)}"></label>
      </div>
      <div class="qa-go"><button class="btn primary wide" id="qa-add">${icon("plus")}新增這筆交易</button></div>
      ${msgBox(ui.qaMsg)}</section>
      <section class="card"><div id="all-trades"></div></section></div>`;
    ui.qaMsg = null;
    for (const k of ["date", "price", "shares", "fee"]) on($(`#qa-${k}`, el), "input", (e) => { q[k] = e.target.value; });
    onAll('input[name="qa-side"]', el, "change", (r) => {
      q.side = r.value;
      $$(".seg.side label", el).forEach((l) => l.classList.toggle("on", l.contains(r)));
      slideTo($(".seg.side", el));
    });
    const symEl = $("#qa-symbol", el);
    const onSym = () => { // 從清單選的會是「2330  台積電」，只留代號
      const c = firstWord(symEl.value);
      q.symbol = symEl.value = c;
      $("#qa-name", el).value = nameOrMissing(c);
      if (c && lookupName(c)) pushRecent(c);
    };
    symEl.addEventListener("change", onSym);
    symEl.addEventListener("input", () => { q.symbol = symEl.value; });
    on($("#qa-add", el), "click", () => { if (document.activeElement === symEl) onSym(); addTrade(); });
    renderAllTrades($("#all-trades", el));
  }

  // 編輯中的那一筆：欄位的值（電腦版表格、手機版卡片共用）
  function editFields(r, v) {
    const intOrBlank = (x) => (E.isBlank(x) ? "" : Math.trunc(E.toNumber(x)));
    const shares = Math.max(v.shares, 1);
    return { date: esc(E.normDate(r["日期"]) || ""), symbol: esc(v.symbol), name: esc(nameOrMissing(v.symbol)), price: v.price, shares,
      fee: intOrBlank(r["手續費"]), tax: intOrBlank(r["交易稅"]), amount: fmt(v.price * shares),
      side: `<option ${v.isSell ? "" : "selected"}>買</option><option ${v.isSell ? "selected" : ""}>賣</option>` };
  }

  function renderAllTrades(el) {
    const valid = db.trades.map((r, i) => ({ r, i })).filter(({ r }) => !TRADE_COLUMNS.every((k) => E.isBlank(r[k])));
    let h = '<div class="card-h"><b>全部交易</b></div>';
    if (ui.lastDeleted) {
      const d = ui.lastDeleted;
      h += `<div class="msg info"><div class="row"><span>已刪除：${esc(d["日期"])} ${esc(d["買賣"])} ${esc(d["代號"])} ${fmt(E.toNumber(d["股數"]))} 股 @ ${esc(d["價格"])}</span>
        <button class="btn" id="undo">${icon("undo")}復原這筆</button></div></div>`;
    }
    const bindUndo = () => on($("#undo", el), "click", () => { db.trades.push(ui.lastDeleted); ui.lastDeleted = null; saveDB(); recompute(); });
    if (!valid.length) { el.innerHTML = h + '<p class="caption">尚無交易。</p>'; bindUndo(); return; }
    h += msgBox(ui.editMsg) + (ui.editDone ? msgBox(["ok", ui.editDone]) : "");
    ui.editMsg = null; ui.editDone = null;

    const symOf = (r) => String(r["代號"]).trim().toUpperCase();
    const nameOf = (r) => (E.isBlank(r["名稱"]) ? names[symOf(r)] || "" : String(r["名稱"]));
    const filtering = ui.fSym.length || ui.fName.length;
    // 日期由新到舊；同一天內，後輸入的排上面
    const shown = valid.filter(({ r }) => (!ui.fSym.length || ui.fSym.includes(symOf(r))) && (!ui.fName.length || ui.fName.includes(nameOf(r))))
      .reverse().map((x, k) => ({ ...x, k, d: E.normDate(x.r["日期"]) }))
      .sort((a, b) => (a.d === b.d ? a.k - b.k : a.d === null ? 1 : b.d === null ? -1 : a.d < b.d ? 1 : -1));
    if (filtering) h += `<p class="caption">篩選中：顯示 ${shown.length} / ${valid.length} 筆</p>`;

    const pageSize = ui.pgSize === "全部" ? Math.max(shown.length, 1) : ui.pgSize;
    const nPages = Math.max(Math.ceil(shown.length / pageSize), 1);
    ui.pgNo = Math.min(Math.max(ui.pgNo, 1), nPages);
    const page = shown.slice((ui.pgNo - 1) * pageSize, ui.pgNo * pageSize);
    const firstI = shown.length ? (ui.pgNo - 1) * pageSize + 1 : 0, lastI = Math.min(ui.pgNo * pageSize, shown.length);
    const totalTxt = shown.length === valid.length ? `共 <b>${valid.length}</b> 筆交易` : `篩選後 <b>${shown.length}</b> 筆 / 共 ${valid.length} 筆交易`;
    const stepBtns = [`<button class="btn" data-step="-1" ${ui.pgNo <= 1 ? "disabled" : ""}>${icon("left")}上一頁</button>`,
      `<button class="btn" data-step="1" ${ui.pgNo >= nPages ? "disabled" : ""}>下一頁${icon("right")}</button>`];
    const pager = () => `<div class="pager">
      <label class="f">每頁筆數<select data-pgsize>${[30, 50, 100, "全部"].map((v) => `<option ${String(v) === String(ui.pgSize) ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      ${stepBtns[0]}
      <label class="f">頁數（共 ${nPages} 頁）<select data-pgno>${Array.from({ length: nPages }, (_, k) => `<option value="${k + 1}" ${k + 1 === ui.pgNo ? "selected" : ""}>第 ${k + 1} 頁</option>`).join("")}</select></label>
      ${stepBtns[1]}
      <span class="count">${totalTxt}　・　目前顯示第 ${firstI}–${lastI} 筆</span></div>`;

    const filterHead = (key, label, options, chosen) => `<span class="th-filter"><button data-filter="${key}">${icon("filter")}${label}${chosen.length ? ` (${chosen.length})` : ""}</button>
      ${ui.openFilter === key ? `<div class="popover"><div class="pop-actions"><button data-fclear="${key}">全部顯示</button><button data-fclose>關閉</button></div>
        ${options.map((o) => `<label><input type="checkbox" data-fopt="${key}" value="${esc(o)}" ${chosen.includes(o) ? "checked" : ""}>${esc(o)}</label>`).join("")}</div>` : ""}</span>`;
    const symHead = filterHead("sym", "代號", [...new Set(valid.map(({ r }) => symOf(r)))].sort(), ui.fSym);
    const nameHead = filterHead("name", "名稱", [...new Set(valid.map(({ r }) => nameOf(r)).filter((n) => n))].sort(), ui.fName);
    const editing = ui.editing, lock = editing !== null ? "disabled" : "";
    const actBtn = (kind, i) => kind === "edit"
      ? `<button class="icon-btn" data-edit="${i}" title="編輯這筆" ${lock}>${icon("edit")}</button>`
      : `<button class="icon-btn" data-del="${i}" title="刪除這筆" ${lock}>${icon("trash")}</button>`;

    if (isMobile()) {
      const pagerM = `<div class="pager-m">${stepBtns[0]}<span>第 ${ui.pgNo} / ${nPages} 頁</span>${stepBtns[1]}</div>`;
      h += `<div class="tfilter">${symHead}${nameHead}<span class="count">${totalTxt}</span></div>${pagerM}<div class="tlist">`;
      for (const { r, i } of page) {
        const v = rowValues(r);
        if (i === editing) {
          const f = editFields(r, v);
          h += `<div class="tcard edit"><div class="form-grid qa-m">
            <label class="f">日期<input type="date" id="ed-date" value="${f.date}"></label>
            <label class="f">買賣<select id="ed-side">${f.side}</select></label>
            <label class="f">代號<input id="ed-symbol" value="${f.symbol}"></label>
            <div class="f">名稱<div class="ro" id="ed-name">${f.name}</div></div>
            <label class="f">價格<input type="number" inputmode="decimal" id="ed-price" min="0" step="0.01" value="${f.price}"></label>
            <label class="f">股數<input type="number" inputmode="numeric" id="ed-shares" min="1" step="1" value="${f.shares}"></label>
            <label class="f">手續費<input type="number" inputmode="numeric" id="ed-fee" min="0" step="1" placeholder="自動" value="${f.fee}"></label>
            <label class="f">交易稅<input type="number" inputmode="numeric" id="ed-tax" min="0" step="1" placeholder="自動" value="${f.tax}"></label>
            </div><div class="hc-sub ed-amt">成交金額 <span id="ed-amount">${f.amount}</span></div>
            <div class="row-btns"><button class="btn primary" id="ed-save">${icon("check")}儲存</button><button class="btn" id="ed-cancel">${icon("x")}取消</button></div></div>`;
          continue;
        }
        h += `<div class="tcard"><div class="tc-main">
            <div class="tc-l1"><span class="side ${v.isSell ? "down" : "up"}">${esc(r["買賣"])}</span><b>${esc(nameOf(r) || v.symbol)}</b><span class="hc-sub">${esc(v.symbol)}</span></div>
            <div class="tc-l2 num">${esc(r["日期"])}　${fmt(v.price, 2)} × ${fmt(v.shares)} 股 = ${fmt(v.amount)}</div>
            <div class="hc-sub num">手續費 ${fmt(v.fee)}${v.isSell ? `・交易稅 ${fmt(v.tax)}` : ""}</div></div>
          <div class="tc-act">${actBtn("edit", i)}${actBtn("del", i)}</div></div>`;
      }
      h += "</div>" + pagerM;
    } else {
      h += pager() + `<div class="tscroll"><table class="grid trades num"><thead><tr><th>日期</th><th>${symHead}</th><th>${nameHead}</th>
        <th>買賣</th><th>價格</th><th>股數</th><th>成交金額</th><th>手續費</th><th>交易稅</th><th>刪除</th><th>編輯</th></tr></thead><tbody>`;
      for (const { r, i } of page) {
        const v = rowValues(r);
        if (i === editing) {
          const f = editFields(r, v);
          h += `<tr class="edit" data-row="${i}"><td><input type="date" id="ed-date" value="${f.date}"></td>
            <td><input id="ed-symbol" value="${f.symbol}"></td><td class="l" id="ed-name">${f.name}</td>
            <td><select id="ed-side">${f.side}</select></td>
            <td><input type="number" id="ed-price" min="0" step="0.01" value="${f.price}"></td>
            <td><input type="number" id="ed-shares" min="1" step="1" value="${f.shares}"></td>
            <td id="ed-amount">${f.amount}</td>
            <td><input type="number" id="ed-fee" min="0" step="1" placeholder="自動" value="${f.fee}"></td>
            <td><input type="number" id="ed-tax" min="0" step="1" placeholder="自動" value="${f.tax}"></td>
            <td class="c"><button class="icon-btn" id="ed-save" title="儲存這筆修改">${icon("check")}</button></td>
            <td class="c"><button class="icon-btn" id="ed-cancel" title="取消修改">${icon("x")}</button></td></tr>`;
          continue;
        }
        h += `<tr><td class="l">${esc(r["日期"])}</td><td class="l">${esc(v.symbol)}</td><td class="l">${esc(nameOf(r))}</td>
          <td class="c ${v.isSell ? "down" : "up"}">${esc(r["買賣"])}</td><td>${fmt(v.price, 2)}</td><td>${fmt(v.shares)}</td>
          <td>${fmt(v.amount)}</td><td>${fmt(v.fee)}</td><td>${fmt(v.tax)}</td>
          <td class="c">${actBtn("del", i)}</td><td class="c">${actBtn("edit", i)}</td></tr>`;
      }
      h += "</tbody></table></div>" + pager();
    }
    el.innerHTML = h;
    bindUndo();

    const list = (key) => (key === "sym" ? ui.fSym : ui.fName);
    onAll("[data-pgsize]", el, "change", (s) => { ui.pgSize = s.value === "全部" ? "全部" : Number(s.value); ui.pgNo = 1; render(); });
    onAll("[data-pgno]", el, "change", (s) => { ui.pgNo = Number(s.value); render(); });
    onAll("[data-step]", el, "click", (b) => { ui.pgNo += Number(b.dataset.step); render(); });
    onAll("[data-filter]", el, "click", (b, e) => { e.stopPropagation(); ui.openFilter = ui.openFilter === b.dataset.filter ? null : b.dataset.filter; render(); });
    onAll("[data-fclose]", el, "click", () => { ui.openFilter = null; render(); });
    onAll("[data-fclear]", el, "click", (b) => { list(b.dataset.fclear).length = 0; ui.pgNo = 1; render(); });
    onAll("[data-fopt]", el, "change", (c) => {
      const l = list(c.dataset.fopt), k = l.indexOf(c.value);
      if (c.checked && k < 0) l.push(c.value);
      if (!c.checked && k >= 0) l.splice(k, 1);
      ui.pgNo = 1; render();
    });
    onAll("[data-del]", el, "click", (b) => deleteRow(Number(b.dataset.del)));
    onAll("[data-edit]", el, "click", (b) => { ui.editing = Number(b.dataset.edit); ui.edConfirm = null; render(); });
    if (editing !== null && $("#ed-save", el)) {
      const upd = () => {
        $("#ed-name", el).textContent = nameOrMissing($("#ed-symbol", el).value.trim().toUpperCase());
        $("#ed-amount", el).textContent = fmt((Number($("#ed-price", el).value) || 0) * (Number($("#ed-shares", el).value) || 0));
      };
      ["#ed-symbol", "#ed-price", "#ed-shares"].forEach((id) => $(id, el).addEventListener("input", upd));
      on($("#ed-save", el), "click", () => saveEdit(editing, el));
      on($("#ed-cancel", el), "click", () => { ui.editing = null; render(); });
    }
  }

  function deleteRow(i) {
    ui.lastDeleted = { ...db.trades[i] };
    db.trades.splice(i, 1);
    saveDB();
    recompute();
  }

  function saveEdit(i, el) {
    const val = (id) => $(id, el).value.trim();
    const fail = (text) => { ui.editMsg = ["error", text]; render(); };
    const code = firstWord(val("#ed-symbol")), price = val("#ed-price"), shares = val("#ed-shares");
    if (!code || !Number(price) || !Number(shares)) return fail("代號、價格、股數都要填。");
    if (!E.isValidSymbol(code)) return fail(`代號「${code}」格式不正確（例如 2330、00631L）。`);
    const day = E.normDate(val("#ed-date")), side = val("#ed-side");
    if (!day) return fail("日期不正確。");
    const fee = val("#ed-fee"), tax = val("#ed-tax");
    for (const [lbl, v] of [["手續費", fee], ["交易稅", tax]]) {
      try { E.parseAmount(v); } catch (e) { return fail(`${lbl}「${v}」不正確：請填 0 以上的數字，或留空自動計算。`); }
    }
    const qty = Math.trunc(Number(shares));
    const sig = JSON.stringify([i, day, code, side, qty, Number(price)]);
    if (side === "賣" && ui.edConfirm !== sig) {
      const held = E.sharesHeldOn(result.trades, result.market, code, day, i);
      if (qty > held + 1e-6) {
        ui.edConfirm = sig;
        ui.editMsg = ["warn", `${slash(day)} 當天你只持有 ${fmt(held)} 股 ${code}，卻要賣出 ${fmt(qty)} 股。如果確定沒錯，請再按一次勾勾儲存。`];
        return; // 保留畫面上正在改的值，再按一次才存
      }
    }
    ui.edConfirm = null;
    const old = db.trades[i];
    const name = lookupName(code) || (String(old["代號"]).toUpperCase() === code ? old["名稱"] : "");
    db.trades[i] = { ...old, 日期: day, 代號: code, 名稱: name, 買賣: side, 價格: String(Number(price)), 股數: String(qty), 手續費: fee, 交易稅: tax };
    saveDB();
    ui.editing = null;
    ui.editDone = `已更新：${day} ${side} ${code} ${qty} 股 @ ${price}`;
    recompute();
  }

  // ------------------------------------------------------------ 股利（在「持股」分頁裡切換）
  function renderDivs(el) {
    if (!ui.divDraft) ui.divDraft = db.dividends.map((r) => ({ ...r }));
    const rows = ui.divDraft, kn = knownNames();
    const log = result.divLog.slice().reverse();
    const now = taipeiNow().date;
    const yearLog = log.filter((x) => String(x["日期"]).startsWith(now.slice(0, 4)));
    const yearSum = divThisYear();
    const months = [];
    for (let i = 5; i >= 0; i--) { // 最近 6 個月
      const ym = new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7) - 1 - i, 1)).toISOString().slice(0, 7);
      months.push([`${+ym.slice(5)}月`, divTotal(log, ym)]);
    }
    const mx = Math.max(...months.map((m) => m[1]), 1);
    const nm = (c) => esc(names[c] || kn[c] || "") || esc(c);
    const input = (k, i, extra = "") => `<input ${extra} data-dv="${i}" data-k="${k}" value="${esc(k === "日期" ? E.normDate(rows[i][k]) || "" : rows[i][k])}">`;
    el.innerHTML = `<div class="divs2"><div class="dv-l">
      <section class="card hero2"><div class="h-l"><span>今年已領股利</span><span>扣匯費、二代健保（估算）</span></div>
        <div class="big num ${cls(yearSum)}">${signed(yearSum)}</div>
        <div class="hs-sub">今年共 ${yearLog.length} 筆${yearLog.length ? `・最近一筆 ${slash(String(yearLog[0]["日期"]).slice(5))} ${nm(yearLog[0]["代號"])}` : ""}</div>
        <div class="mbars">${months.map(([m, v]) => `<div title="${m} ${fmt(v)}"><i class="${v > 0 ? "" : "nil"}" style="height:${v > 0 ? Math.max(4, 50 * v / mx).toFixed(0) : 2}px"></i>${m}</div>`).join("")}</div></section>
      <section class="card"><div class="card-h"><b>手動股利紀錄</b><span>${rows.length} 筆</span></div>
        <div class="tscroll"><table class="grid divs"><thead><tr><th>日期</th><th>代號</th><th>實收金額</th><th>備註</th><th>刪除</th></tr></thead><tbody>
        ${rows.map((r, k) => `<tr><td>${input("日期", k, 'type="date"')}</td><td>${input("代號", k)}</td>
          <td>${input("實收金額", k, 'type="number" min="0" step="1"')}</td><td>${input("備註", k)}</td>
          <td class="c"><button class="icon-btn" data-dvdel="${k}" title="刪除這列">${icon("trash")}</button></td></tr>`).join("")}
        ${rows.length ? "" : '<tr><td colspan="5" class="c muted">沒有手動股利紀錄</td></tr>'}
        </tbody></table></div>
        <p class="caption">某檔股票想用實際入帳金額時再新增；只要該代號有手動紀錄，該代號就不再自動估算。</p>
        <div class="btn-row"><button class="btn" id="dv-add">${icon("plus")}新增一列</button>
          <button class="btn primary" id="dv-save">${icon("save")}儲存股利紀錄</button></div>${msgBox(ui.divMsg)}</section>
      </div>
      <section class="card dv-r"><div class="card-h"><b>已計入的股利</b><span>新到舊・共 ${log.length} 筆</span></div>
        ${log.length ? `<div class="llist">${log.map((x) => `<div class="lrow"><div class="t"><b>${nm(x["代號"])} <small class="inl num">${esc(x["代號"])}</small></b>
          <small class="num">${slash(String(x["日期"]))}${x["每股"] === null ? "" : `・每股 ${+Number(x["每股"]).toFixed(4)} × ${fmt(x["持股"])} 股`}</small></div>
          <div class="v num"><b class="${cls(x["實收(估)"])}">${signed(x["實收(估)"])}</b><span class="src">${x["來源"] === "手動" ? "手動" : "自動估算"}</span></div></div>`).join("")}</div>`
          : '<p class="caption">還沒有計入任何股利。</p>'}
        <p class="caption">預設會依證交所、櫃買中心的除息資料 × 你的持股自動估算現金股利（扣匯費 10 元、單筆滿 2 萬扣二代健保 2.11%），記在除息日。</p></section></div>`;
    ui.divMsg = null;
    onAll("[data-dv]", el, "input", (inp) => { rows[Number(inp.dataset.dv)][inp.dataset.k] = inp.value; });
    onAll("[data-dvdel]", el, "click", (b) => { rows.splice(Number(b.dataset.dvdel), 1); render(); });
    on($("#dv-add", el), "click", () => { rows.push({ 日期: taipeiNow().date, 代號: "", 實收金額: "", 備註: "" }); render(); });
    on($("#dv-save", el), "click", () => {
      const out = [];
      for (const r of rows) {
        if (DIV_COLUMNS.every((k) => E.isBlank(r[k]))) continue;
        const d = E.normDate(r["日期"]), c = String(r["代號"] || "").trim().toUpperCase(), a = E.toNumber(r["實收金額"]);
        if (!d || !E.isValidSymbol(c) || !(a >= 0)) { ui.divMsg = ["error", "每一列都要填日期、正確的代號（例如 2330）和 0 以上的實收金額。"]; return render(); }
        out.push({ 日期: d, 代號: c, 實收金額: String(a), 備註: String(r["備註"] || "") });
      }
      db.dividends = out;
      saveDB();
      ui.divDraft = null;
      ui.divMsg = ["ok", "已儲存！"];
      recompute();
    });
  }

  // ------------------------------------------------------------ 設定、備份（iOS 設定那種分組清單，數字直接改）
  // 數字設定：[最小, 最大, 間隔, 是否取整數]
  const NUM_SETTINGS = {
    fee_discount: [0, 1, 0.01], min_fee_lot: [0, 100, 1, true], min_fee_odd: [0, 100, 1, true],
    stock_tax: [0, 0.01, 0.0005], etf_tax: [0, 0.01, 0.0005], bond_etf_tax: [0, 0.01, 0.0005], chart_y_step: [0, 1e7, 10000, true],
  };
  const fmtTime = (iso, opts) => new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hourCycle: "h23", ...opts }).format(new Date(iso));

  function renderSettings(el) {
    if (!ui.setDraft) ui.setDraft = { ...db.settings };
    const s = ui.setDraft;
    const lastTxt = db.lastBackup ? fmtTime(db.lastBackup, { dateStyle: "medium", timeStyle: "short" }) + "（台灣時間）" : "還沒有下載過";
    const row = (label, sub, input) => `<label class="sr"><span>${label}${sub ? `<small>${sub}</small>` : ""}</span>${input}</label>`;
    const num = (k) => { const [min, max, step] = NUM_SETTINGS[k]; return `<input type="number" inputmode="decimal" data-set="${k}" min="${min}" max="${max}" step="${step}" value="${s[k]}">`; };
    const avg = s.cost_method === "average";
    el.innerHTML = `<div class="set2"><div>
      <div class="gt">手續費</div><section class="card grp">
        ${row("手續費折扣", "6 折填 0.6，2.8 折填 0.28，沒折扣填 1", num("fee_discount"))}
        ${row("整股最低手續費", "元", num("min_fee_lot"))}
        ${row("零股最低手續費", "元", num("min_fee_odd"))}</section>
      <div class="gt">證交稅</div><section class="card grp">
        ${row("股票", "", num("stock_tax"))}
        ${row("ETF", "00 開頭", num("etf_tax"))}
        ${row("債券 ETF", "00 開頭、B 結尾", num("bond_etf_tax"))}</section>
      <p class="caption gcap">當沖、或其他特殊稅率，請直接在交易紀錄的「交易稅」欄填實際金額。</p>
      <div class="gt">計算</div><section class="card grp">
        <div class="sr"><span>成本計算<small>先進先出與元大 app 相同</small></span><div class="seg2" data-slide="cm">
          <label class="${avg ? "" : "on"}"><input type="radio" name="cm" value="fifo" ${avg ? "" : "checked"}>先進先出</label>
          <label class="${avg ? "on" : ""}"><input type="radio" name="cm" value="average" ${avg ? "checked" : ""}>移動平均</label></div></div>
        ${row("自動估算現金股利", "", `<input type="checkbox" class="sw" id="autodiv" ${s.auto_dividends ? "checked" : ""}>`)}
        ${row("損益圖 Y 軸級距", "元，填 0＝自動", num("chart_y_step"))}</section>
      <button class="btn primary wide" id="set-save">${icon("save")}儲存設定</button>${msgBox(ui.setMsg)}
      </div><div>
      <div class="gt">資料備份</div><section class="card grp pad">
        ${syncOn() ? `<p>已開啟雲端同步：你的交易紀錄、股利、設定存在這個瀏覽器，<b>也存在你的 Private repo</b>（${esc(sync.repo)}），每次存檔都有版本紀錄。下面的備份是額外的保險。</p>`
          : "<p>你的交易紀錄、股利、設定<b>只存在這台電腦的這個瀏覽器裡</b>，不會上傳到任何地方。換電腦、換瀏覽器，或清除瀏覽器的網站資料，資料就會不見，請定期下載備份，或開啟下面的雲端同步。</p>"}
        <p class="caption">上次備份：${lastTxt}　・　目前有 ${db.trades.length} 筆交易、${db.dividends.length} 筆手動股利</p>
        <div class="btn-row"><button class="btn" id="bk-down">${icon("download")}下載備份</button>
          <button class="btn" id="bk-up">${icon("upload")}匯入備份</button><input type="file" id="bk-file" accept=".json,.csv,application/json,text/csv" class="hidden"></div>
        <p class="caption">匯入備份會用檔案裡的資料<b>取代</b>目前的資料。也可以匯入舊版網站的交易紀錄 trades.csv（只取代交易紀錄）。</p>
        ${msgBox(ui.backupMsg)}</section>
      <div class="gt">雲端同步（電腦、手機共用資料）</div><section class="card grp pad">${syncSection()}</section>
      </div></div>`;
    ui.setMsg = null; ui.backupMsg = null; ui.syncMsg = null;
    bindSync(el);
    onAll("[data-set]", el, "input", (inp) => { s[inp.dataset.set] = inp.value === "" ? "" : Number(inp.value); });
    onAll('input[name="cm"]', el, "change", (r) => {
      s.cost_method = r.value;
      $$(".seg2 label", el).forEach((l) => l.classList.toggle("on", l.contains(r)));
      slideTo($(".seg2", el));
    });
    on($("#autodiv", el), "change", (e) => { s.auto_dividends = e.target.checked; });
    on($("#set-save", el), "click", () => {
      for (const [k, [lo, hi]] of Object.entries(NUM_SETTINGS)) {
        if (!isNum(s[k]) || s[k] < lo || s[k] > hi) { ui.setMsg = ["error", "有欄位的數字不在允許的範圍內，請檢查。"]; return render(); }
      }
      for (const [k, [, , , int]] of Object.entries(NUM_SETTINGS)) if (int) s[k] = Math.trunc(s[k]);
      db.settings = { ...db.settings, ...s };
      saveDB();
      ui.setDraft = null;
      ui.setMsg = ["ok", "已儲存！"];
      recompute();
    });
    on($("#bk-down", el), "click", downloadBackup);
    on($("#bk-up", el), "click", () => $("#bk-file", el).click());
    on($("#bk-file", el), "change", (e) => { const f = e.target.files[0]; if (f) importFile(f); e.target.value = ""; });
  }

  function downloadBackup() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([backupJSON()], { type: "application/json" }));
    a.download = `台股損益備份-${taipeiNow().stamp}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    db.lastBackup = new Date().toISOString();
    saveDB();
    ui.backupMsg = ["ok", `已下載備份（${a.download}），請把檔案存在安全的地方。`];
    render();
  }

  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(f); f = ""; }
      else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
      else f += ch;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    if (!rows.length) return [];
    const head = rows[0].map((h) => h.trim());
    return rows.slice(1).filter((r) => r.some((x) => x.trim() !== "")).map((r) => Object.fromEntries(head.map((h, k) => [h, r[k] ?? ""])));
  }

  async function importFile(file) {
    const text = await file.text();
    let next;
    try {
      if (/\.csv$/i.test(file.name) || !text.trim().startsWith("{")) {
        const rows = parseCSV(text);
        if (!rows.length || !("日期" in rows[0]) || !("代號" in rows[0])) throw new Error("CSV 第一列要有「日期」「代號」等欄位名稱");
        next = normDB({ ...db, trades: rows });
      } else {
        const j = JSON.parse(text);
        if (!Array.isArray(j.trades)) throw new Error("檔案裡沒有交易紀錄");
        next = normDB({ ...j, lastBackup: new Date().toISOString() });
      }
    } catch (e) {
      ui.backupMsg = ["error", `無法匯入「${file.name}」：${e.message}`];
      return render();
    }
    if (!confirm(`匯入後會取代目前的資料：\n目前 ${db.trades.length} 筆交易 → 匯入 ${next.trades.length} 筆交易。\n確定要匯入嗎？`)) return;
    db = next;
    saveDB();
    resetDrafts();
    Object.assign(ui, { fSym: [], fName: [], backupMsg: ["ok", `已匯入 ${db.trades.length} 筆交易、${db.dividends.length} 筆手動股利。`] });
    recompute();
  }

  // ------------------------------------------------------------ 盤中自動更新
  // 平日 09:00–15:30（台灣時間）網頁開著時，每分鐘檢查一次：盤中每 2 分鐘拿一次即時價，10 分鐘分組換了就重新算
  setInterval(() => {
    const t = taipeiNow(), m = t.hh * 60 + t.mm;
    if (t.weekday >= 5 || m < 9 * 60 || m >= 15 * 60 + 30 || !result || !db.trades.length) return;
    if (document.visibilityState !== "visible" || ui.editing !== null || isTyping()) return; // 正在輸入時先不要重畫
    const liveDue = m < 13 * 60 + 35 && Date.now() - liveAt >= 2 * 60000;
    if (liveDue || tenMinBucket() !== ui.loadedBucket) recompute(true);
  }, 60000);

  // 點進數字／文字欄位時整格選起來，直接打字就會取代舊的值（不用先把游標移到最右邊）。
  // 手機點下去的那一下會把游標放在點到的位置、蓋掉選取，所以放開手指時再選一次。
  const SELECT_ON_FOCUS = 'input[type="number"], input[type="text"], input:not([type])';
  let justFocused = null;
  const selectAll = (el) => { try { el.select(); } catch (e) { /* 這種欄位不能選取就算了 */ } };
  document.addEventListener("focusin", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || el.readOnly || !el.matches(SELECT_ON_FOCUS)) return;
    justFocused = el;
    setTimeout(() => { if (document.activeElement === el) selectAll(el); }, 0);
  });
  document.addEventListener("mouseup", (e) => {
    if (justFocused && e.target === justFocused) { e.preventDefault(); selectAll(justFocused); }
    justFocused = null;
  });
  document.addEventListener("touchend", (e) => {
    if (justFocused && e.target === justFocused) setTimeout(() => selectAll(e.target), 0);
    justFocused = null;
  });

  // 點表頭篩選以外的地方就關掉篩選視窗
  document.addEventListener("click", (e) => {
    if (ui.openFilter && !e.target.closest(".th-filter")) { ui.openFilter = null; render(); }
  });

  // 同一個瀏覽器開了好幾個分頁：另一個分頁改了資料就跟著更新
  window.addEventListener("storage", (e) => {
    if (e.key === STORE_KEY) { db = loadDB(); recompute(); }
    if (e.key === SYNC_KEY) { sync = readJSON(SYNC_KEY, {}); renderSyncStatus(); }
  });

  // ------------------------------------------------------------ 雲端同步（GitHub Private repo）
  // 資料存在使用者自己的 Private repo 裡的 data.json；repo 名稱和通行碼只存在這台裝置的瀏覽器，不在程式碼裡。
  // 每次存檔＝一個 commit（自動有版本歷史）；用 sha 判斷另一台裝置有沒有先改過，避免互相蓋掉。
  const SYNC_FILE = "data.json";
  const SYNC = { state: "off", error: null, conflict: null, pending: null }; // state：off／idle／busy／error／conflict
  let sync = readJSON(SYNC_KEY, {}); // { repo, token, sha, dirty, last }
  const syncOn = () => !!(sync.repo && sync.token);
  if (syncOn()) SYNC.state = "idle";
  function saveSync() {
    const { repo, token, sha, dirty, last } = sync;
    localStorage.setItem(SYNC_KEY, JSON.stringify({ repo, token, sha, dirty, last }));
  }
  const nowISO = () => new Date().toISOString();

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const b64decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

  async function ghFetch(path, token, opts = {}) {
    try {
      return await fetch(`https://api.github.com/repos/${path}`, { cache: "no-store", ...opts,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
          ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) } });
    } catch (e) { throw new Error("連不上 GitHub，請檢查網路"); }
  }
  function ghError(status) {
    if (status === 401) return "通行碼不正確或已經過期，請到「設定」重新填一組";
    if (status === 403) return "通行碼的權限不夠（Contents 要選 Read and write），或 GitHub 暫時限制查詢次數";
    if (status === 404) return "找不到這個 repo，或通行碼沒有這個 repo 的權限";
    return `GitHub 回應錯誤（${status}）`;
  }
  async function fetchRemote(repo, token) {
    const path = `${repo}/contents/${SYNC_FILE}`;
    const r = await ghFetch(path, token);
    if (r.status === 404) { // 檔案還沒有：確認 repo 本身讀得到
      const rr = await ghFetch(repo, token);
      if (rr.ok) return { exists: false, sha: null, data: null };
      throw new Error(ghError(rr.status));
    }
    if (!r.ok) throw new Error(ghError(r.status));
    const j = await r.json();
    let text = j.content ? b64decode(j.content) : "";
    if (!text) text = await (await ghFetch(path, token, { headers: { Accept: "application/vnd.github.raw+json" } })).text(); // 超過 1MB 要另外抓原始內容
    try { return { exists: true, sha: j.sha, data: JSON.parse(text) }; } catch (e) { throw new Error("雲端的 data.json 格式不對"); }
  }
  async function pushRemote() {
    const t = taipeiNow();
    const body = { message: `更新資料 ${t.date} ${t.time}（台灣時間）`, content: b64encode(backupJSON()) };
    if (sync.sha) body.sha = sync.sha;
    const r = await ghFetch(`${sync.repo}/contents/${SYNC_FILE}`, sync.token, { method: "PUT", body: JSON.stringify(body) });
    if (r.status === 409 || r.status === 422) return "conflict";
    if (!r.ok) throw new Error(ghError(r.status));
    sync.sha = (await r.json()).content.sha;
    return "ok";
  }

  function applyRemote(remote) {
    db = normDB({ ...remote.data, lastBackup: db.lastBackup });
    localStorage.setItem(STORE_KEY, JSON.stringify(db)); // 不用 saveDB：這份就是雲端的，不用再上傳
    Object.assign(sync, { sha: remote.sha, dirty: false, last: nowISO() });
    saveSync();
    resetDrafts();
  }
  const sameData = (a) => JSON.stringify([a.trades, a.dividends, a.settings]) === JSON.stringify([db.trades, db.dividends, db.settings]);
  const setConflict = (remote) => Object.assign(SYNC, { state: "conflict", conflict: remote });
  const setError = (e) => Object.assign(SYNC, { state: "error", error: e.message });
  const setIdle = () => Object.assign(SYNC, { state: "idle", error: null });

  // 存檔後 1.2 秒才上傳，連續修改只傳一次
  let pushTimer = null;
  function schedulePush() {
    if (!syncOn()) return;
    sync.dirty = true;
    saveSync();
    clearTimeout(pushTimer);
    pushTimer = setTimeout(doPush, 1200);
    renderSyncStatus();
  }
  async function doPush() {
    if (!syncOn() || SYNC.state === "conflict" || SYNC.state === "busy") return;
    SYNC.state = "busy"; renderSyncStatus();
    try {
      if (await pushRemote() === "ok") {
        Object.assign(sync, { dirty: false, last: nowISO() });
        setIdle();
      } else { // 雲端被別台改過：內容一樣就沒事，不一樣就讓使用者選
        const remote = await fetchRemote(sync.repo, sync.token);
        if (sameData(remote.data || {})) { Object.assign(sync, { sha: remote.sha, dirty: false }); SYNC.state = "idle"; }
        else setConflict(remote);
      }
    } catch (e) { setError(e); }
    saveSync();
    if (SYNC.state === "idle") renderSyncStatus(); else render();
  }
  async function pullRemote() {
    if (!syncOn() || SYNC.state === "busy" || SYNC.state === "conflict") return;
    SYNC.state = "busy"; renderSyncStatus();
    try {
      const remote = await fetchRemote(sync.repo, sync.token);
      setIdle();
      if (!remote.exists || remote.sha === sync.sha) { // 雲端沒變：這台有改的就上傳
        if (!remote.exists) sync.sha = null;
        if (sync.dirty || !remote.exists) return doPush();
        return renderSyncStatus();
      }
      if (sync.dirty && !sameData(remote.data)) { setConflict(remote); return render(); }
      applyRemote(remote);
      await recompute();
    } catch (e) { setError(e); render(); }
  }

  async function connectSync(repo, token) {
    repo = repo.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    token = token.trim();
    const fail = (text) => { ui.syncMsg = ["error", text]; render(); };
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return fail("repo 的格式是「帳號/repo 名稱」，例如 hskwnid006/side_project_stock_data。");
    if (!token) return fail("請貼上通行碼。");
    let remote;
    try { remote = await fetchRemote(repo, token); } catch (e) { return fail(`無法連線：${e.message}`); }
    const localHas = db.trades.length > 0 || db.dividends.length > 0;
    if (remote.exists && localHas && !sameData(remote.data)) { // 兩邊都有資料而且不一樣：讓使用者選
      SYNC.pending = { repo, token, remote };
      return render();
    }
    sync = { repo, token, sha: remote.sha, dirty: false, last: null };
    saveSync();
    setIdle();
    if (remote.exists && !localHas) {
      applyRemote(remote);
      ui.syncMsg = ["ok", `已開始同步，從雲端載入 ${db.trades.length} 筆交易。`];
      await recompute();
    } else if (remote.exists) {
      sync.last = nowISO(); saveSync();
      ui.syncMsg = ["ok", "已開始同步（雲端和這台的資料一樣）。"];
      render();
    } else {
      ui.syncMsg = ["ok", `已開始同步，這台的 ${db.trades.length} 筆交易已上傳到雲端。`];
      sync.dirty = true; saveSync();
      await doPush();
      render();
    }
  }
  async function resolvePending(useCloud) {
    const p = SYNC.pending;
    SYNC.pending = null;
    sync = { repo: p.repo, token: p.token, sha: p.remote.sha, dirty: !useCloud, last: null };
    saveSync();
    SYNC.state = "idle";
    if (useCloud) { applyRemote(p.remote); ui.syncMsg = ["ok", `已開始同步，改用雲端的 ${db.trades.length} 筆交易。`]; await recompute(); }
    else { ui.syncMsg = ["ok", `已開始同步，用這台的 ${db.trades.length} 筆交易覆蓋雲端（雲端舊的資料在 GitHub 的版本歷史裡還找得到）。`]; await doPush(); render(); }
  }
  async function resolveConflict(useCloud) {
    const remote = SYNC.conflict;
    Object.assign(SYNC, { conflict: null, state: "idle" });
    if (useCloud) { applyRemote(remote); await recompute(); }
    else { Object.assign(sync, { sha: remote.sha, dirty: true }); saveSync(); await doPush(); render(); }
  }
  function stopSync() {
    sync = {}; localStorage.removeItem(SYNC_KEY);
    Object.assign(SYNC, { state: "off", error: null, conflict: null, pending: null });
    ui.syncMsg = ["ok", "這台裝置已停止同步，通行碼已經從這台刪除（資料還留在這台和雲端）。"];
    render();
  }

  function syncStatusText() {
    if (!syncOn()) return "";
    if (SYNC.state === "busy") return "雲端同步中…";
    if (SYNC.state === "error") return "雲端同步失敗";
    if (SYNC.state === "conflict") return "雲端同步：等你選擇";
    if (sync.dirty) return "有修改還沒上傳到雲端";
    return `已同步到雲端${sync.last ? `（${fmtTime(sync.last, { hour: "2-digit", minute: "2-digit" })}）` : ""}`;
  }
  const renderSyncStatus = () => $$(".sync-status").forEach((el) => { el.textContent = syncStatusText(); });

  function syncBar() {
    if (SYNC.state === "conflict" && SYNC.conflict) {
      const n = ((SYNC.conflict.data && SYNC.conflict.data.trades) || []).length;
      return `<div class="msg warn"><div class="row"><span>另一台裝置剛更新過雲端的資料（雲端 ${n} 筆交易），這台也有還沒上傳的修改（這台 ${db.trades.length} 筆）。要用哪一邊？</span>
        <span class="acts"><button class="btn" id="sc-cloud">用雲端的資料</button><button class="btn" id="sc-local">用這台的資料覆蓋雲端</button></span></div></div>`;
    }
    if (SYNC.state === "error") {
      return `<div class="msg error"><div class="row"><span>雲端同步失敗：${esc(SYNC.error)}。資料還在這台，恢復後會自動補上傳。</span>
        <button class="btn" id="sc-retry">${icon("refresh")}再試一次</button></div></div>`;
    }
    return "";
  }

  function syncSection() {
    if (SYNC.pending) {
      return `<div class="msg warn">雲端已經有資料（${(SYNC.pending.remote.data.trades || []).length} 筆交易），這台也有資料（${db.trades.length} 筆交易），兩邊不一樣。要用哪一邊？
        <div class="acts top"><button class="btn" id="sp-cloud">用雲端的資料取代這台</button>
        <button class="btn" id="sp-local">用這台的資料覆蓋雲端</button><button class="btn" id="sp-cancel">取消</button></div></div>`;
    }
    if (!syncOn()) {
      return `<p>把資料存在你自己的 <b>Private repo</b>，電腦和手機打開網站都會讀到同一份最新的資料。每次存檔都會在 repo 留一個存檔點，改錯了可以找回以前的資料。</p>
        <p class="caption">repo 名稱和通行碼只會存在這台裝置的瀏覽器裡，不會出現在網站的程式碼中；別人打開網站讀不到你的資料。每台裝置都要設定一次。</p>
        <div class="set-grid">
          <label class="f">Private repo（帳號/repo 名稱）<input id="sy-repo" placeholder="例如 hskwnid006/side_project_stock_data" autocomplete="off" value="${esc(ui.syncRepo)}"></label>
          <label class="f">通行碼（GitHub fine-grained token）<input id="sy-token" type="password" placeholder="github_pat_ 開頭" autocomplete="off"></label></div>
        <div class="acts top"><button class="btn primary" id="sy-connect">${icon("check")}連線並開始同步</button></div>${msgBox(ui.syncMsg)}`;
    }
    return `<p class="caption">狀態：<b class="ink">${esc(syncStatusText())}</b>　・　repo：${esc(sync.repo)}　・　要找以前的資料：到 GitHub 打開這個 repo → data.json → History</p>
      <div class="acts"><button class="btn" id="sy-now">${icon("refresh")}立即同步</button>
      <button class="btn" id="sy-stop">${icon("x")}這台裝置停止同步</button></div>${msgBox(ui.syncMsg)}`;
  }

  function bindSync(root) {
    const click = (id, fn) => on($(id, root), "click", fn);
    const retry = () => { SYNC.state = "idle"; pullRemote(); };
    click("#sc-cloud", () => resolveConflict(true));
    click("#sc-local", () => resolveConflict(false));
    click("#sc-retry", retry);
    click("#sp-cloud", () => resolvePending(true));
    click("#sp-local", () => resolvePending(false));
    click("#sp-cancel", () => { SYNC.pending = null; render(); });
    click("#sy-connect", (e) => { e.currentTarget.disabled = true; ui.syncRepo = $("#sy-repo", root).value; connectSync(ui.syncRepo, $("#sy-token", root).value); });
    click("#sy-now", retry);
    click("#sy-stop", () => { if (confirm("確定要讓這台裝置停止同步嗎？（通行碼會從這台刪除，資料不會刪）")) stopSync(); });
  }

  // ------------------------------------------------------------ 新版本自動更新
  // 每次上傳新版都會改 version.json；網站開著時定期檢查，發現有新版就更新暫存檔並重新載入，不用等瀏覽器的 10 分鐘暫存。
  const APP_VERSION = ($('meta[name="app-version"]') || {}).content || "dev";
  if (APP_VERSION !== "dev") $("#app-ver").textContent = APP_VERSION; // 右上角顯示版本，例如 20261130_P0
  async function checkNewVersion() {
    if (APP_VERSION === "dev") return;
    if (ui.editing !== null || SYNC.state === "busy" || sync.dirty || isTyping()) return; // 正在編輯或還沒上傳完，先不要重新載入
    let latest;
    try { latest = (await (await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" })).json()).version; } catch (e) { return; }
    if (!latest || latest === APP_VERSION) return;
    if (sessionStorage.getItem("pnl-reloaded-for") === latest) return; // 已經重新載入過一次還是舊的，就不要一直重來
    sessionStorage.setItem("pnl-reloaded-for", latest);
    try { await Promise.all([fetch("./", { cache: "reload" }), fetch("index.html", { cache: "reload" })]); } catch (e) { /* 沒關係 */ }
    location.reload();
  }
  setInterval(checkNewVersion, 5 * 60000);

  // 切回網站（例如從別的 app 回來）時：抓一次雲端最新的資料、檢查有沒有新版
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    pullRemote();
    checkNewVersion();
  });

  (async function start() {
    render();
    await loadNames();
    await recompute();
    await pullRemote();
    checkNewVersion();
  })();
})();
