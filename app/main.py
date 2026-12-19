"""Punto de entrada en la PC: bot de Telegram + avisos programados + puente con la web (Firestore).

    python -m app.main

La web ya no corre acá: está publicada en GitHub Pages y lee/escribe directo en Firestore.

Pensado para correr como servicio de systemd (couple-memory.service, ver install-service.sh):
- Una sola instancia por carpeta (data/couple.lock): dos bots con el mismo token se pisan en Telegram.
- Si al arrancar no hay red (típico al encender la PC), el bot se reintenta solo hasta conectar.
- Latido en data/heartbeat cada minuto mientras el bot y los avisos funcionan: ProcMon lo vigila
  (heartbeat_file) y reinicia el servicio si deja de actualizarse.
"""
from __future__ import annotations

import asyncio
import fcntl
import logging
import os
import signal
import time
from pathlib import Path

from . import config, scheduler, store, webbridge
from .notifier import notifier

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("couple")

DATA = config.BASE_DIR / "data"
HEARTBEAT = DATA / "heartbeat"
HEARTBEAT_EVERY = 60
RETRY_MAX = 300          # espera máxima entre reintentos de conexión con Telegram (s)


def single_instance():
    """Toma un candado exclusivo; si otra instancia lo tiene, sale con error."""
    DATA.mkdir(exist_ok=True)
    fh = open(DATA / "couple.lock", "w")
    try:
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log.error("Ya hay otra instancia de Couple Memory corriendo en esta carpeta "
                  "(¿un ./run.sh abierto en una terminal?). Cerrala o usá: systemctl --user restart couple-memory")
        raise SystemExit(1)
    fh.write(str(os.getpid()))
    fh.flush()
    return fh                 # mantener la referencia: el candado dura mientras viva el proceso


class Telegram:
    """Arranca el bot y lo reintenta con espera creciente si no hay red o Telegram no responde."""

    def __init__(self) -> None:
        self.app = None
        self.started = asyncio.Event()

    @property
    def ok(self) -> bool:
        return bool(self.app and self.app.running and self.app.updater and self.app.updater.running)

    async def run(self) -> None:
        from . import bot
        wait = 5
        while True:
            app = None
            try:
                app = bot.build_application()
                await app.initialize()
                await bot.setup_commands(app)
                await app.start()
                await app.updater.start_polling(drop_pending_updates=False)
                self.app = app
                notifier.app = app
                log.info("Bot de Telegram activo como @%s", app.bot.username)
                self.started.set()
                return
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001
                log.warning("No se pudo conectar con Telegram (%s). Reintento en %d s", e.__class__.__name__, wait)
                if app is not None:
                    try:
                        await app.shutdown()
                    except Exception:  # noqa: BLE001
                        pass
                await asyncio.sleep(wait)
                wait = min(wait * 2, RETRY_MAX)

    async def stop(self) -> None:
        app, self.app = self.app, None
        notifier.app = None
        if app:
            try:
                await app.updater.stop()
                await app.stop()
                await app.shutdown()
            except Exception:  # noqa: BLE001
                log.exception("Error cerrando el bot")


async def heartbeat(tg: Telegram | None, sched: asyncio.Task) -> None:
    """Actualiza data/heartbeat solo si todo está sano (bot conectado y avisos corriendo)."""
    while True:
        healthy = not sched.done() and (tg is None or tg.ok)
        if healthy:
            HEARTBEAT.write_text(time.strftime("%Y-%m-%d %H:%M:%S"))
        elif tg is not None and tg.started.is_set() and not tg.ok:
            log.error("El bot de Telegram dejó de sondear: sin latido (ProcMon va a reiniciar el servicio)")
        await asyncio.sleep(HEARTBEAT_EVERY)


async def main() -> None:
    lock = single_instance()  # noqa: F841
    loop = asyncio.get_running_loop()
    notifier.loop = loop
    cred = config.FIREBASE_CREDENTIALS
    if not cred or not Path(cred).is_file():
        log.error("No encuentro la clave de Firebase (%s). Revisá FIREBASE_CREDENTIALS en el .env.", cred or "vacío")
        raise SystemExit(1)
    store.get()                      # conecta a Firestore

    tg = Telegram() if config.TELEGRAM_TOKEN else None
    tg_task = asyncio.create_task(tg.run()) if tg else None
    if not tg:
        log.warning("TELEGRAM_TOKEN vacío: no hay bot (solo se publican la configuración y los fijos del mes)")
    for m in config.MEMBERS:
        if not m.telegram_id:
            log.warning("%s no tiene TELEGRAM_ID configurado (no recibirá avisos)", m.name)

    webbridge.publish_config(tg is not None)
    webbridge.bridge.start(loop)
    sched = asyncio.create_task(scheduler.run())
    beat = asyncio.create_task(heartbeat(tg, sched))

    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:   # Windows
            pass
    try:
        await stop.wait()
    finally:
        log.info("Cerrando…")
        for t in (sched, beat, tg_task):
            if t:
                t.cancel()
        webbridge.bridge.stop()
        if tg:
            await tg.stop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
