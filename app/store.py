"""Almacenamiento de datos: Firestore en producción, memoria en los tests.

Interfaz mínima (la misma que usa la web en web/data.js):
    add(col, data) -> id          get(col, id) -> dict | None
    set(col, id, data, merge)     update(col, id, data)        delete(col, id) -> bool
    query(col, filters, order, desc, limit) -> list[dict]
Cada dict devuelto incluye su "id" (string).
Solo se usan filtros de igualdad o rangos sobre un único campo, así Firestore no necesita índices compuestos.
"""
from __future__ import annotations

import copy
import itertools
import logging
import threading
from typing import Any, Callable, Iterable

log = logging.getLogger("couple.store")

Filter = tuple[str, str, Any]   # (campo, op, valor)  op: == >= <= > < in

_OPS: dict[str, Callable[[Any, Any], bool]] = {
    "==": lambda a, b: a == b,
    ">=": lambda a, b: a is not None and a >= b,
    "<=": lambda a, b: a is not None and a <= b,
    ">": lambda a, b: a is not None and a > b,
    "<": lambda a, b: a is not None and a < b,
    "in": lambda a, b: a in b,
}


class MemoryStore:
    """Implementación en memoria (tests y desarrollo sin Firebase)."""

    def __init__(self) -> None:
        self.data: dict[str, dict[str, dict]] = {}
        self._ids = itertools.count(1)
        self._lock = threading.Lock()

    def _col(self, col: str) -> dict[str, dict]:
        return self.data.setdefault(col, {})

    def add(self, col: str, data: dict) -> str:
        with self._lock:
            doc_id = f"m{next(self._ids):06d}"
            self._col(col)[doc_id] = copy.deepcopy(data)
        return doc_id

    def get(self, col: str, doc_id: str) -> dict | None:
        d = self._col(col).get(str(doc_id))
        return {**copy.deepcopy(d), "id": str(doc_id)} if d is not None else None

    def set(self, col: str, doc_id: str, data: dict, merge: bool = False) -> None:
        with self._lock:
            c = self._col(col)
            if merge and str(doc_id) in c:
                c[str(doc_id)].update(copy.deepcopy(data))
            else:
                c[str(doc_id)] = copy.deepcopy(data)

    def update(self, col: str, doc_id: str, data: dict) -> bool:
        with self._lock:
            d = self._col(col).get(str(doc_id))
            if d is None:
                return False
            d.update(copy.deepcopy(data))
            return True

    def delete(self, col: str, doc_id: str) -> bool:
        with self._lock:
            return self._col(col).pop(str(doc_id), None) is not None

    def query(self, col: str, filters: Iterable[Filter] = (), order: str | None = None,
              desc: bool = False, limit: int | None = None) -> list[dict]:
        out = []
        for doc_id, d in list(self._col(col).items()):
            if all(_OPS[op](d.get(f), v) for f, op, v in filters):
                out.append({**copy.deepcopy(d), "id": doc_id})
        if order:
            out.sort(key=lambda r: (r.get(order) is None, r.get(order)), reverse=desc)
        return out[:limit] if limit else out


class FirestoreStore:
    """Firestore vía firebase-admin (cuenta de servicio)."""

    def __init__(self, credentials_path: str) -> None:
        import firebase_admin
        from firebase_admin import credentials, firestore

        if not firebase_admin._apps:
            firebase_admin.initialize_app(credentials.Certificate(credentials_path))
        self.db = firestore.client()

    def _ref(self, col: str, doc_id: str):
        return self.db.collection(col).document(str(doc_id))

    def add(self, col: str, data: dict) -> str:
        ref = self.db.collection(col).document()
        ref.set(data)
        return ref.id

    def get(self, col: str, doc_id: str) -> dict | None:
        if not doc_id:
            return None
        snap = self._ref(col, doc_id).get()
        return {**snap.to_dict(), "id": snap.id} if snap.exists else None

    def set(self, col: str, doc_id: str, data: dict, merge: bool = False) -> None:
        self._ref(col, doc_id).set(data, merge=merge)

    def update(self, col: str, doc_id: str, data: dict) -> bool:
        ref = self._ref(col, doc_id)
        try:
            ref.update(data)
            return True
        except Exception as e:  # noqa: BLE001  (NotFound)
            if "No document to update" in str(e) or "NOT_FOUND" in str(e) or "404" in str(e):
                return False
            raise

    def delete(self, col: str, doc_id: str) -> bool:
        ref = self._ref(col, doc_id)
        if not ref.get().exists:
            return False
        ref.delete()
        return True

    def query(self, col: str, filters: Iterable[Filter] = (), order: str | None = None,
              desc: bool = False, limit: int | None = None) -> list[dict]:
        from google.cloud.firestore_v1 import Query
        from google.cloud.firestore_v1.base_query import FieldFilter

        q = self.db.collection(col)
        for f, op, v in filters:
            q = q.where(filter=FieldFilter(f, op, v))
        if order:
            q = q.order_by(order, direction=Query.DESCENDING if desc else Query.ASCENDING)
        if limit:
            q = q.limit(limit)
        return [{**s.to_dict(), "id": s.id} for s in q.stream()]

    # --------------------------------------------------- escuchas en vivo (solo producción)
    def watch_query(self, col: str, filters: Iterable[Filter], callback: Callable[[list[dict]], None]):
        """Llama a callback(docs_agregados_o_modificados) cada vez que cambia la consulta."""
        from google.cloud.firestore_v1.base_query import FieldFilter

        q = self.db.collection(col)
        for f, op, v in filters:
            q = q.where(filter=FieldFilter(f, op, v))

        def on_snapshot(_snaps, changes, _read_time):
            docs = [{**c.document.to_dict(), "id": c.document.id}
                    for c in changes if c.type.name in ("ADDED", "MODIFIED")]
            if docs:
                try:
                    callback(docs)
                except Exception:  # noqa: BLE001
                    log.exception("Error procesando cambios de %s", col)

        return q.on_snapshot(on_snapshot)

    def watch_doc(self, col: str, doc_id: str, callback: Callable[[dict | None], None]):
        def on_snapshot(snaps, _changes, _read_time):
            for s in snaps:
                try:
                    callback({**s.to_dict(), "id": s.id} if s.exists else None)
                except Exception:  # noqa: BLE001
                    log.exception("Error procesando %s/%s", col, doc_id)

        return self._ref(col, doc_id).on_snapshot(on_snapshot)


_store: MemoryStore | FirestoreStore | None = None


def use(s: MemoryStore | FirestoreStore) -> None:
    global _store
    _store = s


def get() -> MemoryStore | FirestoreStore:
    global _store
    if _store is None:
        from . import config
        if config.FIREBASE_CREDENTIALS:
            _store = FirestoreStore(config.FIREBASE_CREDENTIALS)
        else:
            log.warning("FIREBASE_CREDENTIALS vacío: se usa una base en memoria (los datos no se guardan)")
            _store = MemoryStore()
    return _store
