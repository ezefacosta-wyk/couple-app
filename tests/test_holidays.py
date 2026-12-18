import asyncio
import os
import tempfile


from app import holidays, repo  # noqa: E402

FAKE = [{"date": "2026-12-07", "name": "Puente turístico", "kind": "puente"},
        {"date": "2026-12-08", "name": "Inmaculada Concepción", "kind": "inamovible"},
        {"date": "2026-12-25", "name": "Navidad", "kind": "inamovible"}]


def test_sync_y_consultas(monkeypatch):
    from app import config
    monkeypatch.setattr(config, "HOLIDAYS_SOURCE", "argentinadatos")

    async def ok(year, client):
        return [h for h in FAKE if h["date"].startswith(str(year))]

    async def falla(year, client):
        raise RuntimeError("sin internet")

    monkeypatch.setattr(holidays, "_fetch_argentinadatos", falla)   # cae al respaldo
    monkeypatch.setattr(holidays, "_fetch_nager", ok)
    res = asyncio.run(holidays.sync([2026]))
    assert res == {2026: 3}
    assert holidays.on("2026-12-08")["name"] == "Inmaculada Concepción"
    assert holidays.on("2026-12-08")["source"] == "nager"
    assert [h["date"] for h in holidays.between("2026-12-01", "2026-12-31")] == ["2026-12-07", "2026-12-08", "2026-12-25"]
    assert holidays.kind_label("puente").startswith("Día no laborable")

    # si todas las fuentes fallan, se conservan los datos guardados
    monkeypatch.setattr(holidays, "_fetch_nager", falla)
    assert asyncio.run(holidays.sync([2026])) == {2026: 0}
    assert len(holidays.between("2026-01-01", "2026-12-31")) == 3
    assert "holidays_next" in repo.summary()
