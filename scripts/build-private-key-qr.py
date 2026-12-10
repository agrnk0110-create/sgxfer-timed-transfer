#!/usr/bin/env python3
"""把 src/private-key-qr.template.js 和 vendor/jsQR.js 合成单文件 UMD。"""
from pathlib import Path
import hashlib

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "src" / "private-key-qr.template.js"
VENDOR = ROOT / "vendor" / "jsQR.js"
OUT = ROOT / "dist" / "private-key-qr.js"
PLACEHOLDER = "/*__JSQR_SOURCE__*/"

tpl = TEMPLATE.read_text(encoding="utf-8")
vendor = VENDOR.read_text(encoding="utf-8")
if PLACEHOLDER not in tpl:
    raise SystemExit(f"placeholder missing in {TEMPLATE}")
if "</script" in vendor.lower():
    vendor = vendor.replace("</script", "<\\/script")

out = tpl.replace(PLACEHOLDER, vendor)
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(out, encoding="utf-8")
data = OUT.read_bytes()
print(f"built {OUT} ({len(data)} bytes)")
print(f"sha256 {hashlib.sha256(data).hexdigest()}")
