#!/usr/bin/env python3
"""Плейлист по коду для MSX-плеера.

    python tools/addcode.py <код> <название> <ссылка на плейлист> [--no-copy]
    python tools/addcode.py --portal <код> <название> "portal::[key:КЛЮЧ]http://…/api/v1/"
                                                   (плейлист-медиатека для «Кинозала»)
    python tools/addcode.py --check <код>          (проверить, что код есть, и показать название)

Создаёт файл msx/codes/<id>.txt (для «Кинозала» — msx/codes/k/<id>.txt) — зашифрованные название, ссылку и (по умолчанию) копию
самого плейлиста. Копия нужна, когда сервер плейлиста не даёт браузеру его читать
(например, дважды шлёт Access-Control-Allow-Origin) — тогда плеер берёт её.

Код (с учётом регистра) в файлах не хранится: из него PBKDF2-SHA256 (20000 повторов,
соль "veeiptv-code-v1") выводятся 32 байта: первые 16 — имя файла (hex), вторые 16 — ключ.
Шифр: поток SHA256(ключ || nonce || номер блока) XOR данные. Файл = base64(nonce16 || шифротекст).
Расшифровка в плеере — msx/js/app.js, блок «Плейлист по коду» (тот же алгоритм на JS).
Ссылки с токенами коммитить можно только в таком виде — открытыми их в репозиторий не класть.
"""
import base64, hashlib, json, os, sys, urllib.request

SALT = b"veeiptv-code-v1"
ITER = 20000
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "msx", "codes")
KOUT = os.path.join(OUT, "k")  # коды «Кинозала» отдельно: то же слово может быть кодом и в IPTV Player


def derive(code):
    dk = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), SALT, ITER, 32)
    return dk[:16].hex(), dk[16:]


def stream(key, nonce, data):
    out = bytearray(len(data))
    for b in range(0, len(data), 32):
        ks = hashlib.sha256(key + nonce + (b // 32).to_bytes(4, "big")).digest()
        chunk = data[b:b + 32]
        for i, c in enumerate(chunk):
            out[b + i] = c ^ ks[i]
    return bytes(out)


def seal(key, obj):
    nonce = os.urandom(16)
    plain = ("VEE1" + json.dumps(obj, ensure_ascii=False, separators=(",", ":"))).encode("utf-8")
    return base64.b64encode(nonce + stream(key, nonce, plain)).decode("ascii")


def open_(key, text):
    raw = base64.b64decode(text)
    plain = stream(key, raw[:16], raw[16:]).decode("utf-8")
    if not plain.startswith("VEE1"):
        raise ValueError("код не подошёл")
    return json.loads(plain[4:])


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def main(argv):
    if len(argv) == 2 and argv[0] == "--check":
        fid, key = derive(argv[1])
        found = 0
        path = os.path.join(OUT, fid + ".txt")
        if os.path.exists(path):
            d = open_(key, open(path, encoding="ascii").read()); found = 1
            print("IPTV Player: «%s», копия плейлиста: %s" % (d["n"], "%d каналов" % d["m"].count("#EXTINF") if d.get("m") else "нет"))
        path = os.path.join(KOUT, fid + ".txt")
        if os.path.exists(path):
            d = open_(key, open(path, encoding="ascii").read()); found = 1
            print("Кинозал: медиатека «%s»" % d["n"])
        if not found:
            print("Код не найден"); return 1
        return 0
    if argv and argv[0] == "--portal":
        if len(argv) != 4:
            print(__doc__); return 2
        import re
        code, name, link = argv[1:]
        m = re.match(r"^portal::\[key:([^\]]+)\](https?://\S+)$", link.strip())
        if not m:
            print("Ожидается строка вида portal::[key:КЛЮЧ]http://адрес/api/v1/"); return 2
        obj = {"n": name, "t": "portal", "u": m.group(2), "k": m.group(1)}
        fid, key = derive(code)
        os.makedirs(KOUT, exist_ok=True)
        path = os.path.join(KOUT, fid + ".txt")
        was = os.path.exists(path)
        with open(path, "w", encoding="ascii", newline="") as f:
            f.write(seal(key, obj))
        print("%s: msx/codes/k/%s.txt (медиатека «%s»)" % ("Заменён" if was else "Готово", fid, name))
        return 0
    copy = "--no-copy" not in argv
    argv = [a for a in argv if a != "--no-copy"]
    if len(argv) != 3:
        print(__doc__); return 2
    code, name, url = argv
    obj = {"n": name, "u": url}
    if copy:
        m3u = fetch(url)
        if "#EXTINF" not in m3u:
            print("По ссылке не M3U-плейлист"); return 1
        obj["m"] = m3u
    fid, key = derive(code)
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, fid + ".txt")
    with open(path, "w", encoding="ascii", newline="") as f:
        f.write(seal(key, obj))
    print("Готово: msx/codes/%s.txt (%d КБ)%s" % (fid, os.path.getsize(path) // 1024,
          ", копия: %d каналов" % obj["m"].count("#EXTINF") if copy else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
