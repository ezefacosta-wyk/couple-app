"""Novedades entre visitas y avisos que la web deja para el bot."""
from app import activity, config, repo, webbridge
from app.notifier import notifier

SENT = []
notifier.fire = lambda target, text, *a, **k: SENT.append((target, text))


def test_novedades_entre_visitas():
    # primera visita de A: no muestra historia vieja, arranca desde ahora
    items, last, since = activity.unseen("a", "web")
    assert items == [] and since is None
    # B agrega cosas por la web y por el bot
    activity.log("b", "web", "item", "created", "Pilas", activity.list_label("urgente", None), None, "shopping:urgent")
    eid = repo.create_event("Cena", repo.today().isoformat(), "21:00", "ambos", 60, "", "b")
    activity.log("b", "bot", "event", "created", "Cena", "hoy 21:00", eid, "calendar")
    # A también hace algo por la web (no es novedad para A) y algo por el bot (sí lo es)
    activity.log("a", "web", "task", "created", "Plomero", "para los dos", None, "tasks")
    activity.log("a", "bot", "item", "created", "Yerba", "la lista de enero", None, "shopping:next")

    items, last, _ = activity.unseen("a", "web")
    texts = [i["text"] for i in items]
    assert f"{config.MEMBERS[1].name} agregó Pilas a compras urgentes" in texts, texts
    assert any("Cena" in t for t in texts)
    assert any("Yerba" in t for t in texts)          # propio, pero desde Telegram
    assert not any("Plomero" in t for t in texts)    # propio desde la web
    assert all(isinstance(i["id"], int) for i in items)
    assert next(i for i in items if "Cena" in i["text"])["ref_id"] == eid

    activity.set_seen("a", "web", last)
    assert activity.unseen("a", "web")[0] == []

    activity.log("b", "web", "task", "created", "Sacar turno", "para Ezequiel", None, "tasks")
    live = activity.after("a", last, "web")
    assert len(live) == 1 and "Sacar turno" in live[0]["text"] and live[0]["view"] == "tasks"
    assert len(activity.recent("a", 60)) >= 5


def test_avisos_de_la_web():
    SENT.clear()
    from app import store
    activity.log("b", "web", "item", "created", "Pan", "compras urgentes", None, "shopping:urgent",
                 notify={"type": "urgent", "target": "a", "names": "Pan, <Leche>"})
    activity.log("a", "web", "task", "created", "Plomero", "", None, "tasks",
                 notify={"type": "task_assigned", "target": "b", "title": "Plomero",
                         "due_date": repo.today().isoformat(), "due_time": "18:00"})
    activity.log("a", "web", "task", "updated", "Algo", "", None, "tasks")   # sin aviso
    pending = store.get().query("activity", [("notified", "==", False)])
    assert len(pending) == 2
    assert webbridge.handle_pending(pending) == 2
    assert SENT[0][0] == "a" and "Compra urgente" in SENT[0][1] and "&lt;Leche&gt;" in SENT[0][1]
    assert SENT[1][0] == "b" and "te asignó" in SENT[1][1] and "hoy 18:00" in SENT[1][1]
    assert store.get().query("activity", [("notified", "==", False)]) == []


def test_publica_config():
    from app import store
    webbridge.publish_config(True)
    c = store.get().get("config", "members")
    assert [m["key"] for m in c["members"]] == ["a", "b"] and c["bot"] is True
