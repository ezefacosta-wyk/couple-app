"""Prueba los comandos del bot sin conectarse a Telegram (respuestas capturadas)."""
import asyncio
import os
import tempfile
from types import SimpleNamespace as NS

os.environ["MEMBER_A_TELEGRAM_ID"] = "111"
os.environ["MEMBER_B_TELEGRAM_ID"] = "222"

import importlib  # noqa: E402

from app import config  # noqa: E402

importlib.reload(config)
from app import bot, repo  # noqa: E402
from app.notifier import notifier  # noqa: E402

OUT, SENT = [], []


async def fake_reply(update, text, kb=None):
    OUT.append((text, kb))


async def fake_edit(update, text, kb=None):
    OUT.append((text, kb))


async def fake_send(target, text, exclude=None, reply_markup=None):
    SENT.append((target, text))


bot.reply, bot.edit = fake_reply, fake_edit
notifier.send = fake_send


class Q:
    def __init__(self, data):
        self.data = data

    async def answer(self, *a, **k):
        OUT.append(("answer", a))


def upd(text=None, uid=111, data=None):
    return NS(effective_user=NS(id=uid), effective_message=NS(text=text),
              callback_query=Q(data) if data else None)


def run(fn, *a, **k):
    OUT.clear()
    asyncio.run(fn(upd(*a, **k), None))
    return OUT[-1][0] if OUT else None, OUT[-1][1] if OUT else None


def test_no_autorizado():
    OUT.clear()

    async def go():
        msgs = []
        u = NS(effective_user=NS(id=999), callback_query=None,
               effective_message=NS(text="/hoy", reply_text=lambda t, **k: _rec(msgs, t)))
        await bot.cmd_hoy(u, None)
        return msgs

    async def _rec(msgs, t):
        msgs.append(t)
    assert "999" in asyncio.run(go())[0]


def test_evento_y_mes():
    t, kb = run(bot.cmd_evento, "/evento mañana 21:00 Cena con Juli !2h @ambos")
    assert "Cena con Juli" in t and "2 h antes" in t
    assert any("agregó" in s for _, s in SENT)
    t, _ = run(bot.cmd_mes, "/mes 28 Cumple de Juan")
    assert "Cumple de Juan" in t
    t, _ = run(bot.cmd_mes, "/mes")
    assert "Cumple de Juan" in t
    t, _ = run(bot.cmd_evento, "/evento Cena")
    assert "No entendí la fecha" in t


def test_fijo():
    t, _ = run(bot.cmd_fijo, "/fijo 10 20:00 Pagar alquiler !1d")
    assert "Pagar alquiler" in t and "1 día antes" in t
    t, kb = run(bot.cmd_fijos, "/fijos")
    assert "Pagar alquiler" in t and kb


def test_tareas():
    SENT.clear()
    t, _ = run(bot.cmd_tarea, "/tarea @pareja mañana 18:00 llamar al plomero")
    assert "llamar al plomero" in t
    assert SENT and SENT[0][0] == "b"
    t, kb = run(bot.cmd_tareas, "/tareas")
    data = kb.inline_keyboard[0][0].callback_data
    t, _ = run(bot.on_button, uid=222, data=data)
    assert "Nada pendiente" in t


def test_recordar():
    t, _ = run(bot.cmd_recordar, "/recordar en 30m apagar el horno")
    assert "apagar el horno" in t
    t, _ = run(bot.cmd_recordar, "/recordar algo sin hora")
    assert "No entendí" in t


def test_compras():
    SENT.clear()
    run(bot.cmd_compra, "/compra yerba x2, aceite")
    t, kb = run(bot.cmd_lista, "/lista")
    assert "Yerba ×2" in kb.inline_keyboard[0][0].text or "Yerba" in str(kb.inline_keyboard)
    tog = kb.inline_keyboard[0][0].callback_data
    t, kb = run(bot.on_button, data=tog)
    assert "☑️" in str(kb.inline_keyboard)
    t, _ = run(bot.cmd_urgente, "/urgente pilas AA")
    assert "Pilas AA" in t and any(s[0] == "b" for s in SENT)
    run(bot.cmd_falta, "/falta detergente")
    t, kb = run(bot.cmd_faltantes, "/faltantes")
    move = kb.inline_keyboard[0][1].callback_data
    run(bot.on_button, data=move)
    assert any(i["name"] == "Detergente" for i in repo.list_items("mensual", repo.next_ym()))


def test_urgente_doble_toque_y_aviso_al_desmarcar(monkeypatch):
    SENT.clear()
    run(bot.cmd_urgente, "/urgente pan para pancho")
    t, kb = run(bot.cmd_urgente, "/urgente")
    tog = next(b[0].callback_data for b in kb.inline_keyboard if "Pan para pancho" in b[0].text)
    iid = tog.split(":")[2]
    SENT.clear()
    run(bot.on_button, uid=222, data=tog)                       # Flor lo compra
    assert repo.get_item(iid)["checked"] is True
    assert any("compró" in s[1] for s in SENT)
    run(bot.on_button, uid=222, data=tog)                       # segundo toque enseguida: se ignora
    assert repo.get_item(iid)["checked"] is True, "un doble toque no lo desmarca"
    # pasado el margen, tocar de nuevo sí desmarca, y se avisa
    monkeypatch.setattr(bot, "TOGGLE_GUARD_S", 0)
    SENT.clear()
    t, kb = run(bot.on_button, uid=222, data=tog)
    assert repo.get_item(iid)["checked"] is False
    assert any("desmarcó" in s[1] and "sigue pendiente" in s[1] for s in SENT)
