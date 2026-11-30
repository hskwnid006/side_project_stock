#!/usr/bin/env python3
"""更新網站的版本號（每次改網站、上傳前執行一次）。

版本號格式：日期_P第幾版，例如 20261130_P0、20261130_P1（同一天每上傳一次加 1）。
會改三個地方，讓瀏覽器知道有新版、立刻換掉舊的暫存檔：
- index.html 的 <meta name="app-version">
- index.html 裡本站 .js / .css 網址後面的 ?v=版本號
- version.json（網站開著時會定期檢查它）

用法：python3 tools/bump_version.py
"""
import json
import re
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

root = Path(__file__).resolve().parent.parent
# 版本號格式：日期_P第幾版（台灣時間），例如 20261130_P0；同一天再改一版就是 20261130_P1，隔天重新從 P0 開始
today = datetime.now(ZoneInfo("Asia/Taipei")).strftime("%Y%m%d")
try:
    old = json.loads((root / "version.json").read_text(encoding="utf-8")).get("version", "")
except (OSError, ValueError):
    old = ""
m = re.fullmatch(rf"{today}_P(\d+)", old)
version = f"{today}_P{int(m.group(1)) + 1}" if m else f"{today}_P0"

index = root / "index.html"
html = index.read_text(encoding="utf-8")
html = re.sub(r'(<meta name="app-version" content=")[^"]*(")', rf"\g<1>{version}\2", html)
# 只處理本站的檔案（不是 http 開頭的網址）
html = re.sub(r'((?:src|href)="(?!https?:)[^"?]+\.(?:js|css))(?:\?v=[^"]*)?"', rf'\1?v={version}"', html)
index.write_text(html, encoding="utf-8")
(root / "version.json").write_text(json.dumps({"version": version}) + "\n", encoding="utf-8")
print("版本號：", version)
