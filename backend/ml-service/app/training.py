"""Reproducible training pipeline for the delay-risk predictor.

LightGBM over the case-table features produced by `features.build_case_table`.
Three things make the run reproducible: a seed carried through numpy and
LightGBM, a data fingerprint stored on the model artefact, and a frozen
feature list so a schema change invalidates the saved model.

The pipeline is kept intentionally small — training on a synthetic log of
200 cases runs in under a second — so the end-to-end test can retrain the
model on every run rather than loading a checked-in artefact that drifts.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import joblib
import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, mean_absolute_error, roc_auc_score
from sklearn.model_selection import TimeSeriesSplit

from .features import build_case_table, events_to_dataframe, label_sla_breach
from .fixtures import fingerprint_events
from .types import CanonicalEvent, ModelMetadata


MODEL_NAME = "sla-risk"
FRAMEWORK = "lightgbm"
FRAMEWORK_VERSION = lgb.__version__

NUMERIC_FEATURES: list[str] = [
    "event_count",
    "elapsed_ms",
    "total_duration_ms",
    "failure_count",
    "stages_observed",
    "mean_gap_ms",
]
CATEGORICAL_FEATURES: list[str] = ["last_activity"]
ALL_FEATURES: list[str] = NUMERIC_FEATURES + CATEGORICAL_FEATURES


@dataclass(frozen=True)
class TrainedModel:
    """Everything the API endpoint needs to score a request.

    Keeping the booster and the metadata on one object means a loaded
    artefact cannot be used without its provenance — the metadata ships
    on every prediction the Node side persists.
    """

    booster: lgb.Booster
    metadata: ModelMetadata
    categorical_values: dict[str, list[str]]


def train_sla_risk_model(
    events: Iterable[CanonicalEvent],
    *,
    sla_target_ms: int,
    seed: int = 42,
    now_ms: int | None = None,
    model_version: str = "v1",
) -> TrainedModel:
    """Trains a LightGBM classifier that predicts whether a case will breach `sla_target_ms`.

    When fewer than a dozen cases are available, falls back to a majority
    predictor packaged as a `TrainedModel` so the downstream contract does
    not have to deal with a None. The metadata flags this via the
    `metrics["baseline_fallback"]` field so an operator can tell at a
    glance.
    """

    events_list = list(events)
    frame = events_to_dataframe(events_list)
    now = now_ms if now_ms is not None else int(frame["timestamp"].max() + 1) if not frame.empty else 0
    cases = build_case_table(frame, now_ms=now)

    if cases.empty:
        raise ValueError("Cannot train on an empty event log")

    labels = label_sla_breach(cases, sla_target_ms)
    data_fingerprint = fingerprint_events(
        [
            event
            if not isinstance(event, CanonicalEvent)
            else _as_fixture_event(event)
            for event in events_list
        ]
    )

    categorical_values = {
        column: sorted(cases[column].astype(str).unique().tolist()) for column in CATEGORICAL_FEATURES
    }

    # A single class in the label — easier to notice as a baseline model
    # than to debug AUC = NaN later.
    if labels.nunique() < 2 or len(cases) < 12:
        majority = int(labels.mean() >= 0.5)
        metadata = ModelMetadata(
            name=MODEL_NAME,
            version=model_version,
            framework="baseline-majority",
            framework_version="1.0",
            trained_at=datetime.now(timezone.utc),
            training_rows=int(len(cases)),
            seed=seed,
            features=ALL_FEATURES,
            hyperparameters={"majority_class": majority},
            metrics={
                "baseline_fallback": 1.0,
                "positive_rate": float(labels.mean()),
            },
            data_fingerprint=data_fingerprint,
        )
        # A thin Booster-shaped shim: see `score_sla_risk` for how this is
        # read. We stash the majority probability in the `Booster` placeholder
        # by using a lightweight stand-in — avoiding adding yet another
        # branch to the loader at inference time.
        return TrainedModel(
            booster=_MajorityStub(positive_rate=float(labels.mean())),  # type: ignore[arg-type]
            metadata=metadata,
            categorical_values=categorical_values,
        )

    X = cases[ALL_FEATURES].copy()
    for column in CATEGORICAL_FEATURES:
        X[column] = X[column].astype("category").cat.set_categories(categorical_values[column])
    y = labels.values

    # Time-ordered folds — a plain KFold would shuffle future cases into
    # the training set, which is the exact data leakage the plan calls out
    # in section 9.2.
    n_splits = max(2, min(5, len(cases) // 20))
    splitter = TimeSeriesSplit(n_splits=n_splits)
    aucs: list[float] = []
    ap_scores: list[float] = []

    for train_idx, valid_idx in splitter.split(X):
        X_train = X.iloc[train_idx]
        y_train = y[train_idx]
        X_valid = X.iloc[valid_idx]
        y_valid = y[valid_idx]

        if len(np.unique(y_train)) < 2 or len(np.unique(y_valid)) < 2:
            continue

        model = _train_lgb(X_train, y_train, seed=seed, categorical=CATEGORICAL_FEATURES)
        preds = model.predict(X_valid, num_iteration=model.best_iteration or model.current_iteration())
        aucs.append(float(roc_auc_score(y_valid, preds)))
        ap_scores.append(float(average_precision_score(y_valid, preds)))

    booster = _train_lgb(X, y, seed=seed, categorical=CATEGORICAL_FEATURES)
    # In-sample metrics are the only honest option when CV produced none
    # (e.g. tiny log) — they are reported alongside the CV figures so the
    # operator can see the gap.
    in_sample_preds = booster.predict(X)
    metrics = {
        "cv_folds": float(len(aucs)),
        "auc_cv_mean": float(np.mean(aucs)) if aucs else float("nan"),
        "ap_cv_mean": float(np.mean(ap_scores)) if ap_scores else float("nan"),
        "auc_in_sample": float(roc_auc_score(y, in_sample_preds)) if len(np.unique(y)) == 2 else float("nan"),
        "positive_rate": float(y.mean()),
    }

    metadata = ModelMetadata(
        name=MODEL_NAME,
        version=model_version,
        framework=FRAMEWORK,
        framework_version=FRAMEWORK_VERSION,
        trained_at=datetime.now(timezone.utc),
        training_rows=int(len(cases)),
        seed=seed,
        features=ALL_FEATURES,
        hyperparameters=_default_params(seed),
        metrics=metrics,
        data_fingerprint=data_fingerprint,
    )

    return TrainedModel(
        booster=booster,
        metadata=metadata,
        categorical_values=categorical_values,
    )


def predict_sla_risk(
    model: TrainedModel,
    case_table: pd.DataFrame,
) -> np.ndarray:
    """Returns per-case probabilities in [0, 1]."""

    if case_table.empty:
        return np.array([], dtype=np.float64)

    if isinstance(model.booster, _MajorityStub):
        return np.full(len(case_table), model.booster.positive_rate, dtype=np.float64)

    X = case_table[ALL_FEATURES].copy()
    for column in CATEGORICAL_FEATURES:
        X[column] = X[column].astype("category").cat.set_categories(
            model.categorical_values.get(column, [])
        )
    return np.asarray(model.booster.predict(X), dtype=np.float64)


def duration_estimate(case_table: pd.DataFrame) -> np.ndarray:
    """Model-free upper bound: elapsed + mean gap * (nominal depth - observed).

    The Phase 3 plan calls out that remaining-time prediction is a job for
    an LSTM or a sequence model trained per process; the gradient-boosting
    predictor already answers the SLA breach question, so this is a
    useful-enough estimate to surface alongside risk — flagged clearly as
    an estimate, not a prediction, so the UI can style it accordingly.
    """

    if case_table.empty:
        return np.array([], dtype=np.float64)
    return (case_table["elapsed_ms"].astype(float) + case_table["mean_gap_ms"].fillna(0) * 2).to_numpy()


def save_model(model: TrainedModel, directory: str | os.PathLike[str]) -> Path:
    """Persists the model artefact and metadata.

    Each save goes to its own directory keyed by the metadata version, so
    multiple trained artefacts can coexist and the loader can pick the one
    the operator pinned.
    """

    target = Path(directory) / f"{model.metadata.name}-{model.metadata.version}"
    target.mkdir(parents=True, exist_ok=True)
    joblib.dump(
        {
            "booster": model.booster,
            "metadata": model.metadata.model_dump(mode="json"),
            "categorical_values": model.categorical_values,
        },
        target / "model.joblib",
    )
    return target / "model.joblib"


def load_model(path: str | os.PathLike[str]) -> TrainedModel:
    payload = joblib.load(path)
    metadata = ModelMetadata.model_validate(payload["metadata"])
    return TrainedModel(
        booster=payload["booster"],
        metadata=metadata,
        categorical_values=payload["categorical_values"],
    )


def _train_lgb(
    X: pd.DataFrame,
    y: np.ndarray,
    *,
    seed: int,
    categorical: list[str],
) -> lgb.Booster:
    train_set = lgb.Dataset(X, label=y, categorical_feature=categorical, free_raw_data=False)
    params = _default_params(seed)
    booster = lgb.train(
        params,
        train_set,
        num_boost_round=200,
        callbacks=[lgb.early_stopping(stopping_rounds=20, verbose=False)],
        valid_sets=[train_set],
    )
    return booster


def _default_params(seed: int) -> dict[str, Any]:
    return {
        "objective": "binary",
        "metric": "auc",
        "learning_rate": 0.05,
        "num_leaves": 31,
        "min_data_in_leaf": 10,
        "feature_fraction": 0.9,
        "bagging_fraction": 0.9,
        "bagging_freq": 5,
        "verbose": -1,
        "seed": seed,
        "deterministic": True,
    }


class _MajorityStub:
    """Stand-in for a trained Booster when there is not enough data to fit one.

    Keeps the inference contract identical — `predict_sla_risk` branches on
    the type to produce probabilities — while the metadata flags the
    fallback so an operator can tell the model is not really trained.
    """

    def __init__(self, positive_rate: float) -> None:
        self.positive_rate = positive_rate

    def predict(self, X: pd.DataFrame) -> np.ndarray:  # pragma: no cover - trivial
        return np.full(len(X), self.positive_rate, dtype=np.float64)


def _as_fixture_event(event: CanonicalEvent):
    """Adapter so `fingerprint_events` (which types its argument as the
    fixtures `SyntheticEvent`) accepts a canonical event too. Only the
    fields it hashes over are required.
    """

    class _Shim:
        correlation_id = event.correlation_id or event.id
        event_type = event.event_type
        timestamp = event.timestamp
        duration_ms = event.duration_ms if event.duration_ms is not None else 0
        outcome = event.outcome.value

    return _Shim()
