#!/usr/bin/env python3
"""抓台股全市場官方收盤價、股利、分割，存成網頁版用的資料檔（只用 Python 標準函式庫）。

資料來源（都是官方公開資料）：
- 上市收盤價：證交所 MI_INDEX（每日收盤行情）
- 上櫃收盤價：櫃買中心 afterTrading/otc
- 上市除權息：證交所 TWT49U（＋ TWT49UDetail 查配股）
- 上櫃除權息：櫃買中心 exDailyQ
- 分割／面額變更：證交所 TWTCAU、TWTB8U
- 盤中價：證交所 MIS（盤中模式）

輸出（DATA 資料夾）：
- prices/<代號>.json：{"n": 名稱, "m": "tse"|"otc", "d": [日期], "c": [收盤價或 null],
                       "div": {日期: 每股現金股利}, "split": {日期: 分割比例}}
  收盤價是「當天的原始價格」，沒有往回調整；網頁載入時才依分割換算。
- names.json：{代號: [名稱, 市場]}（最新一個交易日有交易的全部股票）
- intraday.json：{"date", "time", "p": {代號: 價格}}（盤中模式）
- state.json：已處理的日期、事件快取

用法：
  python update_prices.py DATA --daily              # 收盤後：補最近 14 天缺的日子＋最近 45 天除權息
  python update_prices.py DATA --backfill 2025-01-01 # 第一次：從指定日期補到今天
  python update_prices.py DATA --events              # 只更新除權息（早上開盤前跑，盤中才知道今天除息）
  python update_prices.py DATA --intraday            # 盤中快照
  python update_prices.py DATA --auto                # 給排程用：盤中（08:20–14:50）進入連續模式，其他時間抓收盤資料
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

TAIPEI = ZoneInfo("Asia/Taipei")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
SYMBOL_RE = re.compile(r"^[0-9]{4,6}[A-Z]?$")
_last_call: dict[str, float] = {}
GAP = {"www.twse.com.tw": 3.0, "www.tpex.org.tw": 2.0, "mis.twse.com.tw": 1.5}


def log(*a):
    print(*a, flush=True)


def get_json(url: str, tries: int = 4):
    """抓 JSON；同一個網站的查詢之間會間隔幾秒，被擋或失敗就等久一點再試。"""
    host = urllib.parse.urlparse(url).netloc
    for i in range(tries):
        wait = GAP.get(host, 2.0) - (time.time() - _last_call.get(host, 0))
        if wait > 0:
            time.sleep(wait)
        _last_call[host] = time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                text = resp.read().decode("utf-8", "replace")
            return json.loads(text)
        except Exception as e:  # noqa: BLE001
            log(f"  第 {i + 1} 次失敗 {url}：{e}")
            time.sleep(20 * (i + 1))
    raise RuntimeError(f"抓不到 {url}")


def num(text) -> float | None:
    try:
        v = float(str(text).replace(",", "").strip())
    except ValueError:
        return None
    return v if v > 0 else None


def roc_to_iso(text: str) -> str | None:
    """「115/11/17」「115年11月17日」→「2026-11-17」。"""
    parts = re.findall(r"\d+", str(text))
    if len(parts) < 3:
        return None
    y, m, d = int(parts[0]), int(parts[1]), int(parts[2])
    if y < 1911:
        y += 1911
    try:
        return date(y, m, d).isoformat()
    except ValueError:
        return None


def now_tw() -> datetime:
    return datetime.now(TAIPEI)


# ---------------------------------------------------------------- 讀寫資料夾
class Store:
    def __init__(self, root: Path):
        self.root = root
        (root / "prices").mkdir(parents=True, exist_ok=True)
        self.state = self._read(root / "state.json", {})
        self.state.setdefault("trading", [])   # 已存好收盤價的交易日
        self.state.setdefault("closed", [])    # 查過、確定沒開盤的日子
        self.state.setdefault("detail", {})    # TWT49UDetail 快取：「代號|日期」→ [現金, 每千股配股]
        self.cache: dict[str, dict] = {}

    @staticmethod
    def _read(path: Path, default):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default

    @staticmethod
    def _write(path: Path, obj):
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)

    def sym(self, s: str) -> dict:
        if s not in self.cache:
            self.cache[s] = self._read(self.root / "prices" / f"{s}.json",
                                       {"n": "", "m": "", "d": [], "c": [], "div": {}, "split": {}})
        return self.cache[s]

    def set_close(self, s: str, day: str, close, name: str, market: str):
        rec = self.sym(s)
        if name:
            rec["n"] = name
        rec["m"] = market
        d, c = rec["d"], rec["c"]
        if d and d[-1] < day:
            d.append(day)
            c.append(close)
        elif day in d:
            c[d.index(day)] = close
        else:  # 補舊資料：插在正確位置
            i = next((k for k, x in enumerate(d) if x > day), len(d))
            d.insert(i, day)
            c.insert(i, close)

    def save(self):
        for s, rec in self.cache.items():
            self._write(self.root / "prices" / f"{s}.json", rec)
        self.state["trading"] = sorted(set(self.state["trading"]))
        self.state["closed"] = sorted(set(self.state["closed"]))
        self.state["updated"] = now_tw().isoformat(timespec="seconds")
        self._write(self.root / "state.json", self.state)
        log(f"已存 {len(self.cache)} 檔")


# ---------------------------------------------------------------- 每日收盤價
def fetch_twse_day(day: date):
    j = get_json("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
                 f"?date={day:%Y%m%d}&type=ALLBUT0999&response=json")
    if j.get("stat") != "OK":
        return None
    for t in j.get("tables", []):
        if "每日收盤行情" in (t.get("title") or ""):
            f = t["fields"]
            ic, iname, iclose = f.index("證券代號"), f.index("證券名稱"), f.index("收盤價")
            return [(r[ic].strip(), r[iname].strip(), num(r[iclose])) for r in t.get("data") or []]
    return None


def fetch_tpex_day(day: date):
    j = get_json("https://www.tpex.org.tw/www/zh-tw/afterTrading/otc"
                 f"?date={day:%Y/%m/%d}&type=EW&response=json")
    tables = j.get("tables") or []
    if not tables or not tables[0].get("data"):
        return None
    if roc_to_iso(tables[0].get("date", "")) != day.isoformat():
        return None
    return [(r[0].strip(), r[1].strip(), num(r[2])) for r in tables[0]["data"]]


def store_day(store: Store, day: date) -> bool:
    """存某一天的上市＋上櫃收盤價；回傳那天有沒有開盤。"""
    tse = fetch_twse_day(day)
    if tse is None:
        log(f"{day} 證交所沒有資料（休市或還沒公布）")
        return False
    otc = fetch_tpex_day(day) or []
    if not otc:
        log(f"{day} 櫃買中心沒有資料，先只存上市")
    ds = day.isoformat()
    n = 0
    for market, rows in (("tse", tse), ("otc", otc)):
        for code, name, close in rows:
            if SYMBOL_RE.match(code):
                store.set_close(code, ds, close, name, market)
                n += 1
    if otc:
        store.state["trading"].append(ds)
    log(f"{day} 存好 {n} 檔（上市 {len(tse)}、上櫃 {len(otc)}）")
    return True


def is_done(store: Store, ds: str) -> bool:
    return ds in store.state["trading"] or ds in store.state["closed"]


def fill_days(store: Store, start: date, end: date, save_every: int = 20):
    today = now_tw()
    d, k = start, 0
    while d <= end:
        ds = d.isoformat()
        if d.weekday() < 5 and not is_done(store, ds):
            opened = store_day(store, d)
            # 沒開盤：如果那天已經過了（或今天已經過了晚上 8 點）就記下來，以後不再查
            if not opened and (d < today.date() or today.hour >= 20):
                store.state["closed"].append(ds)
            k += 1
            if k % save_every == 0:
                store.save()
        d += timedelta(days=1)


# ---------------------------------------------------------------- 除權息、分割
def twse_detail(store: Store, code: str, ds: str):
    key = f"{code}|{ds}"
    if key not in store.state["detail"]:
        j = get_json("https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail"
                     f"?STK_NO={code}&T1={ds.replace('-', '')}&response=json")
        cash = stock = 0.0
        rows = j.get("data") or []
        if rows:
            f = j.get("fields") or []
            r = rows[0]
            for i, name in enumerate(f):
                if "現金股利" in name:
                    cash = num(re.sub(r"[^0-9.,]", "", r[i])) or 0.0
                elif "無償配股" in name:
                    stock = num(re.sub(r"[^0-9.,]", "", r[i])) or 0.0
        store.state["detail"][key] = [cash, stock]
    return store.state["detail"][key]


def apply_event(store: Store, code: str, ds: str, cash: float, stock_per_1000: float, split: float | None = None):
    if not SYMBOL_RE.match(code):
        return
    path = store.root / "prices" / f"{code}.json"
    if code not in store.cache and not path.exists():
        return  # 沒有股價資料的代號（例如已下市）不用記
    rec = store.sym(code)
    if cash and cash > 0:
        rec["div"][ds] = round(cash, 6)
    else:
        rec["div"].pop(ds, None) if split is None else None
    ratio = split
    if ratio is None and stock_per_1000 and stock_per_1000 > 0:
        ratio = round(1 + stock_per_1000 / 1000, 8)
    if ratio and ratio != 1:
        rec["split"][ds] = ratio


def chunks(start: date, end: date, days: int = 180):
    d = start
    while d <= end:
        e = min(end, d + timedelta(days=days - 1))
        yield d, e
        d = e + timedelta(days=1)


def update_events(store: Store, start: date, end: date):
    n = 0
    for a, b in chunks(start, end):
        # 上市除權息
        j = get_json("https://www.twse.com.tw/rwd/zh/exRight/TWT49U"
                     f"?startDate={a:%Y%m%d}&endDate={b:%Y%m%d}&response=json")
        for r in j.get("data") or []:
            ds, code, kind = roc_to_iso(r[0]), r[1].strip(), r[6].strip()
            if not ds:
                continue
            if kind == "息":
                cash, stock = num(r[5]) or 0.0, 0.0
            else:  # 權、權息：另外查現金股利和配股
                cash, stock = twse_detail(store, code, ds)
            apply_event(store, code, ds, cash, stock)
            n += 1
        # 上櫃除權息
        j = get_json("https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ"
                     f"?startDate={a:%Y/%m/%d}&endDate={b:%Y/%m/%d}&response=json")
        for t in j.get("tables") or []:
            f = t.get("fields") or []
            try:
                icash, istock = f.index("現金股利"), f.index("每仟股無償配股")
            except ValueError:
                continue
            for r in t.get("data") or []:
                ds = roc_to_iso(r[0])
                if ds:
                    apply_event(store, r[1].strip(), ds, num(r[icash]) or 0.0, num(r[istock]) or 0.0)
                    n += 1
        # ETF 分割／反分割、變更面額：比例 = 停止買賣前收盤 ÷ 恢復買賣參考價（四捨五入成整數倍）
        for path, ib, ir in (("split/TWTCAU", 4, 5), ("change/TWTB8U", 3, 4)):
            j = get_json(f"https://www.twse.com.tw/rwd/zh/{path}"
                         f"?startDate={a:%Y%m%d}&endDate={b:%Y%m%d}&response=json")
            for r in j.get("data") or []:
                ds, code = roc_to_iso(r[0]), r[1].strip()
                before, ref = num(r[ib]), num(r[ir])
                if not ds or not before or not ref:
                    continue
                x = before / ref
                ratio = float(round(x)) if x >= 1 else 1 / round(1 / x)
                if ratio != 1:
                    apply_event(store, code, ds, 0.0, 0.0, split=ratio)
                    n += 1
    log(f"除權息／分割：處理 {n} 筆（{start} ~ {end}）")


# ---------------------------------------------------------------- 名單
def write_names(store: Store):
    names = {}
    for p in sorted((store.root / "prices").glob("*.json")):
        rec = store.sym(p.stem)
        if rec["d"]:
            names[p.stem] = [rec["n"], rec["m"], rec["d"][-1]]
    last = max((v[2] for v in names.values()), default="")
    # 只列最近 30 天有交易的（已下市的不列）
    cutoff = (date.fromisoformat(last) - timedelta(days=30)).isoformat() if last else ""
    out = {k: v[:2] for k, v in names.items() if v[2] >= cutoff}
    Store._write(store.root / "names.json", out)
    log(f"names.json：{len(out)} 檔")
    write_recent(store, list(out))


RECENT_DAYS = 3  # 瀏覽器每天會重新下載一次完整股價，所以只需要補最近幾天


def write_recent(store: Store, codes):
    """recent.json：全市場「最近幾個交易日」的收盤價和除權息（含已公布、還沒到的除權息日）。

    網站把每檔的完整股價存在使用者的瀏覽器裡，一天只重新下載一次；平常只拿這一個小檔案補最新的幾天，
    就不用每次都下載十幾個檔案。
    """
    days = sorted(store.state["trading"])[-RECENT_DAYS:]
    if not days:
        return
    start = days[0]
    p = {}
    for code in codes:
        rec = store.sym(code)
        idx = [i for i, d in enumerate(rec["d"]) if d >= start]
        item = {"d": [rec["d"][i] for i in idx], "c": [rec["c"][i] for i in idx]}
        div = {d: v for d, v in rec["div"].items() if d >= start}
        split = {d: v for d, v in rec["split"].items() if d >= start}
        if div:
            item["div"] = div
        if split:
            item["split"] = split
        if idx or div or split:
            p[code] = item
    Store._write(store.root / "recent.json", {"updated": now_tw().isoformat(timespec="seconds"), "from": start, "p": p})
    log(f"recent.json：{len(p)} 檔，{start} 起")


# ---------------------------------------------------------------- 盤中
def first_quote(text):
    """「2220.0000_2215.0000_…」→ 2220.0（五檔報價的第一檔）。"""
    return num(str(text or "").split("_")[0]) if text else None



def intraday(store: Store):
    names = Store._read(store.root / "names.json", {})
    keys = [f"{m}_{code}.tw" for code, (_, m) in names.items() if m in ("tse", "otc")]
    prices, stamp = {}, ("", "")
    for i in range(0, len(keys), 60):  # 一次 60 檔最快（120 檔一次要 4～5 秒）
        url = ("https://mis.twse.com.tw/stock/api/getStockInfo.jsp?json=1&delay=0&ex_ch="
               + urllib.parse.quote("|".join(keys[i:i + 60]), safe="|_."))
        try:
            j = get_json(url, tries=2)
        except RuntimeError:
            continue
        for r in j.get("msgArray") or []:
            # z = 最近成交價；盤中常常是「-」（那一刻沒有成交），就改用最佳買價（買不到才用最佳賣價）
            px = num(r.get("z")) or num(r.get("pz")) or first_quote(r.get("b")) or first_quote(r.get("a"))
            if px and r.get("d"):
                prices[r["c"]] = px
                stamp = max(stamp, (r["d"], r.get("t", "")))
    if not prices:
        log("盤中：沒有抓到任何價格")
        return False
    d = stamp[0]
    out = {"date": f"{d[:4]}-{d[4:6]}-{d[6:]}", "time": stamp[1],
           "fetched": now_tw().isoformat(timespec="seconds"), "p": prices}
    Store._write(store.root / "intraday.json", out)
    log(f"盤中：{len(prices)} 檔，資料時間 {out['date']} {out['time']}")
    return True


# ---------------------------------------------------------------- 上傳與盤中連續模式
def publish(root: Path):
    """把資料夾存回 data 分支，只留最新一個 commit（GitHub Actions 裡用；需要 GH_TOKEN、GITHUB_REPOSITORY）。"""
    token, repo = os.environ.get("GH_TOKEN"), os.environ.get("GITHUB_REPOSITORY")
    if not token or not repo:
        log("沒有 GH_TOKEN，略過上傳")
        return
    ts = now_tw().strftime("%Y-%m-%d %H:%M")
    bot = ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com"]
    for cmd in (["rm", "-rf", ".git"], ["git", "init", "-q", "-b", "data"], ["git", "add", "-A"],
                ["git", *bot, "commit", "-q", "-m", f"股價資料 {ts} 台灣時間"],
                ["git", "push", "-q", "-f", f"https://x-access-token:{token}@github.com/{repo}.git", "data:data"]):
        subprocess.run(cmd, cwd=root, check=True)
    log(f"已上傳 {ts}")


def session(store: Store):
    """盤中連續模式：每 10 分鐘抓一次盤中價並上傳，直到今天的官方收盤資料存好（最晚 14:50）。

    GitHub 的排程常常延遲很久、甚至漏跑，所以只要早上有任何一次排程成功啟動，就一路跑完整個盤中。
    """
    did_events = False
    while True:
        now = now_tw()
        m, today = now.hour * 60 + now.minute, now.date()
        if today.weekday() >= 5 or m >= 14 * 60 + 50:
            log("已過盤中時間，結束連續模式")
            return
        try:
            if not did_events:  # 先抓今天的除權息（盤中才知道今天除息）
                update_events(store, today - timedelta(days=10), today + timedelta(days=1))
                store.save()
                write_names(store)
                did_events = True
                publish(store.root)
            if m >= 9 * 60:
                intraday(store)
                if m >= 14 * 60:  # 14:00 以後試試看官方收盤資料出來了沒
                    fill_days(store, today - timedelta(days=3), today)
                    store.save()
                    if today.isoformat() in store.state["trading"]:
                        update_events(store, today - timedelta(days=45), today + timedelta(days=1))
                        store.save()
                        write_names(store)
                        publish(store.root)
                        log("今天的收盤資料已存好，結束連續模式")
                        return
                publish(store.root)
        except Exception as e:  # noqa: BLE001 - 這一輪失敗就等下一輪
            log(f"這一輪失敗：{e}")
        now = now_tw()
        time.sleep(max((10 - now.minute % 10) * 60 - now.second + 5, 30))  # 等到下一個 10 分鐘整點


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data", type=Path)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--daily", action="store_true")
    g.add_argument("--backfill")
    g.add_argument("--events", action="store_true")
    g.add_argument("--intraday", action="store_true")
    g.add_argument("--auto", action="store_true", help="依現在的台灣時間決定要做什麼（給排程用）")
    a = ap.parse_args()
    store = Store(a.data)
    now = now_tw()
    today = now.date()
    if a.auto:
        m = now.hour * 60 + now.minute
        weekday = today.weekday() < 5
        if weekday and 8 * 60 + 20 <= m < 14 * 60 + 50:
            log("自動模式：盤中連續模式")
            session(store)
            return
        a.daily = True
        log("自動模式：收盤資料")
    if a.intraday:
        ok = intraday(store)
        sys.exit(0 if ok else 1)
    if a.backfill:
        start = date.fromisoformat(a.backfill)
        fill_days(store, start, today)
        store.save()
        update_events(store, start, today + timedelta(days=1))
    elif a.daily:
        try:
            fill_days(store, today - timedelta(days=14), today)
            store.save()
            update_events(store, today - timedelta(days=45), today + timedelta(days=1))
        except RuntimeError as e:  # 證交所半夜常常在維護，抓不到就等下一次，不要讓整個排程失敗
            log(f"這次抓不到（{e}），下次排程再補")
    elif a.events:
        try:
            update_events(store, today - timedelta(days=10), today + timedelta(days=1))
        except RuntimeError as e:
            log(f"這次抓不到（{e}），下次排程再補")
    store.save()
    write_names(store)


if __name__ == "__main__":
    main()
