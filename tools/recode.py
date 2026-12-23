#!/usr/bin/env python3
"""Смена кода плейлиста или самого плейлиста под прежним кодом.

1 — сменить код: спрашивает старый и новый код (на экране — звёздочки) и перешифровывает
файлы msx/codes/<id>.txt и msx/codes/k/<id>.txt. Старые файлы удаляются только после проверки новых.
2 — сменить плейлист: код прежний, внутри файла — новая ссылка (и по желанию название).
3 — добавить новый плейлист под новым кодом (IPTV Player или Кинозал — видно по ссылке).
4 — опубликовать то, что уже изменено. После 1–3 программа предлагает опубликовать сама.
Коды, ссылки и ключи на экран не выводятся.

    python tools/recode.py
"""
import msvcrt, os, random, re, subprocess, sys, time, urllib.error, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import addcode as A

# Только то, что есть на экранной клавиатуре плееров (LAYOUTS в app.js и kino.js).
KEYS = set("1234567890-.qwertyuiop/:asdfghjkl_?=zxcvbnm&%+@#йцукенгшщзхъфывапролджэёячсмитьбю,!")
MIN = 14


def ask(prompt):
    """Ввод со звёздочками; Tab — показать или скрыть введённое."""
    out, val = sys.stdout, ""
    plain = "да или нет" in prompt or prompt.startswith("Введите 1")  # тут скрывать нечего
    show = plain
    out.write(prompt); out.flush()
    while True:
        c = msvcrt.getwch()
        if c in "\r\n":
            break
        if c == "\x03":
            raise KeyboardInterrupt
        if c == "\x00" or (c == "\xe0" and msvcrt.kbhit()):  # стрелки, F1… — второй знак пропускаем
            msvcrt.getwch(); continue
        if c == "\t":
            show = not show
            out.write("\b \b" * len(val) + (val if show else "*" * len(val)))
        elif c == "\b":
            if val:
                val = val[:-1]; out.write("\b \b")
        elif c >= " ":
            val += c; out.write(c if show else "*")
        out.flush()
    if show and not plain:  # введённое на экране не оставляем
        out.write("\b \b" * len(val) + "*" * len(val))
    out.write("\n"); out.flush()
    return val


def read(path):
    with open(path, encoding="ascii") as f:
        return f.read()


def problem(code, old):
    """Чем плох новый код; None — годится."""
    if code == old:
        return "Это старый код."
    if code != code.strip() or "  " in code:
        return "Уберите пробелы в начале, в конце и двойные."
    bad = sorted({c for c in code if c != " " and c.lower() not in KEYS})
    if bad:
        return "Этих знаков нет на клавиатуре плеера: " + " ".join(bad)
    if len(code) < MIN:
        return "Слишком короткий: нужно не меньше %d знаков, сейчас %d." % (MIN, len(code))
    if len(set(code.lower())) < 8:
        return "Слишком однообразный: нужно больше разных букв и цифр."
    if not re.search(r"\d", code):
        return "Добавьте хотя бы одну цифру."
    if re.search(r"[a-z]", code, re.I) and re.search(r"[а-яё]", code, re.I):
        return "Русские и английские буквы вместе легко перепутать. Возьмите один язык."
    return None


def input_(ask, prompt):
    return ask(prompt).strip().lower() in ("да", "д", "yes", "y")


def new_link(obj, ask, say):
    """Новая ссылка от провайдера (Enter — оставить прежнюю). Возвращает новый объект или None при ошибке."""
    portal = obj.get("t") == "portal"
    say("\nЕсли провайдер дал новую ссылку для «%s», вставьте её (правая кнопка мыши)." % obj["n"])
    link = ask("Новая ссылка (просто Enter — оставить прежнюю): ").strip()
    if not link:
        return dict(obj)
    if portal:
        m = re.match(r"^portal::\[key:([^\]]+)\](https?://\S+)$", link)
        if not m:
            say("Для Кинозала нужна строка вида portal::[key:КЛЮЧ]http://адрес/api/v1/"); return None
        return dict(obj, u=m.group(2), k=m.group(1))
    if not re.match(r"^https?://\S+$", link):
        say("Это не похоже на ссылку."); return None
    say("Загружаю плейлист…")
    try:
        text = A.fetch(link)
    except Exception as e:
        say("Не удалось загрузить плейлист (%s)." % type(e).__name__); return None
    if "#EXTINF" not in text:
        say("По этой ссылке не плейлист."); return None
    say("Загружено каналов: %d" % text.count("#EXTINF"))
    r = dict(obj, u=link)
    if "m" in obj:
        r["m"] = text
    return r


def find(code, say):
    """Что лежит под кодом: [(папка, файл, содержимое)]."""
    fid, key = A.derive(code)
    found = []
    for folder, app in ((A.OUT, "IPTV Player"), (A.KOUT, "Кинозал")):
        path = os.path.join(folder, fid + ".txt")
        if os.path.exists(path):
            obj = A.open_(key, read(path))
            found.append((folder, path, obj))
            say("Найдено: %s — «%s»" % (app, obj["n"]))
    if not found:
        say("Такого кода нет. Проверьте язык и большие буквы. Ничего не изменено.")
    return found


def relink(ask, say):
    """Другой плейлист под прежним кодом."""
    code = ask("Код (он останется прежним): ")
    key = A.derive(code)[1]
    changed = 0
    for _, path, obj in find(code, say):
        while True:
            new = new_link(obj, ask, say)
            if new is not None:
                break
            say("Попробуйте ещё раз (Enter — оставить прежнюю).")
        if new == obj:
            say("«%s» — без изменений." % obj["n"]); continue
        name = ask("Новое название (Enter — оставить «%s»; Tab — показать введённое): " % obj["n"]).strip()
        if name:
            new["n"] = name
        tmp = path + ".new"
        try:
            with open(tmp, "w", encoding="ascii", newline="") as f:
                f.write(A.seal(key, new))
            if A.open_(key, read(tmp)) != new:
                raise ValueError("проверка не прошла")
            os.replace(tmp, path)  # прежний файл заменяется только проверенным новым
        except Exception as e:
            if os.path.exists(tmp):
                os.remove(tmp)
            say("Ошибка: %s. «%s» остался прежним." % (e, obj["n"])); continue
        changed += 1
        say("Плейлист заменён: «%s»" % new["n"])
    if not changed:
        say("Ничего не изменено."); return 1
    say("\nГотово! Код прежний, заменено плейлистов: %d." % changed)
    return 0


ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SITE = "http://veeiptv.duckdns.org/"
WAIT = 300  # секунд ждать сборку сайта


def git(*args):
    p = subprocess.run(["git", "-C", ROOT] + list(args), capture_output=True, stdin=subprocess.DEVNULL,
                       text=True, encoding="utf-8", errors="replace", timeout=120)
    return p.returncode, p.stdout


def web(path):
    """Файл с сайта; None — его там нет (404)."""
    try:
        with urllib.request.urlopen("%s%s?t=%d" % (SITE, path, random.randrange(10 ** 9)), timeout=15) as f:
            return f.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def pending():
    """Изменённые файлы кодов, которых ещё нет на GitHub (и незакоммиченные, и неотправленные)."""
    if git("add", "-A", "--", "msx/codes")[0]:
        raise RuntimeError("git add")
    code, out = git("diff", "--cached", "--name-only", "--no-renames", "origin/main", "--", "msx/codes")
    if code:
        raise RuntimeError("git diff")
    return [x for x in out.split("\n") if x.endswith(".txt")]


def publish(ask, say):
    help_ = "Изменения сохранены на компьютере. Попробуйте позже (вариант 4) или напишите Claude."
    try:
        if git("rev-parse", "--abbrev-ref", "HEAD")[1].strip() != "main" or git("fetch", "-q", "origin")[0]:
            say("Нет связи с GitHub. " + help_); return 1
        files = pending()
        if not files:
            say("Публиковать нечего: на сайте уже всё новое."); return 0
        if not input_(ask, "\nОпубликовать сейчас? Напишите да или нет: "):
            say("Не опубликовано, на сайте пока всё по-старому. Опубликовать позже — вариант 4."); return 0
        say("Отправляю…")
        # В коммит идут только файлы кодов, остальные правки в папке не трогаем.
        if git("diff", "--cached", "--quiet", "--", "msx/codes")[0] and \
                git("commit", "-q", "-m", "Плейлисты по коду: обновление", "--", "msx/codes")[0]:
            say("Не удалось сохранить изменения. " + help_); return 1
        if git("push", "-q", "origin", "main")[0]:
            if git("pull", "-q", "--rebase", "--autostash", "origin", "main")[0]:
                git("rebase", "--abort")
                say("Не удалось отправить. " + help_); return 1
            if git("push", "-q", "origin", "main")[0]:
                say("Не удалось отправить. " + help_); return 1
    except Exception as e:
        say("Не удалось опубликовать (%s). %s" % (type(e).__name__, help_)); return 1
    say("Отправлено. Жду, пока сайт обновится, обычно около двух минут. Окно не закрывайте…")
    end = time.time() + WAIT
    while files and time.time() < end:
        left = []
        for f in files:
            path = os.path.join(ROOT, f)
            want = open(path, "rb").read() if os.path.exists(path) else None
            try:
                if web(f) != want:
                    left.append(f)
            except Exception:
                left.append(f)
        files = left
        if files:
            time.sleep(min(5, WAIT))
    if files:
        say("Отправлено, но сайт ещё не обновился. Подождите несколько минут и попробуйте код в плеере.")
        say("Если не подойдёт — напишите Claude."); return 1
    say("\nОпубликовано и проверено. Код можно вводить в плеере."); return 0


def main(ask, say):
    say("Вместо букв появляются звёздочки. Клавиша Tab показывает введённое.\n")
    say("  1 — сменить код (плейлист тот же)")
    say("  2 — сменить плейлист (код тот же)")
    say("  3 — добавить новый плейлист под новым кодом (IPTV Player или Кинозал)")
    say("  4 — опубликовать то, что уже изменено\n")
    while True:
        c = ask("Введите 1, 2, 3 или 4 и нажмите Enter: ").strip()
        if c == "1":
            return run(ask, say) or publish(ask, say)
        if c == "2":
            return relink(ask, say) or publish(ask, say)
        if c == "3":
            return add(ask, say) or publish(ask, say)
        if c == "4":
            return publish(ask, say)
        if not c:
            say("Отменено. Ничего не изменено."); return 1


def ask_code(old, ask, say):
    """Новый код, введённый дважды; None — отмена."""
    say("\nНовый код: не меньше %d знаков, несколько не связанных слов и цифры, на одном языке." % MIN)
    say("Сначала запишите его на бумаге: восстановить его потом нельзя.")
    while True:
        new = ask("Новый код: ")
        if not new:
            say("Отменено. Ничего не изменено."); return None
        p = problem(new, old)
        if p:
            say(p + " Попробуйте ещё раз (пустой ввод — отмена)."); continue
        if ask("Новый код ещё раз: ") != new:
            say("Не совпало. Попробуйте ещё раз."); continue
        return new


def add(ask, say):
    """Новый плейлист под новым кодом; приложение определяется по ссылке."""
    say("\nВставьте ссылку на плейлист (правая кнопка мыши).")
    say("Для IPTV Player: http://…   Для Кинозала: portal::[key:КЛЮЧ]http://адрес/api/v1/")
    while True:
        link = ask("Ссылка: ").strip()
        if not link:
            say("Отменено. Ничего не изменено."); return 1
        m = re.match(r"^portal::\[key:([^\]]+)\](https?://\S+)$", link)
        if m:
            folder, app, obj = A.KOUT, "Кинозал", {"n": "", "t": "portal", "u": m.group(2), "k": m.group(1)}
            break
        if not re.match(r"^https?://\S+$", link):
            say("Это не похоже на ссылку. Попробуйте ещё раз (пустой ввод — отмена)."); continue
        say("Загружаю плейлист…")
        try:
            text = A.fetch(link)
        except Exception as e:
            say("Не удалось загрузить плейлист (%s). Попробуйте ещё раз (пустой ввод — отмена)." % type(e).__name__); continue
        if "#EXTINF" not in text:
            say("По этой ссылке не плейлист. Попробуйте ещё раз (пустой ввод — отмена)."); continue
        say("Загружено каналов: %d" % text.count("#EXTINF"))
        folder, app, obj = A.OUT, "IPTV Player", {"n": "", "u": link, "m": text}
        break
    say("Это плейлист для: %s" % app)
    while not obj["n"]:
        obj["n"] = ask("Название плейлиста (Tab — показать введённое): ").strip()
    while True:
        code = ask_code(None, ask, say)
        if code is None:
            return 1
        fid, key = A.derive(code)
        path = os.path.join(folder, fid + ".txt")
        if not os.path.exists(path):
            break
        say("Под этим кодом в «%s» уже есть «%s». Нужен другой код (а заменить тот плейлист — вариант 2)."
            % (app, A.open_(key, read(path))["n"]))
    try:
        os.makedirs(folder, exist_ok=True)
        with open(path, "w", encoding="ascii", newline="") as f:
            f.write(A.seal(key, obj))
        if A.open_(key, read(path)) != obj:
            raise ValueError("проверка не прошла")
    except Exception as e:
        if os.path.exists(path):
            os.remove(path)
        say("Ошибка: %s. Ничего не изменено." % e); return 1
    say("\nГотово! «%s» (%s) добавлен под новым кодом." % (obj["n"], app))
    return 0


def run(ask, say):
    old = ask("Старый код: ")
    found = find(old, say)
    if not found:
        return 1
    todo = []
    for folder, path, obj in found:
        obj = new_link(obj, ask, say)
        if obj is None:
            say("Ничего не изменено."); return 1
        todo.append((folder, path, obj))

    new = ask_code(old, ask, say)
    if new is None:
        return 1
    nid, nkey = A.derive(new)
    dst = [(os.path.join(folder, nid + ".txt"), path, obj) for folder, path, obj in todo]
    # Под новым кодом уже может лежать другой плейлист (хотят один код на всё): в каждом приложении — только один.
    drop, move = [], []
    for d, path, obj in dst:
        if not os.path.exists(d):
            move.append((d, path, obj)); continue
        say("\nПод новым кодом уже есть плейлист «%s», он останется." % A.open_(nkey, read(d))["n"])
        yes = input_(ask, "Удалить старый «%s», который был под старым кодом? Напишите да или нет: " % obj["n"])
        if yes:
            drop.append(path)
        else:
            say("Хорошо, «%s» остаётся под старым кодом." % obj["n"])
    dst = move
    if not dst and not drop:
        say("Ничего не изменено."); return 1

    done = []
    try:
        for d, _, obj in dst:
            done.append(d)
            with open(d, "w", encoding="ascii", newline="") as f:
                f.write(A.seal(nkey, obj))
            if A.open_(nkey, read(d)) != obj:
                raise ValueError("проверка не прошла")
    except Exception as e:
        for d in done:
            if os.path.exists(d):
                os.remove(d)
        say("Ошибка: %s. Старый код остался." % e); return 1
    for path in [p for _, p, _ in dst] + drop:
        os.remove(path)
    say("\nГотово! Под новым кодом: %d, удалено старых: %d." % (len(dst), len(drop)))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(ask, print))
    except (KeyboardInterrupt, EOFError):
        print("\nПрервано."); sys.exit(1)
