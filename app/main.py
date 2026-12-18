"""Punto de entrada en la PC: bot de Telegram + avisos programados + puente con la web (Firestore).

    python -m app.main

La web ya no corre acá: está publicada en GitHub Pages y lee/escribe directo en Firestore.
"""
from __future__ import annotations

import asyncio
import logging
import signal
from pathlib import Path

from . import config, scheduler, store, webbridge
from .notifier import notifier

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("couple")


async def main() -> None:
    loop = asyncio.get_running_loop()
    notifier.loop = loop
    cred = config.FIREBASE_CREDENTIALS
    if not cred or not Path(cred).is_file():
        log.error("No encuentro la clave de Firebase (%s). Revisá FIREBASE_CREDENTIALS en el .env.", cred or "vacío")
        raise SystemExit(1)
    store.get()                      # conecta a Firestore

    tg_app = None
    if config.TELEGRAM_TOKEN:
        from . import bot
        try:
            tg_app = bot.build_application()
            await tg_app.initialize()
            await bot.setup_commands(tg_app)
            await tg_app.start()
            await tg_app.updater.start_polling(drop_pending_updates=False)
            notifier.app = tg_app
            log.info("Bot de Telegram activo como @%s", tg_app.bot.username)
        except Exception:  # noqa: BLE001
            log.exception("No se pudo iniciar el bot")
            tg_app = None
    else:
        log.warning("TELEGRAM_TOKEN vacío: no hay bot (solo se publican la configuración y los fijos del mes)")
    for m in config.MEMBERS:
        if not m.telegram_id:
            log.warning("%s no tiene TELEGRAM_ID configurado (no recibirá avisos)", m.name)

    webbridge.publish_config(tg_app is not None)
    webbridge.bridge.start(loop)
    sched = asyncio.create_task(scheduler.run())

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
        sched.cancel()
        webbridge.bridge.stop()
        if tg_app:
            notifier.app = None
            await tg_app.updater.stop()
            await tg_app.stop()
            await tg_app.shutdown()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
