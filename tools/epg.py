#!/usr/bin/env python3
"""Нарезка XMLTV (epg.one) на маленькие файлы для телевизора.

Дополнительный источник (--extra, iptvx.one) заполняет дыры основного: где у канала нет передач,
и каналы, которых в основном нет совсем. Недоступен — собираем без него.

Прошлая сборка (--prev, all.xml.gz с нашего же сайта) сохраняет то, что источники уже не отдают:
прошедшие передачи нужны для архива. Недоступна — собираем без неё.

Результат (в папке --out):
  index.json      — названия каналов → id, логотипы каналов
  now.json        — что идёт сейчас и далее (окно «−2 ч … +12 ч» от времени сборки)
  all.xml.gz      — всё то же одним файлом XMLTV (Android-плеер)
  films.json, series.json — фильмы и сериалы в эфире (приложение «Фильмы в эфире», tools/films.py)
  sport.json      — спортивные трансляции на 12 ч назад и 2 дня вперёд (приложение «Спорт сегодня», tools/sport.py)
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

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import films  # noqa: E402 (рядом в tools/)
import sport  # noqa: E402
from calendar import timegm
from xml.sax.saxutils import escape

QUALITY = {"fhd", "uhd", "hd", "sd", "4k", "8k", "hevc", "h265", "orig", "original"}
CYR = re.compile("[а-яё]", re.I)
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


def load(src, lo, hi, desc_from, desc_len, cats=None):
    """XMLTV → названия, логотипы и передачи каналов. cats — словарь: сюда (канал, начало) → категории передачи."""
    names, icons, progs = {}, {}, {}
    for _, el in ET.iterparse(open_source(src), events=("end",)):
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
                    title = (t.text or "").strip("⋗ \n\t") if t is not None else ""
                    if title:
                        desc = ""
                        if s >= desc_from:
                            d = el.find("desc")
                            if d is not None and d.text:
                                desc = " ".join(d.text.split())
                                if len(desc) > desc_len:
                                    desc = desc[: desc_len].rsplit(" ", 1)[0] + "…"
                        progs.setdefault(cid, []).append((s, e, title, desc))
                        if cats is not None and s >= desc_from:
                            cl = [c.text.strip() for c in el.findall("category") if c.text and c.text.strip()]
                            if cl:
                                cats[(cid, s)] = cl
            el.clear()
    return names, icons, progs


def tidy(lst):
    """По порядку и без перекрытий (дубли в источнике) — оставляем первую."""
    clean, last_end = [], -1
    for r in sorted(lst):
        if r[0] >= last_end:
            clean.append(r)
            last_end = r[1]
    return clean


def conflict(main, other):
    """Общих передач достаточно, но начала у большинства не совпадают."""
    lo, hi = max(main[0][0], other[0][0]), min(main[-1][1], other[-1][1])
    a = [r[0] for r in main if lo <= r[0] < hi]
    b = {r[0] + d for r in other for d in range(-3, 4)}
    return len(a) >= 5 and sum(t in b for t in a) * 2 < len(a)


def same_schedule(main, other, now):
    """Это тот же канал в том же часовом поясе? Сверяем начала передач там, где есть обе программы."""
    lo, hi = max(main[0][0], other[0][0]), min(main[-1][1], other[-1][1])
    a = [r[0] for r in main if lo <= r[0] < hi]
    b = {r[0] + d for r in other for d in range(-3, 4)}
    hits = sum(t in b for t in a)
    if len(a) >= 5:
        return hits * 2 >= len(a)
    # Основной источник молчит давно — сверить почти не с чем (второй хранит около суток).
    # Верим совпавшему названию, если программа русская и общие передачи, если есть, не спорят.
    return main[-1][1] <= now and russian(main) and russian(other) and hits * 2 >= len(a)


def russian(lst):
    return sum(bool(CYR.search(r[2])) for r in lst) * 2 >= len(lst)


def fill(main, other):
    """Передачи other — только в промежутки main от 10 минут; края подрезаем."""
    out, edge = list(main), [(-1, main[0][0])]
    edge += [(main[k][1], main[k + 1][0]) for k in range(len(main) - 1)] + [(main[-1][1], 1 << 40)]
    k = 0
    for s, e, title, desc in other:
        while edge[k][1] <= s:
            k += 1
        for g0, g1 in edge[k:k + 2]:
            if g1 - g0 < 10:
                continue
            s1, e1 = max(s, g0), min(e, g1)
            if e1 - s1 >= 5 and (e1 - s1) * 2 >= e - s:
                out.append((s1, e1, title, desc))
                break
    return tidy(out)


def add_extra(names, icons, progs, extra, now):
    """Дополнить основной источник вторым. Возвращает id каналов, взятых целиком из второго."""
    xnames, xicons, xprogs = extra
    # «Россия 1 (-1)» — сдвинутая версия: norm() убирает скобки, и она выдала бы себя за основную.
    xnames = {c: [n for n in l if not re.search(r"\(\s*-\s*\d+\s*\)", n)] for c, l in xnames.items()}
    by = {}
    for cid, lst in xprogs.items():
        xprogs[cid] = tidy(lst)
        for n in xnames.get(cid, []):
            by.setdefault(norm(n), []).append(cid)
    known, filled, differ = set(), 0, 0
    for cid in progs:
        progs[cid] = main = tidy(progs[cid])
        keys = [norm(n) for n in names.get(cid, [])]
        known.update(keys)
        cand = [x for k in keys if k for x in by.get(k, [])]
        good = next((x for x in cand if same_schedule(main, xprogs[x], now)), None)
        if good is None:
            differ += bool(cand)
            continue
        progs[cid] = fill(main, xprogs[good])
        filled += len(progs[cid]) > len(main)
    added = set()
    for x, lst in xprogs.items():
        fresh = [n for n in xnames.get(x, []) if norm(n) and norm(n) not in known]
        # Телевизору качать общий список: берём только каналы с русской программой, которая ещё идёт.
        if not fresh or lst[-1][1] <= now or not russian(lst):
            continue
        known.update(norm(n) for n in fresh)
        cid = "x_" + x  # свои id: номера двух источников не должны пересечься
        progs[cid], names[cid] = lst, fresh
        if x in xicons:
            icons[cid] = xicons[x]
        added.add(cid)
    print("второй источник: дополнено каналов %d, расписание не совпало у %d, новых каналов %d" % (filled, differ, len(added)))
    return added


def keep_prev(names, icons, progs, prev):
    """Закрыть оставшиеся дыры передачами из прошлой сборки: свежее расписание всегда важнее.
    Возвращает id каналов, которых сегодня нет ни в одном источнике, а программа ещё идёт."""
    pnames, picons, pprogs, now = prev
    by = {}
    for cid, lst in pprogs.items():
        pprogs[cid] = tidy(lst)
        for n in pnames.get(cid, []):
            by.setdefault(norm(n), cid)
    known, kept, rows, differ = set(), 0, 0, 0
    for cid in progs:
        progs[cid] = main = tidy(progs[cid])
        keys = [k for k in (norm(n) for n in names.get(cid, [])) if k]
        known.update(keys)
        old = next((by[k] for k in keys if k in by), None)
        # Тот же id надёжнее, если и название прежнее: номер могли отдать другому каналу.
        if cid in pprogs and set(keys) & {norm(n) for n in pnames.get(cid, [])}:
            old = cid
        if old is None:
            continue
        if conflict(main, pprogs[old]):  # расписание стало другим — старому не верим
            differ += 1
            continue
        progs[cid] = fill(main, pprogs[old])
        new = len(progs[cid]) - len(main)
        kept += new > 0
        rows += new
    back = set()
    for cid, lst in pprogs.items():
        fresh = [n for n in pnames.get(cid, []) if norm(n) and norm(n) not in known]
        if cid in progs or not fresh or lst[-1][1] <= now:
            continue
        known.update(norm(n) for n in fresh)
        progs[cid], names[cid] = lst, fresh
        if cid in picons:
            icons.setdefault(cid, picons[cid])
        back.add(cid)
    print("прошлая сборка: сохранено передач %d у %d каналов, расписание сменилось у %d, возвращено каналов %d" % (rows, kept, differ, len(back)))
    return back


def write_xmltv(path, names, icons, progs, now):
    """Та же дополненная программа одним файлом XMLTV — для Android-плеера (и любых других).
    Описания — только на полтора суток вокруг «сейчас»: файл заметно меньше."""
    near = 36 * 60
    esc = lambda t: escape("".join(c for c in t if c >= " "), {'"': "&quot;"})
    stamp = lambda t: time.strftime("%Y%m%d%H%M%S +0000", time.gmtime(t * 60))
    with gzip.open(path, "wt", encoding="utf-8", compresslevel=6) as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n')
        # Каналы без передач — в конце и только ради логотипа: при одинаковых названиях
        # плеер берёт первый, то есть тот, у которого программа есть.
        for cid in list(progs) + [c for c in names if c not in progs and c in icons]:
            f.write('<channel id="%s">%s%s</channel>\n' % (
                esc(cid), "".join("<display-name>%s</display-name>" % esc(n) for n in names.get(cid, [])),
                '<icon src="%s"/>' % esc(icons[cid]) if cid in icons else ""))
        for cid, lst in progs.items():
            for s, e, title, desc in lst:
                f.write('<programme start="%s" stop="%s" channel="%s"><title>%s</title>%s</programme>\n' % (
                    stamp(s), stamp(e), esc(cid), esc(title), "<desc>%s</desc>" % esc(desc) if desc and now - near < s < now + near else ""))
        f.write("</tv>\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default="http://cdn.epg.one/epg.xml.gz")
    ap.add_argument("--extra", default="", help="второй источник XMLTV — заполнить дыры")
    ap.add_argument("--prev", default="", help="all.xml.gz прошлой сборки — сохранить прошедшие передачи")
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

    cats = {}
    names, icons, progs = load(a.src, lo, hi, desc_from, a.desc_len, cats)
    extra_ids = set()
    if a.extra:
        try:
            extra_ids = add_extra(names, icons, progs, load(a.extra, lo, hi, desc_from, a.desc_len), now)
        except Exception as e:  # второй источник необязателен
            print("дополнительный источник пропущен: %s" % e)

    if a.prev:
        try:
            back = keep_prev(names, icons, progs, load(a.prev, lo, hi, desc_from, a.desc_len) + (now,))
            extra_ids |= {c for c in back if c.startswith("x_")}
        except Exception as e:  # прошлая сборка необязательна
            print("прошлая сборка пропущена: %s" % e)

    os.makedirs(os.path.join(a.out, "c"), exist_ok=True)
    by_name, by_id, icon_out, now_out = {}, {}, {}, {}
    files = 0
    for cid, lst in progs.items():
        sid = safe_id(cid)
        clean = progs[cid] = tidy(lst)
        rows = []
        for s, e, title, desc in clean:
            r = [s, e - s, title]
            if desc:
                r.append(desc)
            rows.append(r)
        with open(os.path.join(a.out, "c", sid + ".json"), "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
        files += 1
        cur = [[s, e - s, title[:90]] for s, e, title, _ in clean if e > now_lo and s < now_hi][:4 if cid in extra_ids else 8]
        if cur:
            now_out[sid] = cur
        if cid not in extra_ids:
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
    try:  # необязательная часть: ошибка в разборе спорта не должна ломать программу передач
        sp = sport.build(progs, safe_id, set(), now)
        with open(os.path.join(a.out, "sport.json"), "w", encoding="utf-8") as f:
            json.dump(sp, f, ensure_ascii=False, separators=(",", ":"))
        print("спорт: %d трансляций" % len(sp["e"]))
    except Exception as e:
        print("спорт пропущен: %s" % e)
    try:  # «Фильмы в эфире» — тоже необязательная часть
        fl, sr = films.build(progs, cats, safe_id, now)
        for name, data in (("films.json", fl), ("series.json", sr)):
            with open(os.path.join(a.out, name), "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        print("фильмы: %d, серии: %d" % (len(fl["e"]), len(sr["e"])))
    except Exception as e:
        print("фильмы пропущены: %s" % e)
    write_xmltv(os.path.join(a.out, "all.xml.gz"), names, icons, progs, now)
    print("каналов %d, файлов %d, названий %d, логотипов %d, %.0f с" % (len(names), files, len(by_name), len(icon_out), time.time() - t0))


if __name__ == "__main__":
    sys.exit(main())
