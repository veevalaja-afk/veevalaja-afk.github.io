#!/usr/bin/env python3
"""Смена кода плейлиста: спрашивает старый и новый код (на экране — звёздочки) и перешифровывает
файлы msx/codes/<id>.txt и msx/codes/k/<id>.txt. Старые файлы удаляются только после проверки новых.
Коды, ссылки и ключи на экран не выводятся.

    python tools/recode.py
"""
import msvcrt, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import addcode as A

# Только то, что есть на экранной клавиатуре плееров (LAYOUTS в app.js и kino.js).
KEYS = set("1234567890-.qwertyuiop/:asdfghjkl_?=zxcvbnm&%+@#йцукенгшщзхъфывапролджэёячсмитьбю,!")
MIN = 14


def ask(prompt):
    """Ввод со звёздочками; Tab — показать или скрыть введённое."""
    out, val, show = sys.stdout, "", False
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
    if show:  # введённое на экране не оставляем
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


def run(ask, say):
    say("Смена кода плейлиста. Вместо букв появляются звёздочки. Клавиша Tab показывает введённое.\n")
    old = ask("Старый код: ")
    fid, key = A.derive(old)
    found = []
    for folder, app in ((A.OUT, "IPTV Player"), (A.KOUT, "Кинозал")):
        path = os.path.join(folder, fid + ".txt")
        if os.path.exists(path):
            obj = A.open_(key, read(path))
            found.append((folder, path, obj))
            say("Найдено: %s — «%s»" % (app, obj["n"]))
    if not found:
        say("Такого кода нет. Проверьте язык и большие буквы. Ничего не изменено."); return 1

    todo = []
    for folder, path, obj in found:
        obj = new_link(obj, ask, say)
        if obj is None:
            say("Ничего не изменено."); return 1
        todo.append((folder, path, obj))

    say("\nНовый код: не меньше %d знаков, несколько не связанных слов и цифры, на одном языке." % MIN)
    say("Сначала запишите его на бумаге: восстановить его потом нельзя.")
    while True:
        new = ask("Новый код: ")
        if not new:
            say("Отменено. Ничего не изменено."); return 1
        p = problem(new, old)
        if p:
            say(p + " Попробуйте ещё раз (пустой ввод — отмена)."); continue
        if ask("Новый код ещё раз: ") != new:
            say("Не совпало. Попробуйте ещё раз."); continue
        break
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
    say("\nГотово! Под новым кодом: %d, удалено старых: %d. Напишите Claude «готово», чтобы опубликовать." % (len(dst), len(drop)))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(run(ask, print))
    except (KeyboardInterrupt, EOFError):
        print("\nПрервано."); sys.exit(1)
