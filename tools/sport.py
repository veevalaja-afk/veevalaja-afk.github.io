"""Список спортивных трансляций для приложения «Спорт сегодня» (msx/sport.html).

Берём из программы передач всех каналов передачи вида «Футбол. Лига. Команда – Команда»
(или «Биатлон. Кубок мира. Спринт» для видов без пары соперников). Одна и та же трансляция
на нескольких каналах в одно время — одна запись со списком каналов. Повтор (тот же матч
показывали раньше) помечается: в программе почти никогда не написано, прямой ли это эфир.

sport.json: {"t": время сборки, "k": [виды спорта], "e": [[начало, длительность, вид, турнир,
матч, [id каналов], признаки]]}; признаки: 1 — повтор, 2 — «прямая трансляция» в программе.
Время — минуты от 1970-01-01 UTC, id каналов — как в index.json.
"""
import re
from calendar import timegm

# Название в программе → вид спорта в приложении (порядок = порядок в меню).
KINDS = [
    ("Футбол", r"футбол|пляжный футбол"),
    ("Хоккей", r"хоккей(?! с мячом)"),
    ("Баскетбол", r"баскетбол"),
    ("Волейбол", r"волейбол|пляжный волейбол"),
    ("Теннис", r"теннис|настольный теннис"),
    ("Единоборства", r"бокс|смешанные единоборства|единоборства|мма|mma|ufc|кикбоксинг|борьба|дзюдо|bellator|aca|pfl|one fc"),
    ("Гандбол", r"гандбол"),
    ("Зимние виды", r"биатлон|лыжные гонки|лыжный спорт|фигурное катание|конькобежный спорт|прыжки с трамплина|горные лыжи|сноуборд|керлинг|санный спорт|бобслей|шорт-трек|фристайл"),
    ("Автоспорт", r"формула[- ]?1|формула[- ]?2|автоспорт|автогонки|мотоспорт|motogp|ралли|наскар|nascar|wrc|супербайк"),
    ("Другое", r"футзал|мини-футбол|регби|снукер|бильярд|дартс|водное поло|плавание|лёгкая атлетика|легкая атлетика|"
               r"гимнастика|художественная гимнастика|велоспорт|шахматы|бадминтон|бейсбол|американский футбол|гольф|киберспорт|хоккей с мячом"),
]
# Это не трансляции, а передачи о спорте.
NOT_EVENT = re.compile(r"обзор|превью|новости|все на матч|итоги|студия|магазин|лучшее|лучшие|история|документальн|"
                       r"тотальный футбол|после футбола|специальный репортаж|голы|моменты|диалоги|лица|интервью|"
                       r"вэлкам|разминка|до матча|после матча|профилактика|прогноз|ток-шоу|фильм|сериал|кино|"
                       r"\bhighlights\b|\breview\b|magazine|preview", re.I)
PAIR = re.compile(r"\s[–—-]\s")
LIVE = re.compile(r"прям(ая|ой) (трансляция|эфир)|\bLIVE\b", re.I)
# Без пары соперников — только виды, где соревнование и так понятно по названию.
NO_PAIR_OK = {"Зимние виды", "Автоспорт"}
SHORT_EVENT = re.compile(r"гонка|спринт|масс-старт|эстафета|персьют|квалификация|финал|гран-при|гран при|этап|"
                         r"произвольная|короткая программа|индивидуальная|командн|турнир|чемпионат|кубок", re.I)
KIND_RE = [(name, re.compile(r"^\s*(?:%s)\b" % rx, re.I)) for name, rx in KINDS]
HEAD = re.compile(r"^\s*(%s)[.:,]?\s*" % "|".join(rx for _, rx in KINDS), re.I)


def parse(title):
    """«Хоккей. КХЛ. Динамо (Минск) – Салават Юлаев (Уфа)» → ("Хоккей", "КХЛ", "Динамо (Минск) – Салават Юлаев (Уфа)")."""
    t = " ".join((title or "").replace("\u00a0", " ").split())
    if len(t) < 8 or NOT_EVENT.search(t):
        return None
    t = re.sub(r"\s*\((?:\d{1,2}\+|[0-9]{1,2}\+?)\)\s*$", "", t)  # возрастная пометка
    t = re.sub(r"^(?:прямая трансляция|прямой эфир|live)[.:]?\s*", "", t, flags=re.I)
    kind = None
    for name, rx in KIND_RE:
        if rx.search(t):
            kind = name
            break
    if not kind:
        return None
    m = HEAD.match(t)
    sport_word = m.group(1) if m else ""
    rest = t[m.end():] if m else t
    rest = re.sub(LIVE, "", rest).strip(" .:,")
    # «Лига. Тур 3. А – Б» или «Ла Лига, 17 тур, А – Б»
    rest = re.sub(r"\.?\s*Трансляция из [^.]*\.?", ".", rest, flags=re.I).strip(" .:,")  # «… Трансляция из Казани»
    parts = [p.strip() for p in re.split(r"\.\s+|,\s+(?=[^,]*$)|\.\s*$", rest) if p and p.strip()]
    if not parts:
        return None
    match, tour = None, []
    for i, p in enumerate(parts):
        if PAIR.search(p):
            match = ". ".join(parts[i:])
            tour = parts[:i]
            break
    if match is None:
        if kind not in NO_PAIR_OK or not SHORT_EVENT.search(rest):
            return None
        match, tour = parts[-1], parts[:-1]
    # «Барс – Дизель (14.12.2026)» — матч другого дня, то есть запись.
    old = re.search(r"\s*\((\d{1,2})\.(\d{1,2})\.(\d{2,4})\)", match)
    if old:
        match = (match[:old.start()] + match[old.end():]).strip()
    if "," in match and PAIR.search(match.split(",")[-1]):  # «Ла Лига, 17 тур, Осасуна – Вильярреал»
        bits = [b.strip() for b in match.split(",")]
        tour += bits[:-1]
        match = bits[-1]
    tour = ". ".join(tour)
    if sport_word and sport_word.lower() not in (kind.lower(),) and kind in ("Единоборства", "Зимние виды", "Автоспорт", "Другое"):
        tour = sport_word[:1].upper() + sport_word[1:] + (". " + tour if tour else "")
    return kind, tour[:80], match[:110], old.groups() if old else None


def key(match):
    """Один и тот же матч с разным написанием: без городов в скобках, регистра и знаков."""
    s = re.sub(r"\([^)]*\)", " ", match.lower().replace("ё", "е"))
    return re.sub(r"[^a-zа-я0-9]+", "", s)


def build(progs, safe_id, skip, now, back=12 * 60, ahead=2 * 1440):
    """progs: {канал: [(начало, конец, название, описание)]} (минуты). Каналы из skip не берём."""
    kinds = [k for k, _ in KINDS]
    seen = {}  # (вид, ключ матча) → самое раннее начало за всю программу (до 8 дней назад)
    found = []
    for cid, lst in progs.items():
        if cid in skip:
            continue
        for s, e, title, desc in lst:
            r = parse(title)
            if not r:
                continue
            kind, tour, match, day = r
            k = (kind, key(match))
            if not k[1]:
                continue
            if k not in seen or s < seen[k]:
                seen[k] = s
            if e - s < 20 or e - s > 8 * 60:
                continue
            if now - back <= e and s <= now + ahead:
                live = bool(LIVE.search(title) or LIVE.search(desc or ""))
                if day:  # дата матча раньше даты показа — запись
                    try:
                        played = timegm(((int(day[2]) % 100) + 2000, int(day[1]), int(day[0]), 23, 59, 0, 0, 0, 0)) // 60
                        if played < s:
                            seen[k] = min(seen[k], played - 1440)
                    except ValueError:
                        pass
                found.append((s, e, kind, tour, match, cid, live, k))
    # Одна трансляция на нескольких каналах (начало ±10 минут) — одна запись.
    found.sort(key=lambda r: (r[7], r[0]))
    events = []
    for s, e, kind, tour, match, cid, live, k in found:
        last = events[-1] if events else None
        if last and last["k"] == k and abs(s - last["s"]) <= 10:
            if safe_id(cid) not in last["c"]:
                last["c"].append(safe_id(cid))
            last["live"] = last["live"] or live
            last["e"] = max(last["e"], e)
            if len(tour) > len(last["tour"]):
                last["tour"] = tour
            continue
        events.append({"s": s, "e": e, "kind": kind, "tour": tour, "match": match, "c": [safe_id(cid)], "live": live, "k": k})
    out = []
    for ev in sorted(events, key=lambda x: (x["s"], x["kind"], x["match"])):
        flags = (1 if ev["s"] > seen[ev["k"]] + 30 else 0) | (2 if ev["live"] else 0)
        out.append([ev["s"], ev["e"] - ev["s"], kinds.index(ev["kind"]), ev["tour"], ev["match"], ev["c"], flags])
    return {"t": now, "k": kinds, "e": out}
