"""Formato de textos para Telegram (HTML)."""
from __future__ import annotations

from datetime import date
from html import escape as esc

from . import config

DAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"]
MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
          "agosto", "septiembre", "octubre", "noviembre", "diciembre"]


def ym_label(ym: str) -> str:
    y, m = map(int, ym.split("-"))
    return f"{MONTHS[m - 1]} {y}"


def month_name(ym: str) -> str:
    return MONTHS[int(ym.split("-")[1]) - 1].capitalize()


def date_label(d: str) -> str:
    dd = date.fromisoformat(d)
    today = config.now().date()
    delta = (dd - today).days
    if delta == 0:
        return "hoy"
    if delta == 1:
        return "mañana"
    if delta == -1:
        return "ayer"
    return f"{DAYS[dd.weekday()]} {dd.day:02d}/{dd.month:02d}"


def owner_short(key: str | None) -> str:
    if key in (None, "", "ambos"):
        return "👫"
    m = config.member(key)
    return m.emoji if m else ""


def name_of(key: str | None) -> str:
    m = config.member(key)
    return m.name if m else "Alguien"


def event_line(e: dict, with_date: bool = True) -> str:
    when = date_label(e["date"]) if with_date else ""
    hour = e["time"] or "todo el día"
    fixed = " 🔁" if e.get("template_id") else ""
    return f"• {esc(when)} <b>{esc(hour)}</b> — {esc(e['title'])} {owner_short(e['owner'])}{fixed}".replace("•  ", "• ")


def task_line(t: dict) -> str:
    due = ""
    if t["due_date"]:
        overdue = t["due_date"] < config.now().date().isoformat()
        due = f" · {'⚠️ ' if overdue else ''}{date_label(t['due_date'])}{' ' + t['due_time'] if t['due_time'] else ''}"
    return f"• {esc(t['title'])} {owner_short(t['assignee'])}{esc(due)}"


def item_line(i: dict) -> str:
    q = f" ×{esc(i['qty'])}" if i["qty"] else ""
    mark = "☑️" if i["checked"] else "▫️"
    return f"{mark} {esc(i['name'])}{q}"


def alert_label(minutes: int | None) -> str:
    if minutes is None:
        return "sin aviso"
    if minutes == 0:
        return "aviso a la hora"
    if minutes % 1440 == 0:
        n = minutes // 1440
        return f"aviso {n} día{'s' if n > 1 else ''} antes"
    if minutes % 60 == 0:
        return f"aviso {minutes // 60} h antes"
    return f"aviso {minutes} min antes"
