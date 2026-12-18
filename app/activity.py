"""Registro de actividad: quién cambió qué, desde dónde (web, bot o sistema).

Sirve para mostrar en la web "mientras no estabas…" (cambios desde la última visita de cada uno),
avisos en vivo y el comando /novedades del bot.
"""
from __future__ import annotations

import random
import time
from datetime import datetime

from . import config, store

# Colecciones en Firestore:
#   activity: {seq (número creciente = ms), ts, actor (a|b|None), source (web|bot|sistema), kind, action,
#              title, detail, ref_id, view, notify (opcional, aviso para Telegram), notified}
#   seen/<miembro>_<canal>: {last_id, ts}

MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
          "agosto", "septiembre", "octubre", "noviembre", "diciembre"]


def _ts() -> str:
    return datetime.now(config.TZ).strftime("%Y-%m-%d %H:%M:%S")


def list_label(list_name: str, period: str | None) -> str:
    if list_name == "mensual" and period:
        return f"la lista de {MONTHS[int(period[5:7]) - 1]}"
    if list_name == "urgente":
        return "compras urgentes"
    if list_name == "faltante":
        return "lo que se está terminando"
    return "compras"


def shop_view(list_name: str, period: str | None) -> str:
    if list_name == "urgente":
        return "shopping:urgent"
    if list_name == "faltante":
        return "shopping:low"
    cur = config.now().strftime("%Y-%m")
    return "shopping:current" if period == cur else "shopping:next"


def db():
    return store.get()


_last_seq = 0


def _next_seq() -> int:
    """Número creciente (ms × 1000 + azar), igual que el que genera la web."""
    global _last_seq
    _last_seq = max(int(time.time() * 1000) * 1000 + random.randrange(1000), _last_seq + 1)
    return _last_seq


def log(actor: str | None, source: str, kind: str, action: str, title: str,
        detail: str = "", ref_id=None, view: str | None = None, notify: dict | None = None) -> int:
    seq = _next_seq()
    db().add("activity", {
        "seq": seq, "ts": _ts(), "actor": actor, "source": source, "kind": kind, "action": action,
        "title": (title or "").strip()[:200], "detail": detail or "",
        "ref_id": str(ref_id) if ref_id not in (None, "") else None, "view": view,
        "notify": notify, "notified": notify is None})
    return seq


def _raw(filters=(), desc=False, limit=None) -> list[dict]:
    """Actividad ordenada por secuencia. El 'id' expuesto (a la web y al bot) es la secuencia."""
    docs = db().query("activity", list(filters), "seq", desc, limit)
    return [{k: v for k, v in d.items() if k not in ("notify", "notified", "seq")} | {"id": d["seq"]}
            for d in docs]


def last_id() -> int:
    r = _raw(desc=True, limit=1)
    return r[0]["id"] if r else 0


def _visible(e: dict, member: str, channel: str) -> bool:
    # lo que yo hice desde ESTE mismo canal no es novedad para mí
    return not (e["actor"] == member and e["source"] == channel)


def after(member: str, after_id: int, channel: str = "web", limit: int = 100) -> list[dict]:
    rows = [e for e in _raw([("seq", ">", int(after_id))]) if _visible(e, member, channel)]
    return [enrich(r, member) for r in rows[:limit]]


def recent(member: str, limit: int = 60) -> list[dict]:
    return [enrich(r, member) for r in _raw(desc=True, limit=limit)]


def get_seen(member: str, channel: str) -> int | None:
    r = db().get("seen", f"{member}_{channel}")
    return r["last_id"] if r else None


def set_seen(member: str, channel: str, upto: int) -> int:
    upto = min(int(upto), last_id())
    cur = get_seen(member, channel) or 0
    val = max(cur, upto)
    db().set("seen", f"{member}_{channel}", {"last_id": val, "ts": _ts()})
    return val


def unseen(member: str, channel: str) -> tuple[list[dict], int, str | None]:
    """Cambios desde la última vez que este miembro miró este canal.
    La primera vez no muestra el historial viejo: arranca desde ahora."""
    r = db().get("seen", f"{member}_{channel}")
    if r is None:
        set_seen(member, channel, last_id())
        return [], last_id(), None
    return after(member, r["last_id"], channel), last_id(), r.get("ts")


# ---------------------------------------------------------------- texto
VERBS = {
    ("event", "created"): ("agregó el evento", "📅"),
    ("event", "updated"): ("modificó el evento", "✏️"),
    ("event", "deleted"): ("borró el evento", "🗑️"),
    ("template", "created"): ("creó el evento fijo", "🔁"),
    ("template", "deleted"): ("dejó de repetir", "🔁"),
    ("template", "generated"): ("Se generaron los eventos fijos de", "🔁"),
    ("task", "created"): ("creó la tarea", "📌"),
    ("task", "updated"): ("modificó la tarea", "✏️"),
    ("task", "done"): ("completó", "✅"),
    ("task", "undone"): ("reabrió la tarea", "↩️"),
    ("task", "deleted"): ("borró la tarea", "🗑️"),
    ("reminder", "created"): ("creó el recordatorio", "🔔"),
    ("reminder", "deleted"): ("borró el recordatorio", "🗑️"),
    ("item", "created"): ("agregó", "🛒"),
    ("item", "updated"): ("editó", "✏️"),
    ("item", "checked"): ("compró", "☑️"),
    ("item", "unchecked"): ("desmarcó", "▫️"),
    ("item", "moved"): ("pasó", "➡️"),
    ("item", "deleted"): ("sacó", "🗑️"),
    ("item", "cleared"): ("limpió los comprados de", "🧹"),
}


def describe(e: dict) -> tuple[str, str]:
    verb, emoji = VERBS.get((e["kind"], e["action"]), (e["action"], "•"))
    m = config.member(e["actor"])
    who = m.name if m else ""
    t, d = e["title"], e["detail"]
    k, a = e["kind"], e["action"]
    if e["actor"] is None:
        return f"{verb} {t}".strip(), emoji
    if k == "item" and a in ("created",):
        text = f"{who} agregó {t} a {d}"
    elif k == "item" and a in ("deleted",):
        text = f"{who} sacó {t} de {d}"
    elif k == "item" and a == "moved":
        text = f"{who} pasó {t} a {d}"
    elif k == "item" and a == "cleared":
        text = f"{who} {verb} {d}"
    elif k == "item":
        text = f"{who} {verb} {t}" + (f" ({d})" if d else "")
    else:
        text = f"{who} {verb} «{t}»" + (f" · {d}" if d else "")
    return text, emoji


def enrich(e: dict, member: str | None = None) -> dict:
    text, emoji = describe(e)
    return {**e, "text": text, "emoji": emoji, "mine": e["actor"] == member}
