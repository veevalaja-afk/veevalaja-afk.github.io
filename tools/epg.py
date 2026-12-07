#!/usr/bin/env python3
"""Нарезка XMLTV (epg.one) на маленькие файлы для телевизора.

Результат (в папке --out):
  index.json      — названия каналов → id, логотипы каналов
  now.json        — что идёт сейчас и далее (окно «−2 ч … +12 ч» от времени сборки)
  c/<id>.json     — полная программа канала: 8 дней назад … 3 дня вперёд (для архива)

Время везде — минуты от 1970-01-01 UTC (целые числа, так файлы меньше).
Нормализация названий должна совпадать с norm() в msx/js/app.js.
"""
import argparse
import gzip
import io
import json
import os
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from calendar import timegm

QUALITY = {"fhd", "uhd", "hd", "sd", "4k", "8k", "hevc", "h265", "orig", "original"}
FPS = re.compile(r"^\d+fps$")
BR_SHIFT = re.compile(r"\((\+\d{1,2})\)")
BRACKETS = re.compile(r"\([^)]*\)|\[[^\]]*\]")
# Всё, кроме букв/цифр и «+», — разделитель (тот же набор, что в app.js).
JUNK = re.compile("[\\s!-*,-/:-@\\[-`{-~ -¿ -⁯←-⯿　-〿]+")


def norm(name):
    s = (name or "").lower().replace("ё", "е")
    s = BR_SHIFT.sub(r"\1", s)
    s = BRACKETS.sub(" ", s)
    parts = [p for p in JUNK.split(s) if p and p not in QUALITY and not FPS.match(p)]
    return "".join(parts)


def parse_time(v):
    v = (v or "").strip()
    if len(v) < 12:
        return None
    try:
        t = timegm((int(v[0:4]), int(v[4:6]), int(v[6:8]), int(v[8:10]), int(v[10:12]),
                    int(v[12:14]) if len(v) >= 14 and v[12].isdigit() else 0, 0, 0, 0))
    except ValueError:
        return None
    tz = v.split(" ", 1)[1].strip() if " " in v else ""
    if len(tz) == 5 and tz[0] in "+-":
        off = int(tz[1:3]) * 3600 + int(tz[3:5]) * 60
        t -= off if tz[0] == "+" else -off
    return t // 60


def safe_id(cid):
    return re.sub(r"[^A-Za-z0-9_-]", "_", cid)


def open_source(src):
    if src.startswith("http"):
        req = urllib.request.Request(src, headers={"User-Agent": "Mozilla/5.0"})
        raw = urllib.request.urlopen(req, timeout=300).read()
    else:
        with open(src, "rb") as f:
            raw = f.read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return io.BytesIO(raw)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default="http://cdn.epg.one/epg.xml.gz")
    ap.add_argument("--out", required=True)
    ap.add_argument("--back-days", type=int, default=8)
    ap.add_argument("--ahead-days", type=int, default=3)
    ap.add_argument("--desc-days", type=int, default=2, help="описания только для передач не старше N дней")
    ap.add_argument("--desc-len", type=int, default=220)
    a = ap.parse_args()

    t0 = time.time()
    now = int(time.time()) // 60
    lo, hi = now - a.back_days * 1440, now + a.ahead_days * 1440
    desc_from = now - a.desc_days * 1440
    # Окно «сейчас / далее»: сборка каждые 3 часа, запас — на случай пропущенного запуска.
    now_lo, now_hi = now - 90, now + 7 * 60

    names, icons, progs = {}, {}, {}
    for _, el in ET.iterparse(open_source(a.src), events=("end",)):
        tag = el.tag
        if tag == "channel":
            cid = el.get("id")
            if cid:
                names.setdefault(cid, [])
                for d in el.findall("display-name"):
                    if d.text:
                        names[cid].append(d.text.strip())
                ic = el.find("icon")
                if ic is not None and (ic.get("src") or "").startswith("http"):
                    icons.setdefault(cid, ic.get("src").strip())
            el.clear()
        elif tag == "programme":
            cid = el.get("channel")
            s = parse_time(el.get("start"))
            e = parse_time(el.get("stop")) if el.get("stop") else None
            if cid and s is not None:
                if e is None or e <= s:
                    e = s + 60
                if e > lo and s < hi:
                    t = el.find("title")
                    title = (t.text or "").strip() if t is not None else ""
                    if title:
                        desc = ""
                        if s >= desc_from:
                            d = el.find("desc")
                            if d is not None and d.text:
                                desc = " ".join(d.text.split())
                                if len(desc) > a.desc_len:
                                    desc = desc[: a.desc_len].rsplit(" ", 1)[0] + "…"
                        progs.setdefault(cid, []).append((s, e, title, desc))
            el.clear()

    os.makedirs(os.path.join(a.out, "c"), exist_ok=True)
    by_name, by_id, icon_out, now_out = {}, {}, {}, {}
    files = 0
    for cid, lst in progs.items():
        sid = safe_id(cid)
        lst.sort()
        # Перекрывающиеся записи (дубли в источнике) — оставляем первую.
        clean, last_end = [], -1
        for s, e, title, desc in lst:
            if s < last_end:
                continue
            clean.append((s, e, title, desc))
            last_end = e
        rows = []
        for s, e, title, desc in clean:
            r = [s, e - s, title]
            if desc:
                r.append(desc)
            rows.append(r)
        with open(os.path.join(a.out, "c", sid + ".json"), "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
        files += 1
        cur = [[s, e - s, title[:90]] for s, e, title, _ in clean if e > now_lo and s < now_hi][:8]
        if cur:
            now_out[sid] = cur
        by_id[cid.lower()] = sid
        for n in names.get(cid, []):
            k = norm(n)
            if k:
                by_name.setdefault(k, sid)
        if cid in icons:
            icon_out[sid] = icons[cid]

    # Общий префикс логотипов выносим отдельно — индекс заметно меньше.
    prefix = os.path.commonprefix(list(icon_out.values())) if icon_out else ""
    prefix = prefix[: prefix.rfind("/") + 1] if "/" in prefix else ""
    icon_out = {k: v[len(prefix):] for k, v in icon_out.items()}

    meta = {"t": now, "src": a.src}
    with open(os.path.join(a.out, "index.json"), "w", encoding="utf-8") as f:
        json.dump(dict(meta, n=by_name, i=by_id, ip=prefix, ic=icon_out), f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(a.out, "now.json"), "w", encoding="utf-8") as f:
        json.dump(dict(meta, d=now_out), f, ensure_ascii=False, separators=(",", ":"))
    print("каналов %d, файлов %d, названий %d, логотипов %d, %.0f с" % (len(names), files, len(by_name), len(icon_out), time.time() - t0))


if __name__ == "__main__":
    sys.exit(main())
