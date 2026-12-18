"""Copia de seguridad de Firestore a JSON (backups/couple-AAAAMMDD-HHMM.json, guarda las últimas 30).

    .venv/bin/python -m app.backup
"""
from __future__ import annotations

import json
from datetime import datetime

from . import config, store

COLLECTIONS = ("events", "templates", "tasks", "reminders", "items", "activity", "seen", "holidays", "meta", "config")


def main() -> None:
    db = store.get()
    out = {c: {d.pop("id"): d for d in db.query(c)} for c in COLLECTIONS}
    folder = config.BASE_DIR / "backups"
    folder.mkdir(exist_ok=True)
    path = folder / f"couple-{datetime.now(config.TZ):%Y%m%d-%H%M}.json"
    path.write_text(json.dumps(out, ensure_ascii=False, indent=1, default=str))
    for old in sorted(folder.glob("couple-*.json"))[:-30]:
        old.unlink()
    print(f"Backup: {path} ({sum(len(v) for v in out.values())} documentos)")


if __name__ == "__main__":
    main()
