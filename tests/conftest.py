import os

import pytest

os.environ["TELEGRAM_TOKEN"] = ""
os.environ["HOLIDAYS_SOURCE"] = "off"
os.environ["FIREBASE_CREDENTIALS"] = ""


@pytest.fixture(autouse=True, scope="module")
def fresh_store():
    """Cada módulo de tests usa su propia base en memoria (misma interfaz que Firestore)."""
    from app import config, repo, store
    config.HOLIDAYS_SOURCE = "off"
    store.use(store.MemoryStore())
    repo.reset_cache()
    yield
