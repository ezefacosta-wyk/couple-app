"""Lógica de datos: eventos, eventos fijos mensuales, tareas, recordatorios y compras."""
from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta
from typing import Any

from . import config, holidays, store

LISTS = ("mensual", "urgente", "faltante")


# ---------------------------------------------------------------- helpers
def now_s() -> str:
    return config.now().strftime("%Y-%m-%d %H:%M")


def _ts() -> str:
    return datetime.now(config.TZ).strftime("%Y-%m-%d %H:%M:%S")


def today() -> date:
    return config.now().date()


def ym_of(d: date) -> str:
    return d.strftime("%Y-%m")


def current_ym() -> str:
    return ym_of(today())


def add_months(ym: str, n: int) -> str:
    y, m = map(int, ym.split("-"))
    m += n
    y += (m - 1) // 12
    m = (m - 1) % 12 + 1
    return f"{y:04d}-{m:02d}"


def next_ym() -> str:
    return add_months(current_ym(), 1)


def month_bounds(ym: str) -> tuple[str, str]:
    y, m = map(int, ym.split("-"))
    last = calendar.monthrange(y, m)[1]
    return f"{ym}-01", f"{ym}-{last:02d}"


def calc_remind_at(d: str | None, t: str | None, minutes: int | None) -> str | None:
    if not d or minutes is None:
        return None
    base = datetime.strptime(f"{d} {t or '09:00'}", "%Y-%m-%d %H:%M")
    return (base - timedelta(minutes=minutes)).strftime("%Y-%m-%d %H:%M")


def _initial_reminded(d: str | None, t: str | None, remind_at: str | None) -> bool:
    """True = no hay nada que avisar. Sin aviso no queda pendiente (así la consulta de
    pendientes no crece con el tiempo); no dispara avisos de cosas que ya pasaron, y si el
    aviso quedó atrás pero el evento todavía no ocurrió, se avisa enseguida."""
    if not remind_at:
        return True
    event_at = f"{d} {t or '23:59'}"
    return event_at < now_s()


def db():
    return store.get()


# meta: marcas del scheduler ("mes generado", "resumen enviado"…). Solo las escribe la PC,
# así que se cachean en memoria para no leer Firestore en cada vuelta del scheduler.
_meta_cache: dict[str, str | None] = {}


def meta_get(key: str) -> str | None:
    if key not in _meta_cache:
        r = db().get("meta", key)
        _meta_cache[key] = r["value"] if r else None
    return _meta_cache[key]


def meta_set(key: str, value: str = "1") -> None:
    db().set("meta", key, {"value": value, "ts": _ts()})
    _meta_cache[key] = value


def reset_cache() -> None:
    _meta_cache.clear()


def _clean_id(x) -> str | None:
    return str(x) if x not in (None, "") else None


# ---------------------------------------------------------------- eventos
def create_event(title: str, date_s: str, time_s: str | None = None, owner: str = "ambos",
                 remind_minutes: int | None = None, notes: str = "",
                 created_by: str | None = None, template_id: str | None = None) -> str:
    ra = calc_remind_at(date_s, time_s, remind_minutes)
    return db().add("events", {
        "title": title.strip(), "notes": notes or "", "date": date_s, "time": time_s or None,
        "owner": owner or "ambos", "remind_minutes": remind_minutes, "remind_at": ra,
        "reminded": _initial_reminded(date_s, time_s, ra), "template_id": _clean_id(template_id),
        "created_by": created_by, "created_at": _ts()})


def get_event(event_id) -> dict | None:
    return db().get("events", str(event_id))


def update_event(event_id, **f: Any) -> dict | None:
    cur = get_event(event_id)
    if not cur:
        return None
    cur.update({k: v for k, v in f.items() if k in
                ("title", "notes", "date", "time", "owner", "remind_minutes")})
    cur["time"] = cur["time"] or None
    ra = calc_remind_at(cur["date"], cur["time"], cur["remind_minutes"])
    db().update("events", str(event_id), {
        "title": cur["title"], "notes": cur["notes"] or "", "date": cur["date"], "time": cur["time"],
        "owner": cur["owner"], "remind_minutes": cur["remind_minutes"], "remind_at": ra,
        "reminded": _initial_reminded(cur["date"], cur["time"], ra)})
    return get_event(event_id)


def delete_event(event_id) -> bool:
    return db().delete("events", str(event_id))


def _ev_sort(e: dict):
    return (e["date"], e.get("time") or "00:00", e.get("created_at") or "")


def events_between(start: str, end: str) -> list[dict]:
    evs = db().query("events", [("date", ">=", start), ("date", "<=", end)])
    return sorted(evs, key=_ev_sort)


def events_for_month(ym: str) -> list[dict]:
    """Eventos del mes. Si el mes todavía no arrancó, agrega los fijos como 'virtuales'."""
    start, end = month_bounds(ym)
    evs = events_between(start, end)
    if not month_materialized(ym) and ym >= current_ym():
        for t in list_templates():
            evs.append({"id": None, "virtual": True, "template_id": t["id"], "title": t["title"],
                        "notes": t["notes"], "date": _template_date(t, ym), "time": t["time"],
                        "owner": t["owner"], "remind_minutes": t["remind_minutes"]})
        evs.sort(key=lambda e: (e["date"], e["time"] or "00:00"))
    return evs


# ---------------------------------------------------------------- fijos mensuales
def _template_date(t: dict, ym: str) -> str:
    y, m = map(int, ym.split("-"))
    day = min(int(t["day"]), calendar.monthrange(y, m)[1])
    return f"{ym}-{day:02d}"


def get_template(tid) -> dict | None:
    return db().get("templates", str(tid))


def get_reminder(rid) -> dict | None:
    return db().get("reminders", str(rid))


def list_templates() -> list[dict]:
    ts = db().query("templates", [("active", "==", True)])
    return sorted(ts, key=lambda t: (int(t["day"]), t.get("time") or ""))


def create_template(title: str, day: int, time_s: str | None = None, owner: str = "ambos",
                    remind_minutes: int | None = None, notes: str = "",
                    created_by: str | None = None) -> str:
    tid = db().add("templates", {
        "title": title.strip(), "day": int(day), "time": time_s or None, "owner": owner or "ambos",
        "remind_minutes": remind_minutes, "notes": notes or "", "active": True,
        "created_by": created_by, "created_at": _ts()})
    # si el mes actual ya se generó, lo agrega a este mes cuando la fecha todavía no pasó
    ym = current_ym()
    if month_materialized(ym):
        t = get_template(tid)
        d = _template_date(t, ym)
        if d >= today().isoformat():
            create_event(t["title"], d, t["time"], t["owner"], t["remind_minutes"], t["notes"],
                         created_by, tid)
    return tid


def delete_template(tid) -> bool:
    ok = db().update("templates", str(tid), {"active": False})
    t0 = today().isoformat()
    for e in db().query("events", [("template_id", "==", str(tid))]):
        if e["date"] >= t0:
            db().delete("events", e["id"])
    return ok


def month_materialized(ym: str) -> bool:
    return meta_get(f"month:{ym}") is not None


def materialize_month(ym: str) -> int:
    """Crea los eventos fijos del mes (una sola vez por mes)."""
    created = 0
    for t in list_templates():
        d = _template_date(t, ym)
        if not db().query("events", [("template_id", "==", t["id"]), ("date", "==", d)]):
            create_event(t["title"], d, t["time"], t["owner"], t["remind_minutes"], t["notes"],
                         "sistema", t["id"])
            created += 1
    meta_set(f"month:{ym}")
    return created


# ---------------------------------------------------------------- tareas
def create_task(title: str, assignee: str = "ambos", due_date: str | None = None,
                due_time: str | None = None, notes: str = "", created_by: str | None = None) -> str:
    ra = calc_remind_at(due_date, due_time, 0)
    return db().add("tasks", {
        "title": title.strip(), "notes": notes or "", "assignee": assignee or "ambos",
        "due_date": due_date or None, "due_time": due_time or None, "remind_at": ra,
        "reminded": _initial_reminded(due_date, due_time, ra), "done": False, "done_at": None,
        "done_by": None, "created_by": created_by, "created_at": _ts()})


def get_task(task_id) -> dict | None:
    return db().get("tasks", str(task_id))


def list_tasks(status: str = "pending", assignee: str | None = None) -> list[dict]:
    if status == "pending":
        ts = db().query("tasks", [("done", "==", False)])
    elif status == "done":
        ts = db().query("tasks", [("done", "==", True)])
    else:
        ts = db().query("tasks")
    if assignee:
        ts = [t for t in ts if t["assignee"] in (assignee, "ambos")]
    if status == "done":
        return sorted(ts, key=lambda t: t.get("done_at") or "", reverse=True)[:50]
    return sorted(ts, key=lambda t: (t["due_date"] is None, t["due_date"] or "",
                                     t["due_time"] or "23:59", t.get("created_at") or ""))


def update_task(task_id, **f: Any) -> dict | None:
    cur = get_task(task_id)
    if not cur:
        return None
    cur.update({k: v for k, v in f.items() if k in ("title", "notes", "assignee", "due_date", "due_time")})
    cur["due_date"] = cur["due_date"] or None
    cur["due_time"] = cur["due_time"] or None
    ra = calc_remind_at(cur["due_date"], cur["due_time"], 0)
    db().update("tasks", str(task_id), {
        "title": cur["title"], "notes": cur["notes"] or "", "assignee": cur["assignee"],
        "due_date": cur["due_date"], "due_time": cur["due_time"], "remind_at": ra,
        "reminded": _initial_reminded(cur["due_date"], cur["due_time"], ra)})
    return get_task(task_id)


def set_task_done(task_id, done: bool, by: str | None) -> dict | None:
    if not db().update("tasks", str(task_id), {"done": bool(done), "done_at": _ts() if done else None,
                                              "done_by": by if done else None}):
        return None
    return get_task(task_id)


def delete_task(task_id) -> bool:
    return db().delete("tasks", str(task_id))


# ---------------------------------------------------------------- recordatorios
def create_reminder(text: str, remind_at: str, target: str = "ambos",
                    created_by: str | None = None) -> str:
    return db().add("reminders", {"text": text.strip(), "remind_at": remind_at, "target": target or "ambos",
                                  "sent": False, "created_by": created_by, "created_at": _ts()})


def list_reminders(include_sent: bool = False) -> list[dict]:
    if include_sent:
        return db().query("reminders", order="remind_at", desc=True, limit=100)
    return sorted(db().query("reminders", [("sent", "==", False)]), key=lambda r: r["remind_at"])


def delete_reminder(rid) -> bool:
    return db().delete("reminders", str(rid))


# ---------------------------------------------------------------- vencimientos (scheduler)
def due_events(now: str) -> list[dict]:
    return [e for e in db().query("events", [("reminded", "==", False)])
            if e.get("remind_at") and e["remind_at"] <= now]


def due_tasks(now: str) -> list[dict]:
    return [t for t in db().query("tasks", [("done", "==", False), ("reminded", "==", False)])
            if t.get("remind_at") and t["remind_at"] <= now]


def due_reminders(now: str) -> list[dict]:
    return [r for r in db().query("reminders", [("sent", "==", False)]) if r["remind_at"] <= now]


def mark_sent(kind: str, item_id) -> None:
    col, field = {"event": ("events", "reminded"), "task": ("tasks", "reminded"),
                  "reminder": ("reminders", "sent")}[kind]
    db().update(col, str(item_id), {field: True})


# ---------------------------------------------------------------- compras
def default_period(list_name: str, which: str = "next") -> str | None:
    if list_name == "mensual":
        return next_ym() if which == "next" else current_ym()
    if list_name == "urgente":
        return today().isoformat()
    return None


def _open_items(list_name: str, period: str | None) -> list[dict]:
    return db().query("items", [("list", "==", list_name), ("period", "==", period), ("checked", "==", False)])


def add_items(list_name: str, period: str | None, items: list[tuple[str, str]],
              added_by: str | None) -> list[dict]:
    """Agrega ítems; si ya hay uno igual sin marcar en la misma lista, no lo duplica."""
    assert list_name in LISTS
    out = []
    open_items = _open_items(list_name, period)
    for name, qty in items:
        existing = next((i for i in open_items if i["name"].lower() == name.strip().lower()), None)
        if existing:
            if qty and existing["qty"] != qty:
                db().update("items", existing["id"], {"qty": qty})
                existing["qty"] = qty
            out.append(existing)
            continue
        iid = db().add("items", {"name": name.strip(), "qty": qty or "", "list": list_name, "period": period,
                                 "checked": False, "checked_by": None, "added_by": added_by,
                                 "created_at": _ts()})
        it = get_item(iid)
        open_items.append(it)
        out.append(it)
    return out


def get_item(iid) -> dict | None:
    return db().get("items", str(iid))


def _by_created(i: dict):
    return i.get("created_at") or ""


def list_items(list_name: str, period: str | None = None) -> list[dict]:
    items = db().query("items", [("list", "==", list_name)])
    if list_name == "urgente":
        # los de hoy + los urgentes viejos que quedaron sin comprar
        p = period or today().isoformat()
        items = [i for i in items if i["period"] == p or not i["checked"]]
        return sorted(items, key=lambda i: (i["checked"], i["period"] or "", _by_created(i)))
    if list_name == "faltante":
        return sorted(items, key=lambda i: (i["checked"], _by_created(i)))
    items = [i for i in items if i["period"] == period]
    return sorted(items, key=lambda i: (i["checked"], i["name"].lower()))


def update_item(iid, name: str | None = None, qty: str | None = None) -> dict | None:
    cur = get_item(iid)
    if not cur:
        return None
    db().update("items", str(iid), {"name": name if name is not None else cur["name"],
                                    "qty": qty if qty is not None else cur["qty"]})
    return get_item(iid)


def toggle_item(iid, by: str | None) -> dict | None:
    cur = get_item(iid)
    if not cur:
        return None
    new = not cur["checked"]
    db().update("items", str(iid), {"checked": new, "checked_by": by if new else None})
    return get_item(iid)


def move_item(iid, list_name: str, period: str | None) -> dict | None:
    cur = get_item(iid)
    if not cur:
        return None
    dup = next((i for i in _open_items(list_name, period)
                if i["name"].lower() == cur["name"].lower() and i["id"] != cur["id"]), None)
    if dup:
        db().delete("items", str(iid))
        return get_item(dup["id"])
    db().update("items", str(iid), {"list": list_name, "period": period, "checked": False, "checked_by": None})
    return get_item(iid)


def delete_item(iid) -> bool:
    return db().delete("items", str(iid))


def clear_checked(list_name: str, period: str | None) -> int:
    filters = [("list", "==", list_name), ("checked", "==", True)]
    if list_name == "mensual":
        filters.append(("period", "==", period))
    items = db().query("items", filters)
    for i in items:
        db().delete("items", i["id"])
    return len(items)


def shopping_counts() -> dict[str, int]:
    open_items = db().query("items", [("checked", "==", False)])

    def c(lst: str, period: str | None = "*") -> int:
        return sum(1 for i in open_items if i["list"] == lst and (period == "*" or i["period"] == period))
    return {"next": c("mensual", next_ym()), "current": c("mensual", current_ym()),
            "urgent": c("urgente"), "low": c("faltante")}


# ---------------------------------------------------------------- resumen
def summary() -> dict:
    t = today()
    tasks = list_tasks("pending")
    return {
        "today": t.isoformat(),
        "current_ym": current_ym(),
        "next_ym": next_ym(),
        "events_today": events_between(t.isoformat(), t.isoformat()),
        "events_week": events_between((t + timedelta(days=1)).isoformat(), (t + timedelta(days=7)).isoformat()),
        "tasks_due": [x for x in tasks if x["due_date"] and x["due_date"] <= t.isoformat()],
        "tasks_pending": len(tasks),
        "urgent": [i for i in list_items("urgente") if not i["checked"]],
        "reminders": list_reminders()[:10],
        "shopping": shopping_counts(),
        "holiday_today": holidays.on(t.isoformat()),
        "holidays_next": holidays.between(t.isoformat(), (t + timedelta(days=45)).isoformat()),
    }
