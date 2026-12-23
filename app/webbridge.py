"""Puente entre la web (que escribe directo en Firestore) y la PC (bot + avisos).

- publish_config(): publica en config/members los nombres, emojis y mails habilitados. La web lo lee
  para saber quién es cada uno, y las reglas de Firestore lo usan para dejar entrar solo a ustedes dos.
- Avisos de la web: cada cambio hecho desde la web que tiene que llegar por Telegram (compra urgente,
  tarea asignada, evento nuevo…) queda en la colección activity con notified=false. Acá se escuchan esos
  documentos, se manda el mensaje y se marcan como avisados. Si la PC estaba apagada, se mandan al volver
  (salvo que tengan más de MAX_AGE_H horas: ya no sirven).
- Pedido de sincronizar feriados desde la web (requests/holsync).
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta
from html import escape as esc

from . import config, fmt, holidays, store
from .notifier import notifier

log = logging.getLogger("couple.webbridge")
MAX_AGE_H = 12


def publish_config(bot_enabled: bool) -> None:
    members = [{"key": m.key, "name": m.name, "emoji": m.emoji, "email": m.email,
                "telegram": bool(m.telegram_id)} for m in config.MEMBERS]
    store.get().set("config", "members", {
        "members": members,
        "emails": [m.email for m in config.MEMBERS if m.email],
        "bot": bot_enabled,
        "timezone": str(config.TZ),
        "notify_partner_on_event": config.NOTIFY_PARTNER_ON_EVENT,
        "holidays_source": config.HOLIDAYS_SOURCE,
        "updated_at": datetime.now(config.TZ).strftime("%Y-%m-%d %H:%M:%S"),
    })
    missing = [m.name for m in config.MEMBERS if not m.email]
    if missing:
        log.warning("Sin MEMBER_x_EMAIL para %s: no va a poder entrar a la web", ", ".join(missing))


# ---------------------------------------------------------------- textos de los avisos
def notify_text(actor: str | None, n: dict) -> str | None:
    """Arma el mensaje de Telegram a partir del aviso estructurado que dejó la web."""
    m = config.member(actor)
    who = esc(m.name if m else "Alguien")
    t = n.get("type")
    if t == "event":
        if not config.NOTIFY_PARTNER_ON_EVENT:
            return None
        d = n.get("date") or ""
        when = f"todos los meses el día {int(d[-2:])}" if n.get("fixed") and d else fmt.date_label(d)
        return (f"📅 {who} agregó: <b>{esc(n.get('title', ''))}</b>\n{when} · {n.get('time') or 'todo el día'} · "
                f"{fmt.owner_short(n.get('owner'))}")
    if t == "task_assigned":
        due = ""
        if n.get("due_date"):
            due = f"\nPara {fmt.date_label(n['due_date'])}{' ' + n['due_time'] if n.get('due_time') else ''}"
        return f"📌 {who} te asignó una tarea: <b>{esc(n.get('title', ''))}</b>{due}"
    if t == "task_done":
        return f"✅ {who} completó: <b>{esc(n.get('title', ''))}</b>"
    if t == "urgent":
        return (f"🚨 <b>Compra urgente para hoy</b> (pedido por {who}):\n"
                f"{esc(n.get('names', ''))}\n/urgente para ver la lista")
    if t == "low":
        return f"🧴 {who} anotó que se está terminando: {esc(n.get('names', ''))}"
    if t in ("bought", "unbought"):
        from .bot import urgent_toggle_text
        return urgent_toggle_text(m.name if m else "Alguien", n.get("name", ""), t == "bought")
    if t == "moved_urgent":
        return f"🚨 {who} pasó a compra urgente de hoy: <b>{esc(n.get('name', ''))}</b>"
    log.warning("Aviso desconocido: %s", n)
    return None


def _too_old(ts: str | None) -> bool:
    try:
        when = datetime.strptime(ts or "", "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return False
    return config.now() - when > timedelta(hours=MAX_AGE_H)


def handle_pending(docs: list[dict]) -> int:
    """Procesa actividad con notified=false. Devuelve cuántos mensajes se mandaron."""
    sent = 0
    db = store.get()
    for d in docs:
        if d.get("notified"):
            continue
        # marcar primero: si el envío falla no queremos repetirlo en bucle
        db.update("activity", d["id"], {"notified": True})
        n = d.get("notify") or {}
        target = n.get("target")
        if not target or _too_old(d.get("ts")):
            continue
        text = notify_text(d.get("actor"), n)
        if text:
            notifier.fire(target, text)
            sent += 1
    return sent


# ---------------------------------------------------------------- escuchas
class Bridge:
    def __init__(self) -> None:
        self._watches = []
        self._last_holsync: str | None = None

    def start(self, loop: asyncio.AbstractEventLoop) -> None:
        s = store.get()
        if not isinstance(s, store.FirestoreStore):
            log.info("Sin Firestore: no se escuchan cambios de la web")
            return
        # pendientes de antes de arrancar + los que vayan llegando
        self._watches.append(s.watch_query("activity", [("notified", "==", False)], handle_pending))
        self._watches.append(s.watch_doc("requests", "holsync", lambda d: self._on_holsync(d, loop)))
        log.info("Escuchando cambios de la web en Firestore")

    def _on_holsync(self, doc: dict | None, loop: asyncio.AbstractEventLoop) -> None:
        if not doc or not doc.get("ts"):
            return
        if self._last_holsync is None:          # primer snapshot al arrancar: no re-ejecutar pedidos viejos
            done = store.get().get("meta", "holsync_result")
            if done and done.get("request_ts") == doc["ts"]:
                self._last_holsync = doc["ts"]
                return
        if doc["ts"] == self._last_holsync:
            return
        self._last_holsync = doc["ts"]
        asyncio.run_coroutine_threadsafe(self._run_holsync(doc["ts"]), loop)

    async def _run_holsync(self, request_ts: str) -> None:
        res = await holidays.sync() if config.HOLIDAYS_SOURCE != "off" else {}
        store.get().set("meta", "holsync_result", {
            "request_ts": request_ts, "synced": {str(k): v for k, v in res.items()},
            "ok": any(res.values()), "at": datetime.now(config.TZ).strftime("%Y-%m-%d %H:%M:%S")})
        log.info("Feriados sincronizados a pedido de la web: %s", res)

    def stop(self) -> None:
        for w in self._watches:
            try:
                w.unsubscribe()
            except Exception:  # noqa: BLE001
                pass
        self._watches.clear()


bridge = Bridge()
