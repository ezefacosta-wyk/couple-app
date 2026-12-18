"""Configuración central: se lee del archivo .env en la raíz del proyecto."""
from __future__ import annotations

import os
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
load_dotenv(BASE_DIR / ".env")


def _opt_int(value: str | None) -> int | None:
    try:
        return int(value) if value and value.strip() else None
    except ValueError:
        return None


@dataclass(frozen=True)
class Member:
    key: str          # "a" o "b" (lo que se guarda en la base)
    name: str
    telegram_id: int | None
    emoji: str
    email: str = ""   # cuenta de Firebase con la que entra a la web


TZ = ZoneInfo(os.getenv("TIMEZONE", "America/Argentina/Buenos_Aires"))
# Ruta al JSON de la cuenta de servicio de Firebase (Configuración del proyecto → Cuentas de servicio)
_cred = os.getenv("FIREBASE_CREDENTIALS", "").strip()
FIREBASE_CREDENTIALS = str((BASE_DIR / _cred) if _cred and not os.path.isabs(_cred) else _cred)
TELEGRAM_TOKEN = os.getenv("TELEGRAM_TOKEN", "").strip()
WEB_URL = os.getenv("WEB_URL", "").strip()

MEMBERS: tuple[Member, Member] = (
    Member("a", os.getenv("MEMBER_A_NAME", "Ezequiel"),
           _opt_int(os.getenv("MEMBER_A_TELEGRAM_ID")), os.getenv("MEMBER_A_EMOJI", "🧉"),
           os.getenv("MEMBER_A_EMAIL", "").strip().lower()),
    Member("b", os.getenv("MEMBER_B_NAME", "Pareja"),
           _opt_int(os.getenv("MEMBER_B_TELEGRAM_ID")), os.getenv("MEMBER_B_EMOJI", "🌻"),
           os.getenv("MEMBER_B_EMAIL", "").strip().lower()),
)

DIGEST_TIME = os.getenv("DIGEST_TIME", "08:30").strip()            # vacío = sin resumen diario
MONTH_START_TIME = os.getenv("MONTH_START_TIME", "09:00").strip()
NEXT_LIST_REMINDER_DAY = int(os.getenv("NEXT_LIST_REMINDER_DAY", "25") or 0)  # 0 = desactivado
DEFAULT_EVENT_ALERT_MIN = int(os.getenv("DEFAULT_EVENT_ALERT_MIN", "60"))
HOLIDAYS_SOURCE = os.getenv("HOLIDAYS_SOURCE", "argentinadatos").strip().lower()   # argentinadatos | nager | off
HOLIDAYS_COUNTRY = os.getenv("HOLIDAYS_COUNTRY", "AR").strip().upper()
NOTIFY_PARTNER_ON_EVENT = os.getenv("NOTIFY_PARTNER_ON_EVENT", "1") not in ("0", "false", "no")



def now() -> datetime:
    """Hora local (sin tzinfo) en la zona configurada."""
    return datetime.now(TZ).replace(tzinfo=None, second=0, microsecond=0)


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    return "".join(c for c in s if not unicodedata.combining(c))


def member(key: str | None) -> Member | None:
    return next((m for m in MEMBERS if m.key == key), None)


def member_by_tg(telegram_id: int | None) -> Member | None:
    if telegram_id is None:
        return None
    return next((m for m in MEMBERS if m.telegram_id == telegram_id), None)


def owner_from_name(name: str) -> str | None:
    """'@ezequiel', '@eze', '@ambos', '@a' -> clave de dueño."""
    n = _norm(name.lstrip("@"))
    if not n:
        return None
    if n in ("ambos", "los2", "nosotros", "todos"):
        return "ambos"
    for m in MEMBERS:
        if n == m.key or _norm(m.name).startswith(n):
            return m.key
    return None


def owner_label(key: str | None) -> str:
    if key in (None, "", "ambos"):
        return "👫 Ambos"
    m = member(key)
    return f"{m.emoji} {m.name}" if m else key


def partner_of(key: str) -> str:
    return "b" if key == "a" else "a"
