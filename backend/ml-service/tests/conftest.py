"""Pytest configuration shared across the ML-service suite.

The service imports lazily inside `tests/test_api.py` so that unit tests
can mutate `ML_API_KEY` before `app/main.py` captures it. The fixture here
makes that explicit — bringing up a FastAPI TestClient is cheap enough to
do per test, which keeps every test self-contained.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def fresh_app():
    """Returns the single imported `app.main` module.

    The service reads the auth token on every request now, so there is no
    reason to reload the module between tests — reloading would reset
    the LightGBM class identity used in pickling, which previously showed
    up as a cross-test pickling failure.
    """

    import app.main as main_module

    def _factory():
        return main_module

    return _factory


@pytest.fixture
def clean_model_store(tmp_path, monkeypatch):
    """Point MODEL_STORE at a temporary directory so one test does not
    inherit another's artefacts."""

    monkeypatch.setenv("ML_MODEL_STORE", str(tmp_path))
    return tmp_path


@pytest.fixture
def no_api_key(monkeypatch):
    monkeypatch.delenv("ML_API_KEY", raising=False)
    return None
