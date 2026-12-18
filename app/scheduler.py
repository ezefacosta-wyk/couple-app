"""Bucle de fondo: avisos, resumen diario, arranque de mes y recordatorio de la lista del mes siguiente.

Todo queda guardado en Firestore, así que si el servicio se reinicia no se pierden avisos
(los que vencieron mientras estaba apagado se mandan al volver).
"""
from __future__ import annotations

import asyncio
import calendar
from datetime import timedelta
import logging
from html import escape as esc

from . import config, fmt, holidays, repo
from .notifier import notifier

log = logging.getLogger("couple.scheduler")
INTERVAL = 60   # cada consulta cuesta lecturas de Firestore; los avisos tienen precisión de minuto


async def run() -> None:
    log.info("Scheduler iniciado")
    while True:
        try:
            await tick()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("Error en el scheduler")
        await asyncio.sleep(INTERVAL)


async def tick() -> None:
    now = config.now()
    now_s = now.strftime("%Y-%m-%d %H:%M")
    hhmm = now.strftime("%H:%M")
    ym = repo.current_ym()

    if not repo.month_materialized(ym):
        n = repo.materialize_month(ym)
        log.info("Mes %s generado (%d eventos fijos)", ym, n)
        if n:
            from . import activity
            activity.log(None, "sistema", "template", "generated", fmt.month_name(ym),
                         f"{n} eventos", None, "calendar")

    await send_due(now_s)

    if config.HOLIDAYS_SOURCE != "off" and not repo.meta_get(f"holsync:{now.date()}"):
        res = await holidays.sync()
        if any(res.values()):          # si no hubo internet, reintenta en el próximo tick
            repo.meta_set(f"holsync:{now.date()}")

    if now.day <= 3 and hhmm >= config.MONTH_START_TIME and not repo.meta_get(f"monthmsg:{ym}"):
        repo.meta_set(f"monthmsg:{ym}")
        await notifier.send("ambos", month_start_text(ym))

    if (config.DIGEST_TIME and config.DIGEST_TIME <= hhmm < _plus_hours(config.DIGEST_TIME, 3)
            and not repo.meta_get(f"digest:{now.date()}")):
        repo.meta_set(f"digest:{now.date()}")
        text = digest_text()
        if text:
            await notifier.send("ambos", text)

    if config.NEXT_LIST_REMINDER_DAY:
        last = calendar.monthrange(now.year, now.month)[1]
        day = min(config.NEXT_LIST_REMINDER_DAY, last)
        if now.day >= day and hhmm >= config.MONTH_START_TIME and not repo.meta_get(f"nextlist:{ym}"):
            repo.meta_set(f"nextlist:{ym}")
            await notifier.send("ambos", next_list_text())


def _plus_hours(hhmm: str, hours: int) -> str:
    h, m = map(int, hhmm.split(":"))
    return f"{min(h + hours, 23):02d}:{m:02d}" if h + hours < 24 else "23:59"


async def send_due(now_s: str) -> None:
    for e in repo.due_events(now_s):
        repo.mark_sent("event", e["id"])
        hour = e["time"] or "todo el día"
        notes = f"\n<i>{esc(e['notes'])}</i>" if e["notes"] else ""
        await notifier.send(e["owner"], f"⏰ <b>{esc(e['title'])}</b>\n📅 {fmt.date_label(e['date'])} · {hour}"
                                        f" · {fmt.owner_short(e['owner'])}{notes}")
    for t in repo.due_tasks(now_s):
        repo.mark_sent("task", t["id"])
        await notifier.send(t["assignee"], f"📌 Tarea pendiente: <b>{esc(t['title'])}</b>\n"
                                           f"Para {fmt.date_label(t['due_date'])}"
                                           f"{' ' + t['due_time'] if t['due_time'] else ''}"
                                           f" · {fmt.owner_short(t['assignee'])}\n/tareas para marcarla")
    for r in repo.due_reminders(now_s):
        repo.mark_sent("reminder", r["id"])
        by = f" (de {fmt.name_of(r['created_by'])})" if r["created_by"] and r["target"] != r["created_by"] else ""
        await notifier.send(r["target"], f"🔔 <b>{esc(r['text'])}</b>{esc(by)}")


def month_start_text(ym: str) -> str:
    start, end = repo.month_bounds(ym)
    evs = repo.events_between(start, end)
    lines = [f"🗓️ <b>¡Arrancó {fmt.month_name(ym)}!</b>", ""]
    if evs:
        lines.append("Eventos del mes:")
        lines += [fmt.event_line(e) for e in evs[:30]]
    else:
        lines.append("Todavía no hay eventos cargados para este mes.")
    hols = holidays.between(start, end)
    if hols:
        lines += ["", "🇦🇷 Feriados y no laborables:"]
        lines += [f"• {fmt.date_label(h['date'])} — {esc(h['name'])} <i>({holidays.kind_label(h['kind'])})</i>" for h in hols]
    lines += ["", "➕ Cargá los de este mes con <code>/mes 15 20:00 Cumple de Juan</code>",
              "🔁 Los que se repiten todos los meses: <code>/fijo 10 Pagar alquiler</code>"]
    counts = repo.shopping_counts()
    if counts["current"]:
        lines.append(f"🛒 La lista de compras de {fmt.month_name(ym)} tiene {counts['current']} ítems → /lista actual")
    lines.append(f"📝 Ya pueden ir sumando cosas para {fmt.month_name(repo.next_ym())} con /compra")
    if counts["low"]:
        lines.append(f"🧴 Hay {counts['low']} cosas que se están terminando → /faltantes")
    return "\n".join(lines)


def digest_text() -> str:
    s = repo.summary()
    parts = []
    if s["holiday_today"]:
        h = s["holiday_today"]
        parts.append(f"🇦🇷 <b>Hoy es {esc(holidays.kind_label(h['kind']).lower())}</b>: {esc(h['name'])}")
    tomorrow = (config.now().date() + timedelta(days=1)).isoformat()
    ht = holidays.on(tomorrow)
    if ht:
        parts.append(f"🎉 <b>Mañana es {esc(holidays.kind_label(ht['kind']).lower())}</b>: {esc(ht['name'])}")
    if s["events_today"]:
        parts.append("📅 <b>Hoy</b>\n" + "\n".join(fmt.event_line(e, False) for e in s["events_today"]))
    if s["tasks_due"]:
        parts.append("📌 <b>Tareas para hoy / atrasadas</b>\n" + "\n".join(fmt.task_line(t) for t in s["tasks_due"]))
    if s["urgent"]:
        parts.append("🚨 <b>Compras urgentes</b>\n" + "\n".join(fmt.item_line(i) for i in s["urgent"]))
    if not parts:
        return ""
    return "☀️ <b>Buen día!</b> Esto es lo de hoy:\n\n" + "\n\n".join(parts)


def next_list_text() -> str:
    nym = repo.next_ym()
    counts = repo.shopping_counts()
    t = (f"🛒 Se viene {fmt.month_name(nym)}: la lista de compras tiene {counts['next']} ítems.\n"
         f"Sumen lo que falte con <code>/compra yerba, aceite x2</code> o revisenla con /lista")
    if counts["low"]:
        t += f"\n🧴 Hay {counts['low']} cosas que se están terminando: /faltantes para pasarlas a la lista."
    return t
