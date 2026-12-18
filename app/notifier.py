"""Envío de mensajes de Telegram desde cualquier parte (web, scheduler, bot)."""
from __future__ import annotations

import asyncio
import logging

from . import config

log = logging.getLogger("couple.notifier")


class Notifier:
    def __init__(self) -> None:
        self.app = None          # telegram.ext.Application cuando el bot está activo
        self.loop: asyncio.AbstractEventLoop | None = None   # loop principal (para llamadas desde hilos)
        self._tasks: set[asyncio.Task] = set()

    @property
    def enabled(self) -> bool:
        return self.app is not None

    @staticmethod
    def chat_ids(target: str | None, exclude: str | None = None) -> list[int]:
        members = config.MEMBERS if target in (None, "", "ambos") else [config.member(target)]
        return [m.telegram_id for m in members if m and m.telegram_id and m.key != exclude]

    async def send(self, target: str | None, text: str, exclude: str | None = None,
                   reply_markup=None) -> None:
        if not self.app:
            log.info("[sin bot] -> %s: %s", target, text.replace("\n", " | "))
            return
        for cid in self.chat_ids(target, exclude):
            try:
                await self.app.bot.send_message(cid, text, parse_mode="HTML",
                                                reply_markup=reply_markup,
                                                disable_web_page_preview=True)
            except Exception:  # noqa: BLE001
                log.exception("No se pudo enviar a %s", cid)

    def fire(self, target: str | None, text: str, exclude: str | None = None, reply_markup=None) -> None:
        """Envío en segundo plano (no bloquea la request)."""
        coro = self.send(target, text, exclude, reply_markup)
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None
        if loop is not None:
            task = loop.create_task(coro)
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
        elif self.loop is not None and self.loop.is_running():
            # endpoints sync de FastAPI corren en un hilo aparte
            asyncio.run_coroutine_threadsafe(coro, self.loop)
        else:
            coro.close()


notifier = Notifier()
