"""Arranque en la PC: reintentos de Telegram sin red, latido para ProcMon y una sola instancia."""
import asyncio
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from app import bot, config, main, store, webbridge


class FakeApp:
    def __init__(self):
        self.running = False
        self.updater = NS(running=False, start_polling=self._poll, stop=self._stop_poll)
        self.bot = NS(username="couple_test_bot")
    async def _poll(self, **k): self.updater.running = True
    async def _stop_poll(self): self.updater.running = False
    async def initialize(self): pass
    async def start(self): self.running = True
    async def stop(self): self.running = False
    async def shutdown(self): pass


def test_reintenta_telegram_y_late(monkeypatch, tmp_path):
    cred = tmp_path / "key.json"; cred.write_text("{}")
    monkeypatch.setattr(config, "FIREBASE_CREDENTIALS", str(cred))
    monkeypatch.setattr(config, "TELEGRAM_TOKEN", "123:abc")
    monkeypatch.setattr(config, "BASE_DIR", tmp_path)
    monkeypatch.setattr(main, "DATA", tmp_path / "data")
    monkeypatch.setattr(main, "HEARTBEAT", tmp_path / "data" / "heartbeat")
    monkeypatch.setattr(main, "HEARTBEAT_EVERY", 0.05)
    store.use(store.MemoryStore())
    calls = {"n": 0}
    apps = []

    def build():
        calls["n"] += 1
        if calls["n"] <= 2:                       # las dos primeras veces "no hay red"
            raise OSError("Network is unreachable")
        a = FakeApp(); apps.append(a); return a
    monkeypatch.setattr(bot, "build_application", build)

    async def no_cmds(app): pass
    monkeypatch.setattr(bot, "setup_commands", no_cmds)
    real_sleep = asyncio.sleep
    monkeypatch.setattr(main.asyncio, "sleep", lambda s: real_sleep(min(s, 0.05)))
    monkeypatch.setattr(webbridge.bridge, "start", lambda loop: None)

    async def scenario():
        task = asyncio.create_task(main.main())
        for _ in range(100):
            await real_sleep(0.02)
            if main.HEARTBEAT.exists():
                break
        assert calls["n"] == 3, "reintentó hasta conectar"
        assert main.HEARTBEAT.exists(), "hay latido con el bot conectado"
        # el bot deja de sondear -> deja de latir
        apps[0].updater.running = False
        main.HEARTBEAT.unlink()
        await real_sleep(0.3)
        assert not main.HEARTBEAT.exists(), "sin latido si el bot no sondea"
        os.kill(os.getpid(), signal.SIGTERM)
        await asyncio.wait_for(task, 5)
    asyncio.run(scenario())


def test_una_sola_instancia(tmp_path):
    code = (f"import app.main as m, pathlib, time; m.DATA = pathlib.Path({str(tmp_path)!r}); "
            "l = m.single_instance(); print('ok', flush=True); time.sleep(3)")
    root = Path(__file__).resolve().parent.parent
    first = subprocess.Popen([sys.executable, "-c", code], cwd=root, stdout=subprocess.PIPE, text=True)
    assert first.stdout.readline().strip() == "ok"
    second = subprocess.run([sys.executable, "-c", code], cwd=root, capture_output=True, text=True, timeout=10)
    first.kill()
    assert second.returncode == 1 and "otra instancia" in second.stderr
