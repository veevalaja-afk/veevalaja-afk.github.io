"""Фильмы и сериалы в эфире для приложения «Фильмы в эфире» (msx/films.html).

Берём из программы передач epg.one (там у передач есть категории: «Фильм», «Сериал», «Комедия»…):
фильм — категория «Фильм» или жанр (тогда не короче часа и без «серии» в названии); жанр — из
категорий, иначе из первой строки описания («Приключения, Франция, 2006 г.»).

films.json:  {"t": время сборки, "g": [жанры], "e": [[начало, длительность, жанр, «страна, год», название, [id каналов]]]}
series.json: то же для сериалов (жанр — всегда последний, «Сериалы»), окно короче: их в эфире в разы больше.
Время — минуты от 1970-01-01 UTC, id каналов — как в index.json.
"""
import re

# Жанры в меню (порядок = порядок в меню) и слова, по которым их узнаём в категориях и описании.
GENRES = [
    ("Боевики", r"боевик|экшн|action"),
    ("Комедии", r"комеди|comedy"),
    ("Мелодрамы", r"мелодрам|романтич"),
    ("Драмы", r"драм"),
    ("Триллеры и ужасы", r"триллер|ужас|хоррор|мистик"),
    ("Фантастика и фэнтези", r"фантаст|фэнтези|фантази"),
    ("Приключения", r"приключ|вестерн"),
    ("Детективы и криминал", r"детектив|криминал"),
    ("Военные и исторические", r"военн|историч|биограф"),
    ("Мультфильмы", r"мультфильм|анимац|animation"),
    ("Другие фильмы", None),
]
SERIES = "Сериалы"
G_RE = [(i, re.compile(rx, re.I)) for i, (_, rx) in enumerate(GENRES) if rx]
OTHER = len(GENRES) - 1
GENRE_CATS = re.compile(r"боевик|комеди|мелодрам|драм|триллер|ужас|фантаст|фэнтези|приключ|детектив|криминал|военн|вестерн|мультфильм", re.I)
NOT_FILM = re.compile(r"\bсери[яи]\b|\bсезон\b|\bвыпуск\b|\bэпизод\b|\d+-я с\.|\bшоу\b|новости|концерт|трансляци", re.I)
YEAR = re.compile(r"(?:^|[\s,(])((?:19|20)\d\d)\s*(?:г\.|год|$|[),])")


def genre_of(cats, first):
    for i, rx in G_RE:
        if any(rx.search(c) for c in cats):
            return i
    if YEAR.search(first):  # «Приключения, Фантазия, Франция, 2006 г.»
        head = first[: YEAR.search(first).start()]
        for i, rx in G_RE:
            if rx.search(head):
                return i
    return OTHER


CC = {"US": "США", "GB": "Великобритания", "FR": "Франция", "DE": "Германия", "SU": "СССР", "RU": "Россия", "KR": "Корея",
      "UA": "Украина", "KZ": "Казахстан", "BY": "Беларусь", "CZ": "Чехия", "IT": "Италия", "ES": "Испания", "CA": "Канада",
      "JP": "Япония", "IN": "Индия", "CN": "Китай", "AU": "Австралия", "PL": "Польша", "TR": "Турция", "SE": "Швеция",
      "DK": "Дания", "NO": "Норвегия", "FI": "Финляндия", "BE": "Бельгия", "NL": "Нидерланды", "IE": "Ирландия", "NZ": "Новая Зеландия"}
EPISODE = re.compile(r"^\s*(?:Серия|Эпизод|Выпуск)\s+\d", re.I)


def info_of(first):
    """«Приключения, Фантазия, Франция, 2006 г.» → «Франция, 2006»; «SU, 1958 г.» → «SU, 1958»."""
    m = YEAR.search(first)
    if not m:
        return ""
    head = [p.strip() for p in first[: m.start()].split(",") if p.strip()]
    head = [p for p in head if not GENRE_CATS.search(p) and not re.search(r"фантази|анимац", p, re.I)]
    if head and all(re.fullmatch(r"[A-Z]{2}", p) for p in head):  # «FR, DE, US, 2017 г.»
        head = [CC.get(p, p) for p in head][:2]
    elif head:
        head = [head[-1]] if len(head[-1]) <= 24 else []
    return ", ".join(head + [m.group(1)])


def clean_title(t):
    t = " ".join((t or "").split())
    t = re.sub(r"\s*\((?:\d{1,2}\+)\)\s*$", "", t)
    t = re.sub(r"^(?:х/ф|т/с|м/ф|фильм|кино)[.:]?\s+", "", t, flags=re.I)
    if t.startswith("«") and t.count("«") == 1 and "»" in t:  # «Название» (16+) → Название
        t = t[1:].replace("»", "", 1)
    t = re.sub(r"(?<![.!?:])\s+Эпизод\s+(\d+)$", r". Эпизод \1", t)
    return t[:100]


def build(progs, cats, safe_id, now, back=7 * 1440, ahead=2 * 1440, s_back=3 * 60, s_ahead=12 * 60):
    """progs: {канал: [(начало, конец, название, описание)]}; cats: {(канал, начало): [категории]} основного источника."""
    films, series = {}, {}
    for cid, lst in progs.items():
        for s, e, title, desc in lst:
            c = cats.get((cid, s))
            if not c:
                continue
            first = (desc or "").split("\n")[0][:160]
            d = e - s
            is_series = "Сериал" in c or "Мультсериал" in c or bool(EPISODE.match(first)) or bool(re.search(r"\sЭпизод\s+\d+$", title or ""))
            is_film = not is_series and ("Фильм" in c or "Мультфильм" in c or
                                         (any(GENRE_CATS.search(x) for x in c) and d >= 60 and not NOT_FILM.search(title)))
            if is_film and (d < 40 or d > 5 * 60):
                continue
            if is_series and (d < 15 or d > 4 * 60):
                continue
            if is_film and now - back <= e and s <= now + ahead:
                t = clean_title(title)
                k = (s, t.lower())
                ev = films.get(k)
                if ev:
                    if safe_id(cid) not in ev[5]:
                        ev[5].append(safe_id(cid))
                    continue
                films[k] = [s, d, genre_of(c, first), info_of(first), t, [safe_id(cid)]]
            elif is_series and now - s_back <= e and s <= now + s_ahead:
                t = clean_title(title)
                k = (s, t.lower())
                ev = series.get(k)
                if ev:
                    if safe_id(cid) not in ev[5]:
                        ev[5].append(safe_id(cid))
                    continue
                series[k] = [s, d, len(GENRES), info_of(first), t, [safe_id(cid)]]
    g = [n for n, _ in GENRES] + [SERIES]
    order = lambda r: (r[0], r[4])
    return ({"t": now, "g": g, "e": sorted(films.values(), key=order)},
            {"t": now, "g": g, "e": sorted(series.values(), key=order)})
