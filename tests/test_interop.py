"""Prueba cruzada web <-> PC: lo que carga la web (web/data.js) lo procesan el bot, el scheduler y el
puente de avisos, y lo que carga el bot lo lee la web. Necesita Node (se saltea si no está)."""
import asyncio
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from app import bot, config, repo, scheduler, store, webbridge
from app.notifier import notifier

ROOT = Path(__file__).resolve().parent.parent
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="hace falta Node")


def _load(path) -> store.MemoryStore:
    s = store.MemoryStore()
    for col, docs in json.loads(Path(path).read_text()).items():
        s.data[col] = docs
    return s


def test_web_a_pc_y_vuelta(monkeypatch):
    tmp = Path(tempfile.mkdtemp())
    web_json, py_json = tmp / "web.json", tmp / "py.json"
    subprocess.run(["node", str(ROOT / "tests/web/test_data.mjs"), str(web_json)], check=True, capture_output=True)

    monkeypatch.setattr(config, "MEMBERS", (
        config.Member("a", "Ezequiel", 111, "🧉", "a@x.com"), config.Member("b", "Sofi", 222, "🌻", "b@x.com")))
    store.use(_load(web_json))
    repo.reset_cache()
    sent, out = [], []
    monkeypatch.setattr(notifier, "fire", lambda target, text, *a, **k: sent.append((target, text)))

    async def fake_send(target, text, exclude=None, reply_markup=None):
        sent.append((target, text))
    monkeypatch.setattr(notifier, "send", fake_send)

    async def fake_reply(update, text, kb=None):
        out.append((text, kb))
    monkeypatch.setattr(bot, "reply", fake_reply)
    monkeypatch.setattr(bot, "edit", fake_reply)

    # 1) avisos que dejó la web
    pending = store.get().query("activity", [("notified", "==", False)])
    assert webbridge.handle_pending(pending) >= 7
    texts = " | ".join(t for _, t in sent)
    assert "Compra urgente para hoy" in texts and "Sofi" in texts and "te asignó una tarea" in texts
    assert "completó" in texts and "se está terminando" in texts

    # 2) el scheduler manda los vencidos cargados desde la web
    sent.clear()
    asyncio.run(scheduler.send_due("2999-01-01 00:00"))
    texts = " | ".join(t for _, t in sent)
    assert "Apagar horno" in texts

    # 3) el bot lee lo de la web
    def upd(text=None, data=None, uid=111):
        class Q:
            def __init__(s, d): s.data = d
            async def answer(s, *a, **k): pass
        return NS(effective_user=NS(id=uid), effective_message=NS(text=text), callback_query=Q(data) if data else None)

    def run(fn, text=None, data=None):
        out.clear()
        asyncio.run(fn(upd(text, data), None))
        return out[-1]

    t, kb = run(bot.cmd_lista, "/lista")
    assert "Yerba" in str(kb.inline_keyboard)
    toggle = kb.inline_keyboard[0][0].callback_data
    assert len(toggle.encode()) <= 64
    t, kb = run(bot.on_button, data=toggle)                 # ids de Firestore (texto) en botones
    assert "☑️" in str(kb.inline_keyboard)
    t, _ = run(bot.cmd_hoy, "/hoy")
    assert "Shampoo sin sal" in t

    # 4) el bot carga cosas y la web las lee
    run(bot.cmd_evento, f"/evento hoy 23:59 Cena del bot")
    run(bot.cmd_compra, "/compra fideos")
    run(bot.cmd_tarea, "/tarea Tarea del bot")
    py_json.write_text(json.dumps(store.get().data))
    r = subprocess.run(["node", str(ROOT / "tests/web/test_data.mjs"), "", str(py_json)], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "lee datos creados por el bot" in r.stdout
