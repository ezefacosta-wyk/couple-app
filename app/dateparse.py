"""Parser simple de fechas/horas en castellano rioplatense para el bot.

Reglas: el "cuándo" va AL PRINCIPIO del texto. Ejemplos válidos:
    hoy 21:00 ...          mañana ...            pasado mañana 9hs ...
    viernes 20:30 ...      el 15 ...             20/12 ...    20/12/2027 18:00 ...
    a las 18 ...           en 2h ...             en 1h30m ...  30m ...
Extras que pueden ir en cualquier parte:
    @nombre / @ambos  -> a quién va
    !30m !2h !1d      -> aviso antes del evento   (!no = sin aviso)
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from . import config

WEEKDAYS = {"lunes": 0, "martes": 1, "miercoles": 2, "jueves": 3,
            "viernes": 4, "sabado": 5, "domingo": 6,
            "lun": 0, "mar": 1, "mie": 2, "jue": 3, "vie": 4, "sab": 5, "dom": 6}
FILLER = {"el", "este", "esta", "proximo", "proxima", "prox", "para", "a", "las", "la", "de"}

RE_DATE = re.compile(r"^(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](\d{2}|\d{4}))?$")
RE_TIME = re.compile(r"^(\d{1,2})(?::|\.)(\d{2})(?:h|hs|hrs)?$|^(\d{1,2})(?:hs|hrs)$")
RE_REL = re.compile(r"^(?=\d)(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)(?:m|min))?$")
RE_ALERT = re.compile(r"(?:^|\s)!(no|sin|\d+)([mhd])?(?=\s|$)", re.I)
RE_OWNER = re.compile(r"(?:^|\s)@(\w+)", re.U)


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    return "".join(c for c in s if not unicodedata.combining(c)).strip(",;")


@dataclass
class When:
    date: date | None = None
    time: time | None = None
    rest: str = ""

    @property
    def date_s(self) -> str | None:
        return self.date.isoformat() if self.date else None

    @property
    def time_s(self) -> str | None:
        return self.time.strftime("%H:%M") if self.time else None


def _rel_delta(tok: str) -> timedelta | None:
    m = RE_REL.match(tok)
    if not m or not any(m.groups()):
        return None
    d, h, mi = (int(x) if x else 0 for x in m.groups())
    return timedelta(days=d, hours=h, minutes=mi)


def _parse_time(tok: str) -> time | None:
    m = RE_TIME.match(tok)
    if not m:
        return None
    h, mi = (int(m.group(1)), int(m.group(2))) if m.group(1) else (int(m.group(3)), 0)
    if h == 24:
        h = 0
    if 0 <= h < 24 and 0 <= mi < 60:
        return time(h, mi)
    return None


def _parse_date(tok: str, today: date) -> date | None:
    m = RE_DATE.match(tok)
    if not m:
        return None
    d, mo = int(m.group(1)), int(m.group(2))
    y = m.group(3)
    try:
        if y:
            year = int(y) + (2000 if len(y) == 2 else 0)
            return date(year, mo, d)
        cand = date(today.year, mo, d)
        return cand if cand >= today else date(today.year + 1, mo, d)
    except ValueError:
        return None


def _day_of_month(n: int, today: date) -> date | None:
    try:
        cand = date(today.year, today.month, n)
        if cand >= today:
            return cand
    except ValueError:
        pass
    y, m = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
    try:
        return date(y, m, n)
    except ValueError:
        return None


def parse_when(text: str, now: datetime | None = None) -> When:
    now = now or config.now()
    today = now.date()
    toks = text.split()
    w = When()
    i = 0
    while i < len(toks):
        t = _norm(toks[i])
        nxt = _norm(toks[i + 1]) if i + 1 < len(toks) else ""

        # relativo: "en 2h", o "2h" como primer token
        if t == "en" and _rel_delta(nxt) and w.date is None and w.time is None:
            dt = now + _rel_delta(nxt)
            w.date, w.time = dt.date(), dt.time()
            i += 2
            continue
        if i == 0 and _rel_delta(t):
            dt = now + _rel_delta(t)
            w.date, w.time = dt.date(), dt.time()
            i += 1
            continue

        if w.date is None:
            if t == "hoy":
                w.date = today; i += 1; continue
            if t in ("manana", "mañana"):
                w.date = today + timedelta(days=1); i += 1; continue
            if t == "pasado" and nxt in ("manana", "mañana"):
                w.date = today + timedelta(days=2); i += 2; continue
            if t in WEEKDAYS:
                ahead = (WEEKDAYS[t] - today.weekday()) % 7 or 7
                w.date = today + timedelta(days=ahead); i += 1; continue
            d = _parse_date(t, today)
            if d:
                w.date = d; i += 1; continue
            if t == "el" and nxt.isdigit() and 1 <= int(nxt) <= 31:
                d = _day_of_month(int(nxt), today)
                if d:
                    w.date = d; i += 2; continue

        if w.time is None:
            tm = _parse_time(t)
            if tm:
                w.time = tm; i += 1; continue
            if t in ("a", "las") or (t == "a" and nxt == "las"):
                # "a las 18" / "a las 18:30"
                j = i + 1
                if j < len(toks) and _norm(toks[j]) == "las":
                    j += 1
                if j < len(toks):
                    cand = _norm(toks[j])
                    tm = _parse_time(cand) or (_parse_time(cand + "hs") if cand.isdigit() else None)
                    if tm:
                        w.time = tm; i = j + 1; continue

        if t in FILLER and nxt and w.date is None and (
                nxt in WEEKDAYS or RE_DATE.match(nxt) or nxt in ("hoy", "manana", "pasado")):
            i += 1
            continue
        break

    w.rest = " ".join(toks[i:]).strip()
    return w


def extract_alert(text: str) -> tuple[int | None, bool, str]:
    """Devuelve (minutos, explícito, texto_sin_marca). '!no' -> (None, True, ...)."""
    m = RE_ALERT.search(text)
    if not m:
        return None, False, text
    clean = (text[:m.start()] + " " + text[m.end():]).strip()
    clean = re.sub(r"\s{2,}", " ", clean)
    val, unit = m.group(1).lower(), (m.group(2) or "m").lower()
    if val in ("no", "sin"):
        return None, True, clean
    mult = {"m": 1, "h": 60, "d": 1440}[unit]
    return int(val) * mult, True, clean


def extract_owner(text: str) -> tuple[str | None, str]:
    for m in RE_OWNER.finditer(text):
        key = config.owner_from_name(m.group(1))
        if key:
            clean = (text[:m.start()] + " " + text[m.end():]).strip()
            return key, re.sub(r"\s{2,}", " ", clean)
    return None, text


def parse_items(text: str) -> list[tuple[str, str]]:
    """'leche x2, pan, 3 yogures' -> [('leche','2'), ('pan',''), ('3 yogures','')]"""
    out = []
    for raw in re.split(r"[,\n;]+", text):
        s = raw.strip(" -•*\t")
        if not s:
            continue
        qty = ""
        m = re.search(r"\s+x\s?(\d+[\w.,]*)$", s, re.I)
        if m:
            qty, s = m.group(1), s[:m.start()].strip()
        if s:
            out.append((s[:1].upper() + s[1:], qty))
    return out
