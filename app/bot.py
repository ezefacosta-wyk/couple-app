"""Bot de Telegram (python-telegram-bot v21). Comparte la misma base que la web."""
from __future__ import annotations

import logging
import re
import time
from datetime import date, datetime, timedelta
from functools import wraps
from html import escape as esc

from telegram import BotCommand, InlineKeyboardButton as Btn, InlineKeyboardMarkup as Kb, Update
from telegram.constants import ParseMode
from telegram.ext import (Application, CallbackQueryHandler, CommandHandler, ContextTypes,
                          MessageHandler, filters)

from . import activity, config, dateparse as dp, fmt, holidays, repo
from .notifier import notifier

log = logging.getLogger("couple.bot")

HELP = """<b>👫 Couple Memory</b>

<b>Calendario</b>
/hoy — lo de hoy (eventos, tareas, urgentes)
/semana — próximos 7 días
/evento <i>cuándo título</i> — ej: <code>/evento viernes 21:00 Cena con Juli !2h</code>
/mes — eventos del mes · <code>/mes 15 20:00 Turno dentista</code> lo carga en este mes
/mes prox — eventos del mes que viene
/feriados — próximos feriados y días no laborables
/novedades — qué cambió desde la última vez (web y bot)
/fijo <i>día [hora] título</i> — se repite todos los meses: <code>/fijo 10 Pagar alquiler !1d</code>
/fijos — ver / borrar fijos

<b>Tareas y recordatorios</b>
/tarea <i>[@quién] [cuándo] texto</i> — <code>/tarea @{b} mañana 18:00 llamar al plomero</code>
/tareas — pendientes (con botón para completar) · <code>/tareas mias</code>
/recordar <i>cuándo texto</i> — <code>/recordar en 2h sacar la ropa</code> · <code>/recordar 18:30 @ambos salir</code>

<b>Compras</b>
/compra <i>ítems</i> — a la lista del <b>mes que viene</b>: <code>/compra yerba x2, aceite, detergente</code>
/lista — ver lista del mes que viene · <code>/lista actual</code> la de este mes
/urgente <i>ítems</i> — compra para HOY, le avisa a tu pareja · /urgente solo = ver
/falta <i>ítems</i> — algo que se está terminando en casa · /faltantes para pasarlo a una lista

<b>Extras</b>: <code>@nombre</code> o <code>@ambos</code> asigna · <code>!30m</code> <code>!1h</code> <code>!1d</code> aviso antes · <code>!no</code> sin aviso
El <b>cuándo</b> va primero: hoy, mañana, viernes, 20/12, el 15, 21:00, 21hs, a las 9, en 2h…"""


# ---------------------------------------------------------------- utilidades
def arg_text(update: Update) -> str:
    text = update.effective_message.text or ""
    parts = text.split(maxsplit=1)
    return parts[1].strip() if len(parts) > 1 else ""


def guarded(fn):
    @wraps(fn)
    async def wrapper(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
        user = update.effective_user
        m = config.member_by_tg(user.id if user else None)
        if not m:
            if update.callback_query:
                await update.callback_query.answer("No autorizado", show_alert=True)
            elif update.effective_message:
                await update.effective_message.reply_text(
                    f"🔒 Este bot es privado.\nTu ID de Telegram es <code>{user.id}</code>.\n"
                    "Agregalo en el .env como MEMBER_A_TELEGRAM_ID o MEMBER_B_TELEGRAM_ID y reiniciá el servicio.",
                    parse_mode=ParseMode.HTML)
            return
        return await fn(update, ctx, m)
    return wrapper


async def reply(update: Update, text: str, kb: Kb | None = None):
    await update.effective_message.reply_text(text, parse_mode=ParseMode.HTML, reply_markup=kb,
                                              disable_web_page_preview=True)


async def edit(update: Update, text: str, kb: Kb | None = None):
    q = update.callback_query
    try:
        await q.edit_message_text(text, parse_mode=ParseMode.HTML, reply_markup=kb,
                                  disable_web_page_preview=True)
    except Exception as e:  # "message is not modified"
        if "not modified" not in str(e):
            raise


def act(m, kind: str, action: str, title: str, detail: str = "", ref: int | None = None, view: str | None = None):
    activity.log(m.key if m else None, "bot", kind, action, title, detail, ref, view)


def _when(d: str | None, t: str | None) -> str:
    return f"{fmt.date_label(d)}{' ' + t if t else ''}" if d else ""


def _short(s: str, n: int = 28) -> str:
    return s if len(s) <= n else s[: n - 1] + "…"


# ---------------------------------------------------------------- comandos generales
@guarded
async def cmd_start(update, ctx, m):
    extra = f"\n\n🌐 Web: {config.WEB_URL}" if config.WEB_URL else ""
    await reply(update, f"Hola {esc(m.name)} {m.emoji}!\n\n" + help_text() + extra)


def help_text() -> str:
    return HELP.replace("{b}", esc(config.MEMBERS[1].name.split()[0].lower()))


@guarded
async def cmd_help(update, ctx, m):
    await reply(update, help_text())


@guarded
async def cmd_hoy(update, ctx, m):
    s = repo.summary()
    parts = []
    if s["holiday_today"]:
        h = s["holiday_today"]
        parts.append(f"🇦🇷 <b>{esc(holidays.kind_label(h['kind']))}</b>: {esc(h['name'])}")
    parts.append("📅 <b>Hoy</b>\n" + ("\n".join(fmt.event_line(e, False) for e in s["events_today"])
                                     or "Sin eventos"))
    if s["tasks_due"]:
        parts.append("📌 <b>Tareas para hoy / atrasadas</b>\n" + "\n".join(fmt.task_line(t) for t in s["tasks_due"]))
    if s["urgent"]:
        parts.append("🚨 <b>Compras urgentes</b>\n" + "\n".join(fmt.item_line(i) for i in s["urgent"]))
    rem_today = [r for r in s["reminders"] if r["remind_at"].startswith(s["today"])]
    if rem_today:
        parts.append("🔔 <b>Recordatorios</b>\n" + "\n".join(
            f"• {r['remind_at'][11:]} {esc(r['text'])} {fmt.owner_short(r['target'])}" for r in rem_today))
    parts.append(f"<i>{s['tasks_pending']} tareas pendientes en total · /tareas</i>")
    await reply(update, "\n\n".join(parts))


@guarded
async def cmd_semana(update, ctx, m):
    t = repo.today()
    end = (t + timedelta(days=7)).isoformat()
    evs = repo.events_between(t.isoformat(), end)
    text = "🗓️ <b>Próximos 7 días</b>\n" + ("\n".join(fmt.event_line(e) for e in evs) or "Nada agendado 🎉")
    hols = holidays.between(t.isoformat(), end)
    if hols:
        text += "\n\n" + "\n".join(holiday_line(h) for h in hols)
    await reply(update, text)


def holiday_line(h: dict) -> str:
    return f"🇦🇷 {fmt.date_label(h['date'])} — {esc(h['name'])} <i>({esc(holidays.kind_label(h['kind']))})</i>"


@guarded
async def cmd_feriados(update, ctx, m):
    t = repo.today()
    hols = holidays.upcoming(t.isoformat(), 10)
    if not hols:
        n = sum((await holidays.sync()).values())
        hols = holidays.upcoming(t.isoformat(), 10) if n else []
    if not hols:
        return await reply(update, "No pude obtener los feriados (¿sin internet?). Probá más tarde.")
    await reply(update, "🇦🇷 <b>Próximos feriados y no laborables</b>\n" + "\n".join(holiday_line(h) for h in hols))


# ---------------------------------------------------------------- eventos
def _event_from_text(text: str, m: config.Member, force_date: date | None = None):
    alert, explicit, text = dp.extract_alert(text)
    owner, text = dp.extract_owner(text)
    w = dp.parse_when(text)
    if force_date:
        w.date = force_date
    if not w.date:
        return None, "No entendí la fecha. Ej: <code>/evento viernes 21:00 Cena</code> o <code>/evento 20/12 Cumple</code>"
    if not w.rest:
        return None, "Falta el título del evento."
    if not explicit:
        alert = config.DEFAULT_EVENT_ALERT_MIN if w.time else 0
    owner = owner or "ambos"
    eid = repo.create_event(w.rest, w.date_s, w.time_s, owner, alert, "", m.key)
    act(m, "event", "created", w.rest, _when(w.date_s, w.time_s), eid, "calendar")
    return repo.get_event(eid), None


def _event_confirm(e: dict) -> str:
    return (f"✅ Evento agendado\n<b>{esc(e['title'])}</b>\n📅 {fmt.date_label(e['date'])} "
            f"({e['date'][8:10]}/{e['date'][5:7]}) · {e['time'] or 'todo el día'} · {fmt.owner_short(e['owner'])}\n"
            f"🔔 {fmt.alert_label(e['remind_minutes'])}")


async def _notify_partner_event(m, e):
    if config.NOTIFY_PARTNER_ON_EVENT:
        await notifier.send(config.partner_of(m.key),
                            f"📅 {esc(m.name)} agregó: <b>{esc(e['title'])}</b>\n{fmt.date_label(e['date'])} · "
                            f"{e['time'] or 'todo el día'} · {fmt.owner_short(e['owner'])}")


@guarded
async def cmd_evento(update, ctx, m):
    text = arg_text(update)
    if not text:
        return await reply(update, "Uso: <code>/evento [cuándo] [hora] título [@quién] [!aviso]</code>\n"
                                   "Ej: <code>/evento sábado 13:00 Almuerzo en lo de mamá !2h</code>")
    e, err = _event_from_text(text, m)
    if err:
        return await reply(update, err)
    await reply(update, _event_confirm(e), Kb([[Btn("🗑 Deshacer", callback_data=f"e:x:{e['id']}")]]))
    await _notify_partner_event(m, e)


@guarded
async def cmd_mes(update, ctx, m):
    text = arg_text(update)
    norm = dp._norm(text.split()[0]) if text else ""
    if not text or norm in ("prox", "proximo", "siguiente", "que", "viene"):
        ym = repo.next_ym() if text else repo.current_ym()
        evs = repo.events_for_month(ym)
        lines = [f"🗓️ <b>{fmt.month_name(ym)}</b>"]
        lines += [fmt.event_line(e) for e in evs] or ["Sin eventos todavía."]
        start, end = repo.month_bounds(ym)
        hols = holidays.between(start, end)
        if hols:
            lines += [""] + [holiday_line(h) for h in hols]
        if not text:
            lines.append("\n➕ Cargar en este mes: <code>/mes 15 20:00 Turno dentista</code>")
        return await reply(update, "\n".join(lines))
    mm = re.match(r"^(?:el\s+)?(\d{1,2})\b\s*(.*)$", text, re.I)
    if not mm:
        return await reply(update, "Poné el día del mes primero: <code>/mes 15 20:00 Turno dentista</code>")
    t = repo.today()
    try:
        d = date(t.year, t.month, int(mm.group(1)))
    except ValueError:
        return await reply(update, "Ese día no existe en este mes.")
    e, err = _event_from_text(mm.group(2), m, force_date=d)
    if err:
        return await reply(update, err)
    warn = "\n⚠️ Ojo: ese día ya pasó." if d < t else ""
    await reply(update, _event_confirm(e) + warn, Kb([[Btn("🗑 Deshacer", callback_data=f"e:x:{e['id']}")]]))
    await _notify_partner_event(m, e)


@guarded
async def cmd_fijo(update, ctx, m):
    text = arg_text(update)
    if not text:
        return await cmd_fijos.__wrapped__(update, ctx, m)
    alert, explicit, text = dp.extract_alert(text)
    owner, text = dp.extract_owner(text)
    mm = re.match(r"^(?:el\s+)?(\d{1,2})\b\s*(.*)$", text, re.I)
    if not mm or not 1 <= int(mm.group(1)) <= 31:
        return await reply(update, "Uso: <code>/fijo 10 Pagar alquiler</code> o <code>/fijo 5 20:00 Reunión consorcio !1d</code>")
    rest = mm.group(2).split()
    tm = dp._parse_time(dp._norm(rest[0])) if rest else None
    title = " ".join(rest[1:] if tm else rest)
    if not title:
        return await reply(update, "Falta el título.")
    tstr = tm.strftime("%H:%M") if tm else None
    if not explicit:
        alert = config.DEFAULT_EVENT_ALERT_MIN if tm else 0
    tid = repo.create_template(title, int(mm.group(1)), tstr, owner or "ambos", alert, "", m.key)
    act(m, "template", "created", title, f"todos los meses el día {int(mm.group(1))}", tid, "calendar")
    await reply(update, f"🔁 Listo: <b>{esc(title)}</b> todos los días {int(mm.group(1))} "
                        f"{'a las ' + tstr if tstr else ''} · {fmt.owner_short(owner)} · {fmt.alert_label(alert)}")


def render_fijos():
    ts = repo.list_templates()
    if not ts:
        return "No hay eventos fijos. Creá uno con <code>/fijo 10 Pagar alquiler</code>", None
    lines = ["🔁 <b>Eventos fijos mensuales</b>"]
    lines += [f"• día {t['day']} {t['time'] or ''} — {esc(t['title'])} {fmt.owner_short(t['owner'])}" for t in ts]
    kb = Kb([[Btn(f"🗑 {_short(t['title'])}", callback_data=f"tp:x:{t['id']}")] for t in ts])
    return "\n".join(lines), kb


@guarded
async def cmd_fijos(update, ctx, m):
    await reply(update, *render_fijos())


# ---------------------------------------------------------------- tareas
@guarded
async def cmd_tarea(update, ctx, m):
    text = arg_text(update)
    if not text:
        return await reply(update, "Uso: <code>/tarea [@quién] [cuándo] texto</code>\n"
                                   "Ej: <code>/tarea @ambos sábado ordenar el placard</code>")
    owner, text = dp.extract_owner(text)
    w = dp.parse_when(text)
    if not w.rest:
        return await reply(update, "Falta el texto de la tarea.")
    owner = owner or "ambos"
    tid = repo.create_task(w.rest, owner, w.date_s, w.time_s, "", m.key)
    t = repo.get_task(tid)
    act(m, "task", "created", w.rest, " · ".join(x for x in (
        "para los dos" if owner == "ambos" else f"para {fmt.name_of(owner)}", _when(w.date_s, w.time_s)) if x), tid, "tasks")
    due = f"\n📅 {fmt.date_label(t['due_date'])}{' ' + t['due_time'] if t['due_time'] else ''}" if t["due_date"] else ""
    await reply(update, f"📌 Tarea creada: <b>{esc(t['title'])}</b> → {esc(config.owner_label(owner))}{due}",
                Kb([[Btn("🗑 Deshacer", callback_data=f"t:x:{tid}")]]))
    if owner != m.key:
        await notifier.send(config.partner_of(m.key),
                            f"📌 {esc(m.name)} te asignó una tarea: <b>{esc(t['title'])}</b>{due}",
                            reply_markup=Kb([[Btn("✅ Hecha", callback_data=f"t:d:{tid}:x")]]))


def render_tasks(filter_key: str | None):
    ts = repo.list_tasks("pending", filter_key)
    title = "📌 <b>Tareas pendientes</b>" + (f" de {esc(config.member(filter_key).name)}" if filter_key else "")
    if not ts:
        return title + "\n\nNada pendiente 🎉", None
    lines = [title] + [fmt.task_line(t) for t in ts[:40]]
    fk = filter_key or "-"
    kb = Kb([[Btn(f"✅ {_short(t['title'])}", callback_data=f"t:d:{t['id']}:{fk}")] for t in ts[:40]])
    return "\n".join(lines), kb


@guarded
async def cmd_tareas(update, ctx, m):
    text = dp._norm(arg_text(update))
    fk = m.key if text in ("mias", "mis", "mio") else (config.owner_from_name(text) if text else None)
    fk = None if fk == "ambos" else fk
    await reply(update, *render_tasks(fk))


# ---------------------------------------------------------------- recordatorios
@guarded
async def cmd_recordar(update, ctx, m):
    text = arg_text(update)
    if not text:
        return await reply(update, "Uso: <code>/recordar cuándo texto</code>\n"
                                   "Ej: <code>/recordar en 30m apagar el horno</code> · "
                                   "<code>/recordar mañana 9:00 @ambos pagar la luz</code>")
    owner, text = dp.extract_owner(text)
    now = config.now()
    w = dp.parse_when(text, now)
    if not w.date and not w.time:
        return await reply(update, "No entendí cuándo. Ej: <code>/recordar 18:30 ...</code> o <code>/recordar en 2h ...</code>")
    if not w.rest:
        return await reply(update, "Falta el texto del recordatorio.")
    d = w.date or now.date()
    tm = w.time_s or "09:00"
    at = f"{d.isoformat()} {tm}"
    if at <= now.strftime("%Y-%m-%d %H:%M") and not w.date:
        d = d + timedelta(days=1)
        at = f"{d.isoformat()} {tm}"
    target = owner or m.key
    rid = repo.create_reminder(w.rest, at, target, m.key)
    act(m, "reminder", "created", w.rest, _when(d.isoformat(), tm), rid, "tasks")
    await reply(update, f"🔔 Te aviso {fmt.date_label(d.isoformat())} a las {tm}: <b>{esc(w.rest)}</b>"
                        f" → {esc(config.owner_label(target))}",
                Kb([[Btn("🗑 Deshacer", callback_data=f"r:x:{rid}")]]))


# ---------------------------------------------------------------- compras
def render_list(list_name: str, period: str | None):
    items = repo.list_items(list_name, period)
    if list_name == "mensual":
        title = f"🛒 <b>Lista de {fmt.month_name(period)}</b>"
    elif list_name == "urgente":
        title = "🚨 <b>Compra urgente</b>"
    else:
        title = "🧴 <b>Se está terminando</b>"
    if not items:
        return title + "\n\nVacía.", None
    pending = sum(1 for i in items if not i["checked"])
    lines = [f"{title} · {pending} pendientes"]
    if list_name == "urgente":
        old = [i for i in items if i["period"] != repo.today().isoformat() and not i["checked"]]
        if old:
            lines.append("<i>(incluye urgentes de días anteriores sin comprar)</i>")
    code = {"mensual": "m", "urgente": "u", "faltante": "f"}[list_name]
    rows = []
    if list_name == "faltante":
        lines.append("Pasalos a una lista con los botones:")
        for i in items[:30]:
            rows.append([Btn(_short(i["name"], 18), callback_data=f"s:t:{i['id']}"),
                         Btn("→ mes", callback_data=f"f:m:{i['id']}"),
                         Btn("→ hoy", callback_data=f"f:u:{i['id']}"),
                         Btn("🗑", callback_data=f"s:x:{i['id']}")])
    else:
        for i in items[:60]:
            q = f" ×{i['qty']}" if i["qty"] else ""
            label = (f"☑️ {_short(i['name'] + q, 24)} · ↩️" if i["checked"]   # tocar de nuevo = desmarcar
                     else f"▫️ {_short(i['name'] + q, 30)}")
            rows.append([Btn(label, callback_data=f"s:t:{i['id']}")])
    if any(i["checked"] for i in items):
        rows.append([Btn("🧹 Borrar los marcados", callback_data=f"s:c:{code}:{period or '-'}")])
    return "\n".join(lines), Kb(rows)


def _view_of(item: dict) -> tuple[str, str | None]:
    return item["list"], item["period"] if item["list"] == "mensual" else None


@guarded
async def cmd_compra(update, ctx, m):
    text = arg_text(update)
    period = repo.next_ym()
    if text:
        items = dp.parse_items(text)
        repo.add_items("mensual", period, items, m.key)
        act(m, "item", "created", ", ".join(n + (f" ×{q}" if q else "") for n, q in items),
            activity.list_label("mensual", period), None, "shopping:next")
        await reply(update, f"➕ Agregado a la lista de {fmt.month_name(period)}: "
                            f"{esc(', '.join(n for n, _ in items))}")
    await reply(update, *render_list("mensual", period))


@guarded
async def cmd_lista(update, ctx, m):
    text = dp._norm(arg_text(update))
    period = repo.current_ym() if text in ("actual", "este", "esta", "hoy", "mes") else repo.next_ym()
    await reply(update, *render_list("mensual", period))


@guarded
async def cmd_urgente(update, ctx, m):
    text = arg_text(update)
    if text:
        items = dp.parse_items(text)
        added = repo.add_items("urgente", repo.today().isoformat(), items, m.key)
        names = ", ".join(i["name"] + (f" ×{i['qty']}" if i["qty"] else "") for i in added)
        act(m, "item", "created", names, activity.list_label("urgente", None), None, "shopping:urgent")
        await reply(update, f"🚨 Anotado para comprar hoy: {esc(names)}\nLe aviso a {esc(fmt.name_of(config.partner_of(m.key)))}.")
        txt, kb = render_list("urgente", None)
        await notifier.send(config.partner_of(m.key),
                            f"🚨 <b>{esc(m.name)} necesita que se compre hoy:</b> {esc(names)}\n\n" + txt,
                            reply_markup=kb)
        return
    await reply(update, *render_list("urgente", None))


@guarded
async def cmd_falta(update, ctx, m):
    text = arg_text(update)
    if not text:
        return await reply(update, *render_list("faltante", None))
    items = dp.parse_items(text)
    repo.add_items("faltante", None, items, m.key)
    names = ", ".join(n for n, _ in items)
    act(m, "item", "created", names, activity.list_label("faltante", None), None, "shopping:low")
    await reply(update, f"🧴 Anotado que se está terminando: {esc(names)}\n/faltantes para pasarlo a una lista")
    await notifier.send(config.partner_of(m.key), f"🧴 {esc(m.name)} anotó que se está terminando: {esc(names)}")


@guarded
async def cmd_faltantes(update, ctx, m):
    await reply(update, *render_list("faltante", None))


@guarded
async def on_text(update, ctx, m):
    await reply(update, "No sé qué hacer con eso 🙂 Usá un comando, por ejemplo <code>/compra leche</code>. /ayuda")


@guarded
async def cmd_novedades(update, ctx, m):
    items, last, since = activity.unseen(m.key, "bot")
    if since is None:
        items = [e for e in activity.recent(m.key, 15) if not (e["actor"] == m.key and e["source"] == "bot")][::-1]
    activity.set_seen(m.key, "bot", last)
    if not items:
        return await reply(update, "✨ No hay novedades desde la última vez que preguntaste.")
    lines = [f"🆕 <b>Novedades</b> ({len(items)})"]
    for e in items[-25:]:
        src = " · web" if e["source"] == "web" else ""
        lines.append(f"{e['emoji']} <i>{e['ts'][8:10]}/{e['ts'][5:7]} {e['ts'][11:16]}</i> {esc(e['text'])}{src}")
    if len(items) > 25:
        lines.insert(1, f"<i>(mostrando las últimas 25 de {len(items)})</i>")
    await reply(update, "\n".join(lines))


# Doble toque en un botón de compra: se ignora el segundo si llega antes de TOGGLE_GUARD_S segundos
TOGGLE_GUARD_S = 5
_recent_toggles: dict[str, float] = {}


def urgent_toggle_text(who: str, name: str, checked: bool) -> str:
    if checked:
        return f"✅ {esc(who)} compró: <b>{esc(name)}</b>"
    return f"↩️ {esc(who)} desmarcó <b>{esc(name)}</b>: sigue pendiente para comprar"


# ---------------------------------------------------------------- botones
@guarded
async def on_button(update: Update, ctx, m):
    q = update.callback_query
    parts = (q.data or "").split(":")
    kind, action = parts[0], parts[1] if len(parts) > 1 else ""
    try:
        if kind == "s":
            if action == "c":
                lst = {"m": "mensual", "u": "urgente", "f": "faltante"}[parts[2]]
                period = None if parts[3] == "-" else parts[3]
                n = repo.clear_checked(lst, period)
                if n:
                    act(m, "item", "cleared", f"{n} ítems", activity.list_label(lst, period), None,
                        activity.shop_view(lst, period))
                await q.answer(f"Borrados {n}")
                return await edit(update, *render_list(lst, period))
            iid = parts[2]
            item = repo.get_item(iid)
            if not item:
                await q.answer("Ya no existe")
                return
            view = _view_of(item)
            if action == "t":
                # el bot puede tardar en responder; un segundo toque al mismo ítem no lo desmarca
                now = time.monotonic()
                last = _recent_toggles.get(iid)
                if last and now - last < TOGGLE_GUARD_S:
                    await q.answer("☑️ Ya quedó marcado" if item["checked"] else "Ya quedó desmarcado")
                    return await edit(update, *render_list(*view))
                _recent_toggles[iid] = now
                for k in [k for k, v in _recent_toggles.items() if now - v > 60]:
                    _recent_toggles.pop(k, None)
                item = repo.toggle_item(iid, m.key)
                act(m, "item", "checked" if item["checked"] else "unchecked", item["name"],
                    activity.list_label(item["list"], item["period"]), iid, activity.shop_view(item["list"], item["period"]))
                await q.answer("☑️ Comprado" if item["checked"] else "Desmarcado")
                if item["list"] == "urgente":
                    await notifier.send(config.partner_of(m.key), urgent_toggle_text(m.name, item["name"], item["checked"]))
            elif action == "x":
                repo.delete_item(iid)
                act(m, "item", "deleted", item["name"], activity.list_label(item["list"], item["period"]), iid,
                    activity.shop_view(item["list"], item["period"]))
                await q.answer("Borrado")
            return await edit(update, *render_list(*view))

        if kind == "f":
            iid = parts[2]
            if action == "m":
                it = repo.move_item(iid, "mensual", repo.next_ym())
                if it:
                    act(m, "item", "moved", it["name"], activity.list_label("mensual", repo.next_ym()), iid, "shopping:next")
                await q.answer(f"Pasado a la lista de {fmt.month_name(repo.next_ym())}" if it else "Ya no existe")
            elif action == "u":
                it = repo.move_item(iid, "urgente", repo.today().isoformat())
                if it:
                    act(m, "item", "moved", it["name"], activity.list_label("urgente", None), iid, "shopping:urgent")
                    await q.answer("Pasado a compra urgente de hoy")
                    await notifier.send(config.partner_of(m.key),
                                        f"🚨 {esc(m.name)} pasó a compra urgente de hoy: <b>{esc(it['name'])}</b>")
            return await edit(update, *render_list("faltante", None))

        if kind == "t":
            tid = parts[2]
            t = repo.get_task(tid)
            if action == "x":
                if t:
                    act(m, "task", "deleted", t["title"], "", tid, "tasks")
                repo.delete_task(tid)
                await q.answer("Borrada")
                return await edit(update, "🗑 Tarea borrada.")
            if not t:
                await q.answer("Ya no existe")
                return
            if action == "d":
                if not t["done"]:
                    repo.set_task_done(tid, True, m.key)
                    act(m, "task", "done", t["title"], "", tid, "tasks")
                    if t["created_by"] and t["created_by"] != m.key:
                        await notifier.send(t["created_by"], f"✅ {esc(m.name)} completó: <b>{esc(t['title'])}</b>")
                await q.answer("✅ Hecha")
                fk = parts[3] if len(parts) > 3 else "-"
                if fk == "x":
                    return await edit(update, f"✅ Hecha: <b>{esc(t['title'])}</b>")
                return await edit(update, *render_tasks(None if fk == "-" else fk))

        if kind == "e" and action == "x":
            ev = repo.get_event(parts[2])
            if ev:
                act(m, "event", "deleted", ev["title"], _when(ev["date"], ev["time"]), ev["id"], "calendar")
            repo.delete_event(parts[2])
            await q.answer("Borrado")
            return await edit(update, "🗑 Evento borrado.")

        if kind == "r" and action == "x":
            r = repo.get_reminder(parts[2])
            if r:
                act(m, "reminder", "deleted", r["text"], "", r["id"], "tasks")
            repo.delete_reminder(parts[2])
            await q.answer("Borrado")
            return await edit(update, "🗑 Recordatorio borrado.")

        if kind == "tp" and action == "x":
            tp = repo.get_template(parts[2])
            if tp:
                act(m, "template", "deleted", tp["title"], "", tp["id"], "calendar")
            repo.delete_template(parts[2])
            await q.answer("Fijo borrado")
            return await edit(update, *render_fijos())

        await q.answer()
    except Exception:  # noqa: BLE001
        log.exception("Error en botón %s", q.data)
        await q.answer("Ups, algo falló", show_alert=True)


# ---------------------------------------------------------------- armado
COMMANDS = [
    ("hoy", "Lo de hoy"), ("semana", "Próximos 7 días"), ("evento", "Agendar evento"),
    ("mes", "Eventos del mes / cargar en este mes"), ("fijo", "Evento que se repite cada mes"),
    ("fijos", "Ver eventos fijos"), ("tarea", "Crear / asignar tarea"), ("tareas", "Tareas pendientes"),
    ("recordar", "Crear recordatorio"), ("compra", "Agregar a la lista del mes que viene"),
    ("lista", "Ver lista de compras"), ("urgente", "Compra urgente para hoy"),
    ("falta", "Algo se está terminando"), ("faltantes", "Ver lo que se está terminando"),
    ("feriados", "Próximos feriados"), ("novedades", "Qué cambió desde la última vez"),
    ("ayuda", "Cómo se usa"),
]

HANDLERS = {
    "start": cmd_start, "ayuda": cmd_help, "help": cmd_help, "hoy": cmd_hoy, "semana": cmd_semana,
    "evento": cmd_evento, "mes": cmd_mes, "fijo": cmd_fijo, "fijos": cmd_fijos,
    "tarea": cmd_tarea, "tareas": cmd_tareas, "recordar": cmd_recordar,
    "compra": cmd_compra, "lista": cmd_lista, "urgente": cmd_urgente,
    "falta": cmd_falta, "faltantes": cmd_faltantes, "feriados": cmd_feriados, "novedades": cmd_novedades,
}


def build_application() -> Application:
    app = Application.builder().token(config.TELEGRAM_TOKEN).build()
    for name, fn in HANDLERS.items():
        app.add_handler(CommandHandler(name, fn))
    app.add_handler(CallbackQueryHandler(on_button))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, on_text))
    return app


async def setup_commands(app: Application) -> None:
    try:
        await app.bot.set_my_commands([BotCommand(c, d) for c, d in COMMANDS])
    except Exception:  # noqa: BLE001
        log.warning("No se pudo registrar el menú de comandos")
