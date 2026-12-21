#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Запасной путь для сборки сайта: когда источник программы (epg.one) недоступен,
копируем уже опубликованную программу передач с нашего же сайта, чтобы обновление
кода сайта не ждало, пока источник оживёт. Программа остаётся прежней до следующей
удачной сборки.

  python tools/epg_mirror.py --out _site/epg [--base http://veeiptv.duckdns.org/epg/]

Копирует index.json, now.json, sport.json, films.json, series.json и c/<id>.json для всех каналов из индекса.
Только стандартная библиотека Python 3.
"""
import argparse
import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor


def get(url, tries=3):
    last = None
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "epg-mirror"})
            return urllib.request.urlopen(req, timeout=60).read()
        except Exception as e:  # повтор при сетевой ошибке
            last = e
    raise last


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--base", default="http://veeiptv.duckdns.org/epg/")
    a = ap.parse_args()
    base = a.base.rstrip("/") + "/"
    os.makedirs(os.path.join(a.out, "c"), exist_ok=True)

    index = get(base + "index.json")
    meta = json.loads(index.decode("utf-8"))
    ids = set(meta.get("n", {}).values()) | set(meta.get("i", {}).values())
    for name, data in (("index.json", index), ("now.json", get(base + "now.json"))):
        with open(os.path.join(a.out, name), "wb") as f:
            f.write(data)

    try:  # файл для Android-плеера; нет его — не повод бросать копирование
        with open(os.path.join(a.out, "all.xml.gz"), "wb") as f:
            f.write(get(base + "all.xml.gz"))
    except Exception as e:
        print("all.xml.gz не скопирован: %s" % e)
        if os.path.exists(os.path.join(a.out, "all.xml.gz")):
            os.remove(os.path.join(a.out, "all.xml.gz"))

    for name in ("sport.json", "films.json", "series.json"):  # списки «Спорта сегодня» и «Кино в эфире»
        try:
            with open(os.path.join(a.out, name), "wb") as f:
                f.write(get(base + name))
        except Exception as e:
            print("%s не скопирован: %s" % (name, e))
            if os.path.exists(os.path.join(a.out, name)):
                os.remove(os.path.join(a.out, name))

    failed = []

    def one(cid):
        try:
            data = get(base + "c/" + cid + ".json")
        except Exception:
            failed.append(cid)
            return
        with open(os.path.join(a.out, "c", cid + ".json"), "wb") as f:
            f.write(data)

    with ThreadPoolExecutor(16) as pool:
        list(pool.map(one, sorted(ids)))
    print("скопировано каналов: %d, не удалось: %d" % (len(ids) - len(failed), len(failed)))
    # Немного пропусков не страшно (у канала просто не будет программы), массовый сбой — ошибка.
    return 1 if len(failed) > max(20, len(ids) // 10) else 0


if __name__ == "__main__":
    sys.exit(main())
