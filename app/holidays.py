"""Feriados y días no laborables sincronizados desde internet.

Fuente principal: ArgentinaDatos  https://api.argentinadatos.com/v1/feriados/{año}
    -> [{"fecha": "2026-03-24", "tipo": "inamovible|trasladable|puente|no laborable", "nombre": "..."}]
Respaldo: Nager.Date  https://date.nager.at/api/v3/PublicHolidays/{año}/{país}

Se sincroniza al arrancar y una vez por día (año actual y el siguiente). Si no hay internet,
se siguen usando los que ya están guardados en la base.
"""
from __future__ import annotations

import logging
from datetime import datetime

import httpx

from . import config, store

log = logging.getLogger("couple.holidays")

KIND_LABEL = {
    "inamovible": "Feriado",
    "trasladable": "Feriado (trasladable)",
    "puente": "Día no laborable (puente)",
    "no laborable": "Día no laborable",
    "nolaborable": "Día no laborable",
}


def kind_label(kind: str) -> str:
    return KIND_LABEL.get((kind or "").lower(), "Feriado")


async def _fetch_argentinadatos(year: int, client: httpx.AsyncClient) -> list[dict]:
    r = await client.get(f"https://api.argentinadatos.com/v1/feriados/{year}")
    r.raise_for_status()
    return [{"date": h["fecha"], "name": h.get("nombre", "Feriado"), "kind": h.get("tipo", "inamovible")}
            for h in r.json() if h.get("fecha")]


async def _fetch_nager(year: int, client: httpx.AsyncClient) -> list[dict]:
    r = await client.get(f"https://date.nager.at/api/v3/PublicHolidays/{year}/{config.HOLIDAYS_COUNTRY}")
    r.raise_for_status()
    return [{"date": h["date"], "name": h.get("localName") or h.get("name", "Feriado"),
             "kind": "inamovible" if h.get("fixed") else "trasladable"} for h in r.json()]


async def sync_year(year: int) -> int:
    """Descarga y reemplaza los feriados de un año. Devuelve cuántos guardó (0 si falló)."""
    sources = []
    if config.HOLIDAYS_SOURCE == "argentinadatos" and config.HOLIDAYS_COUNTRY == "AR":
        sources = [("argentinadatos", _fetch_argentinadatos), ("nager", _fetch_nager)]
    elif config.HOLIDAYS_SOURCE in ("argentinadatos", "nager"):
        sources = [("nager", _fetch_nager)]
    async with httpx.AsyncClient(timeout=15, follow_redirects=True,
                                 headers={"User-Agent": "couple-memory/1.0"}) as client:
        for name, fetch in sources:
            try:
                items = await fetch(year, client)
            except Exception as e:  # noqa: BLE001
                log.warning("Feriados %s desde %s: %s", year, name, e)
                continue
            if not items:
                continue
            now = datetime.now(config.TZ).strftime("%Y-%m-%d %H:%M")
            db = store.get()
            new_dates = {h["date"] for h in items}
            for old in between(f"{year}-01-01", f"{year}-12-31"):
                if old["date"] not in new_dates:
                    db.delete("holidays", old["date"])
            for h in items:
                db.set("holidays", h["date"], {"date": h["date"], "name": h["name"], "kind": h["kind"],
                                               "source": name, "updated_at": now})
            db.set("meta", "holidays_sync", {"value": now, "ts": now})
            log.info("Feriados %s: %d desde %s", year, len(items), name)
            return len(items)
    return 0


async def sync(years: list[int] | None = None) -> dict[int, int]:
    if config.HOLIDAYS_SOURCE == "off":
        return {}
    y = config.now().year
    years = years or [y, y + 1]
    return {yr: await sync_year(yr) for yr in years}


# ---------------------------------------------------------------- consultas
def between(start: str, end: str) -> list[dict]:
    return store.get().query("holidays", [("date", ">=", start), ("date", "<=", end)], "date")


def on(date_s: str) -> dict | None:
    return store.get().get("holidays", date_s)


def upcoming(from_date: str, limit: int = 8) -> list[dict]:
    return store.get().query("holidays", [("date", ">=", from_date)], "date", limit=limit)


def last_sync() -> str | None:
    r = store.get().get("meta", "holidays_sync")
    return r["value"] if r else None
