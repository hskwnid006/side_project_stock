/* 台股損益計算引擎（由 pnl.py 逐行改寫，結果需與 Python 版完全一致）。
 *
 * 日期一律用 "YYYY-MM-DD" 字串。
 * market 格式：{ 代號: { dates: [...], close: [數字或 null], dividend: [...], split: [...] } }，dates 由小到大。
 */
(function (root) {
  "use strict";

  const DEFAULT_SETTINGS = {
    fee_rate: 0.001425,
    fee_discount: 1.0,
    min_fee_lot: 20,
    min_fee_odd: 1,
    stock_tax: 0.003,
    etf_tax: 0.001,
    bond_etf_tax: 0.0,
    auto_dividends: true,
    dividend_remit_fee: 10,
    health_premium_threshold: 20000,
    health_premium_rate: 0.0211,
    cost_method: "fifo",
    chart_y_step: 50000,
  };

  const SYMBOL_RE = /^[0-9]{4,6}[A-Z]?$/;
  const isValidSymbol = (s) => SYMBOL_RE.test(String(s).trim().toUpperCase());

  // ------------------------------------------------------------ 跟 Python 一樣的數學
  // Python 3.12+ 的 sum() 對浮點數使用補償加總（Neumaier），要一模一樣才能逐日完全一致
  function pysum(values) {
    let f = 0.0, c = 0.0;
    for (const x of values) {
      const t = f + x;
      if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x;
      else c += (x - t) + f;
      f = t;
    }
    if (c !== 0 && Number.isFinite(c)) f += c;
    return f;
  }

  // Python round()：剛好一半時取偶數
  function pyRound(x) {
    if (!Number.isFinite(x)) return x;
    const r = Math.round(x);
    if (Math.abs(x % 1) === 0.5 && r % 2 !== 0) return r - 1;
    return r;
  }

  const isBlank = (v) => v === null || v === undefined || (typeof v === "number" && Number.isNaN(v)) ||
    String(v).trim() === "" || String(v).trim().toLowerCase() === "nan";

  function toNumber(v) {
    const s = String(v).replace(/,/g, "").trim();
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return NaN;
    return parseFloat(s);
  }

  // 「2025-09-30」「2025/9/30」「2025-09-30 00:00:00」→「2025-09-30」；無法辨識回傳 null
  function normDate(v) {
    const m = String(v).trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return `${m[1]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  // ------------------------------------------------------------ 費用
  function taxRateFor(symbol, s) {
    if (symbol.startsWith("00")) return symbol.toUpperCase().endsWith("B") ? s.bond_etf_tax : s.etf_tax;
    return s.stock_tax;
  }
  function calcFee(amount, shares, s) {
    const fee = Math.floor(amount * s.fee_rate * s.fee_discount);
    const minFee = shares % 1000 === 0 ? s.min_fee_lot : s.min_fee_odd;
    return Math.trunc(Math.max(fee, minFee));
  }
  const calcTax = (amount, symbol, s) => Math.floor(amount * taxRateFor(symbol, s));

  function parseAmount(v) {
    if (isBlank(v)) return null;
    const x = toNumber(v);
    if (Number.isNaN(x) || x < 0) throw new Error("bad amount");
    return x;
  }

  function estimatedSellCost(symbol, marketValue, s) {
    if (!(marketValue > 0)) return 0;
    return Math.floor(marketValue * s.fee_rate) + Math.floor(marketValue * taxRateFor(symbol, s));
  }

  // ------------------------------------------------------------ 交易紀錄
  // raw：[{日期, 代號, 名稱, 買賣, 股數, 價格, 手續費, 交易稅, 備註}]，值可以是字串或數字
  function normalizeTrades(raw, s) {
    const rows = [], problems = [];
    raw.forEach((r, idx) => {
      if (["日期", "代號", "名稱", "買賣", "股數", "價格", "手續費", "交易稅", "備註"].every((k) => isBlank(r[k]))) return;
      if (isBlank(r["日期"]) || isBlank(r["代號"]) || isBlank(r["股數"]) || isBlank(r["價格"])) return;
      const label = `${r["日期"]} ${r["代號"]}`;
      const date = normDate(r["日期"]);
      const sharesF = toNumber(r["股數"]);
      const price = toNumber(r["價格"]);
      const shares = Math.trunc(sharesF);
      if (!date || Number.isNaN(sharesF) || Number.isNaN(price) || shares <= 0 || price <= 0) {
        problems.push(`${label}：日期、股數或價格無法辨識，這筆暫時不計算，請到「交易紀錄」修正。`);
        return;
      }
      const sideTxt = String(r["買賣"] ?? "").trim().toLowerCase();
      const side = ["賣", "賣出", "sell", "s"].includes(sideTxt) ? "sell" : "buy";
      const symbol = String(r["代號"]).trim().toUpperCase();
      const amount = Math.floor(shares * price + 1e-9);
      let fee;
      try { fee = parseAmount(r["手續費"]); } catch (e) {
        fee = null;
        problems.push(`${label}：手續費「${r["手續費"]}」不是有效金額，已改用自動計算。`);
      }
      if (fee === null) fee = calcFee(amount, shares, s);
      let tax = 0.0;
      if (side === "sell") {
        try { tax = parseAmount(r["交易稅"]); } catch (e) {
          tax = null;
          problems.push(`${label}：交易稅「${r["交易稅"]}」不是有效金額，已改用自動計算。`);
        }
        if (tax === null) tax = calcTax(amount, symbol, s);
      }
      rows.push({ date, symbol, name: isBlank(r["名稱"]) ? "" : String(r["名稱"]), side,
        shares: shares, price, amount, fee, tax, row: idx });
    });
    // 依日期穩定排序（同一天保持原本順序）
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row));
    return { trades: rows, problems };
  }

  // ------------------------------------------------------------ 股價工具
  function splitsOf(md) {
    const out = [];
    md.dates.forEach((d, i) => { const r = md.split[i]; if (r > 0 && r !== 1) out.push([d, r]); });
    return out;
  }

  function applySplits(trades, market) {
    const out = trades.map((t) => ({ ...t, split_factor: 1.0 }));
    for (const sym of Object.keys(market)) {
      for (const [splitDate, ratio] of splitsOf(market[sym])) {
        for (const t of out) {
          if (t.symbol === sym && t.date < splitDate) {
            t.shares *= ratio; t.price /= ratio; t.split_factor *= ratio;
          }
        }
      }
    }
    return out;
  }

  // 某檔在 day（含）以前最後一個有效收盤價（等同 Python 的 reindex + ffill）
  function makeCloseLookup(md) {
    const ds = [], cs = [];
    md.dates.forEach((d, i) => { const c = md.close[i]; if (c !== null && c !== undefined && !Number.isNaN(c)) { ds.push(d); cs.push(c); } });
    return (day) => {
      let lo = 0, hi = ds.length - 1, ans = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (ds[mid] <= day) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
      return ans < 0 ? NaN : cs[ans];
    };
  }

  // 某檔某天收盤時持有幾股（以當天的股數單位表示）
  function sharesHeldOn(trades, market, symbol, day, excludeRow) {
    const t = trades.filter((x) => x.symbol === symbol && x.date <= day && (excludeRow === undefined || x.row !== excludeRow));
    if (!t.length) return 0.0;
    const probe = applySplits([{ symbol, date: day, shares: 1.0, price: 1.0 }], market)[0].split_factor;
    const adj = applySplits(t, market);
    return Math.max(pysum(adj.map((x) => (x.side === "buy" ? x.shares : -x.shares))) / probe, 0.0);
  }

  // ------------------------------------------------------------ 主計算
  /* 回傳 { daily, holdings, warnings, divLog, detail }
   * daily：[{date, 市值, 持股成本, 已實現損益, 未實現損益, 總損益, 累計股利, 累計手續費, 累計交易稅, 預估賣出成本, 當日損益}]
   * today："YYYY-MM-DD"（台灣時間）
   */
  function compute(tradesIn, manualDivsRaw, market, settings, nameLookup, today) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const warnings = [];
    if (!tradesIn.length) return { daily: [], holdings: [], warnings, divLog: [], detail: [] };

    const trades = applySplits(tradesIn, market);
    const first = trades.reduce((m, t) => (t.date < m ? t.date : m), trades[0].date);

    // 手動股利
    const mdivs = [];
    for (const r of manualDivsRaw || []) {
      if (isBlank(r["日期"]) || isBlank(r["代號"]) || isBlank(r["實收金額"])) continue;
      const date = normDate(r["日期"]);
      if (!date) continue;
      mdivs.push({ date, symbol: String(r["代號"]).trim().toUpperCase(), amount: toNumber(r["實收金額"]) });
    }
    const manualSymbols = new Set(mdivs.map((m) => m.symbol));

    // 交易日
    const dateSet = new Set(trades.map((t) => t.date));
    for (const md of Object.values(market)) for (const d of md.dates) if (d >= first && d <= today) dateSet.add(d);
    for (const m of mdivs) dateSet.add(m.date);
    const dates = [...dateSet].filter((d) => d >= first).sort();

    const closeAt = {};
    const marketIndex = {};
    for (const [sym, md] of Object.entries(market)) {
      closeAt[sym] = makeCloseLookup(md);
      const idx = new Map();
      md.dates.forEach((d, i) => idx.set(d, i));
      marketIndex[sym] = idx;
    }

    const symbols = [...new Set(trades.map((t) => t.symbol))].sort();
    const names = {};
    for (const t of trades) if (!(t.symbol in names)) names[t.symbol] = "";
    for (const t of trades) if (!names[t.symbol] && t.name) names[t.symbol] = t.name;
    for (const [sym, n] of Object.entries(nameLookup || {})) if (!names[sym]) names[sym] = n;
    const label = (sym) => `${sym} ${names[sym] || ""}`.trim();

    for (const sym of symbols) if (!(sym in market)) warnings.push(`抓不到 ${label(sym)} 的股價，將以最後成交價估算市值。`);

    // 用 Map 保持插入順序（加總順序要跟 Python dict 一樣）
    const shares = new Map(), cost = new Map(), realized = new Map(), divsTotal = new Map(), lots = new Map();
    for (const sym of symbols) { shares.set(sym, 0.0); cost.set(sym, 0.0); realized.set(sym, 0.0); divsTotal.set(sym, 0.0); lots.set(sym, []); }
    const fifo = (s.cost_method || "fifo") === "fifo";
    let feesTotal = 0.0, taxesTotal = 0.0;
    const lastTradePrice = {};
    const divLog = [];

    const byDate = new Map();
    for (const t of trades) { if (!byDate.has(t.date)) byDate.set(t.date, []); byDate.get(t.date).push(t); }
    const rows = [], detailRows = [];
    let prevSymPnl = {}, lastSymPnl = {};

    for (const d of dates) {
      // 1) 現金股利
      for (const sym of symbols) {
        if (manualSymbols.has(sym)) continue;
        if (!s.auto_dividends || !(sym in market) || !marketIndex[sym].has(d)) continue;
        const perShare = Number(market[sym].dividend[marketIndex[sym].get(d)]);
        const held = shares.get(sym);
        if (perShare > 0 && held > 0) {
          const gross = perShare * held;
          let net = gross - s.dividend_remit_fee;
          if (gross >= s.health_premium_threshold) net -= Math.floor(gross * s.health_premium_rate);
          net = Math.max(net, 0.0);
          realized.set(sym, realized.get(sym) + net);
          divsTotal.set(sym, divsTotal.get(sym) + net);
          divLog.push({ 日期: d, 代號: sym, 每股: perShare, 持股: held, "實收(估)": pyRound(net), 來源: "自動" });
        }
      }
      for (const m of mdivs) {
        if (m.date !== d) continue;
        if (!realized.has(m.symbol)) realized.set(m.symbol, 0.0);
        if (!divsTotal.has(m.symbol)) divsTotal.set(m.symbol, 0.0);
        realized.set(m.symbol, realized.get(m.symbol) + m.amount);
        divsTotal.set(m.symbol, divsTotal.get(m.symbol) + m.amount);
        divLog.push({ 日期: d, 代號: m.symbol, 每股: null, 持股: null, "實收(估)": m.amount, 來源: "手動" });
      }

      // 2) 當日交易
      const todays = byDate.get(d) || [];
      for (const t of todays) {
        const sym = t.symbol;
        feesTotal += t.fee;
        taxesTotal += t.tax;
        lastTradePrice[sym] = t.price;
        if (t.side === "buy") {
          shares.set(sym, shares.get(sym) + t.shares);
          cost.set(sym, cost.get(sym) + (t.amount + t.fee));
          lots.get(sym).push([t.shares, (t.amount + t.fee) / t.shares]);
        } else {
          let qty = t.shares;
          if (qty > shares.get(sym) + 1e-6) {
            const f = t.split_factor ?? 1.0;
            warnings.push(`${d} 賣出 ${label(sym)} ${pyRound(qty / f).toFixed(0)} 股，但當時只持有 ` +
              `${pyRound(shares.get(sym) / f).toFixed(0)} 股，請檢查交易紀錄。`);
            qty = shares.get(sym);
          }
          if (shares.get(sym) <= 0) continue;
          let removed;
          if (fifo) {
            removed = 0.0;
            let left = qty;
            const q = lots.get(sym);
            while (left > 1e-9 && q.length) {
              const lot = q[0];
              const take = Math.min(lot[0], left);
              removed += take * lot[1];
              lot[0] -= take;
              left -= take;
              if (lot[0] <= 1e-9) q.shift();
            }
          } else {
            const avg = cost.get(sym) / shares.get(sym);
            removed = avg * qty;
            if (lots.get(sym).length) {
              const remain = shares.get(sym) - qty;
              lots.set(sym, remain > 1e-9 ? [[remain, avg]] : []);
            }
          }
          const proceeds = t.price * qty - t.fee - t.tax;
          realized.set(sym, realized.get(sym) + (proceeds - removed));
          cost.set(sym, cost.get(sym) - removed);
          shares.set(sym, shares.get(sym) - qty);
          if (shares.get(sym) < 1e-6) { shares.set(sym, 0.0); cost.set(sym, 0.0); lots.set(sym, []); }
        }
      }

      // 3) 收盤結算
      let mv = 0.0, sellCost = 0;
      const symPnl = {};
      for (const sym of symbols) {
        let mvSym = 0.0;
        const sh = shares.get(sym);
        if (sh > 0) {
          let px = sym in closeAt ? closeAt[sym](d) : NaN;
          if (Number.isNaN(px)) px = sym in lastTradePrice ? lastTradePrice[sym] : cost.get(sym) / sh;
          mvSym = sh * px;
        }
        mv += mvSym;
        sellCost += estimatedSellCost(sym, mvSym, s);
        symPnl[sym] = realized.get(sym) + mvSym - cost.get(sym);
      }
      prevSymPnl = lastSymPnl; lastSymPnl = symPnl;
      const soldToday = new Set(todays.filter((t) => t.side === "sell").map((t) => t.symbol));
      for (const sym of symbols) {
        detailRows.push({ date: d, symbol: sym, shares: shares.get(sym),
          close: sym in closeAt ? closeAt[sym](d) : NaN, cum_pnl: symPnl[sym], sold: soldToday.has(sym) });
      }
      const totalCost = pysum(cost.values());
      const totalRealized = pysum(realized.values());
      rows.push({
        date: d,
        市值: mv,
        持股成本: totalCost,
        已實現損益: totalRealized,
        未實現損益: mv - totalCost,
        總損益: totalRealized + mv - totalCost,
        累計股利: pysum(divsTotal.values()),
        累計手續費: feesTotal,
        累計交易稅: taxesTotal,
        預估賣出成本: sellCost,
      });
    }

    rows.forEach((r, i) => { r.當日損益 = i === 0 ? r.總損益 : r.總損益 - rows[i - 1].總損益; });

    // 每日各股損益
    const lastBySym = {};
    for (const r of detailRows) {
      const p = lastBySym[r.symbol];
      r.day_pnl = p ? r.cum_pnl - p.cum_pnl : r.cum_pnl;
      r.close_chg = p ? r.close - p.close : NaN;
      lastBySym[r.symbol] = r;
    }

    // 持股明細
    const holdings = [];
    const lastD = dates[dates.length - 1];
    const holdSyms = [...new Set([...symbols, ...realized.keys()])].sort();
    for (const sym of holdSyms) {
      const sh = shares.has(sym) ? shares.get(sym) : 0.0;
      let close = NaN, prevClose = NaN;
      if (sym in market) {
        const md = market[sym];
        const series = [];
        md.dates.forEach((d, i) => { const c = md.close[i]; if (c !== null && c !== undefined && !Number.isNaN(c) && d <= lastD) series.push(c); });
        if (series.length) close = series[series.length - 1];
        if (series.length > 1) prevClose = series[series.length - 2];
      }
      const c = cost.has(sym) ? cost.get(sym) : 0.0;
      const mv = sh > 0 && !Number.isNaN(close) ? sh * close : 0.0;
      holdings.push({
        代號: sym,
        名稱: names[sym] || "",
        持股: pyRound(sh),
        平均成本: sh > 0 ? c / sh : null,
        收盤價: close,
        今日漲跌: sh > 0 ? close - prevClose : null,
        今日損益: (lastSymPnl[sym] ?? 0.0) - (prevSymPnl[sym] ?? 0.0),
        市值: mv,
        未實現損益: sh > 0 ? mv - c : 0.0,
        "報酬率%": c > 0 ? (mv - c) / c * 100 : null,
        "已實現損益(含股利)": realized.has(sym) ? realized.get(sym) : 0.0,
        累計股利: divsTotal.has(sym) ? divsTotal.get(sym) : 0.0,
      });
    }
    return { daily: rows, holdings, warnings, divLog, detail: detailRows };
  }

  root.PnlEngine = {
    DEFAULT_SETTINGS, isValidSymbol, taxRateFor, calcFee, calcTax, parseAmount, estimatedSellCost,
    normalizeTrades, applySplits, sharesHeldOn, compute, pysum, pyRound, normDate, isBlank, toNumber,
  };
})(typeof window !== "undefined" ? window : globalThis);
