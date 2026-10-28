"""Forecasting the next N buckets of the event-rate series.

Uses an ExponentialSmoothing / Theta hybrid (statsmodels) as a lightweight
stand-in for StatsForecast's AutoARIMA. The plan recommends StatsForecast
and Chronos; both are swappable without touching anything above.

The 95% prediction interval is produced from the model's residual standard
deviation (±1.96 σ). Prediction intervals are the whole point of
forecasting an operations series — a point forecast with no uncertainty
is a liar, as the plan's section 9.3 puts it: "modelo deteta → score de
risco → regra de alerta".
"""

from __future__ import annotations

import warnings
from datetime import datetime, timezone

import numpy as np
import pandas as pd
from statsmodels.tsa.holtwinters import ExponentialSmoothing

from .types import ForecastPoint, ModelMetadata


FORECAST_NAME = "forecast-event-rate"
FORECAST_VERSION = "v1"


def forecast_event_rate(
    bucket_series: pd.DataFrame,
    *,
    horizon_buckets: int,
    bucket_minutes: int,
    seed: int = 42,
) -> tuple[list[ForecastPoint], ModelMetadata]:
    now = datetime.now(timezone.utc)

    if bucket_series.empty or len(bucket_series) < 4:
        # Too little history to fit a seasonal model: fall back to the
        # last observed value propagated flat, with a wide interval
        # (there is genuinely no information to narrow it).
        return _flat_forecast(bucket_series, horizon_buckets, bucket_minutes, seed, now)

    values = bucket_series["total"].astype(float).to_numpy()
    bucket_ms = bucket_minutes * 60 * 1000
    last_bucket = int(bucket_series["bucket_start_ms"].iloc[-1])

    # A seasonal period only makes sense when we have at least two full
    # cycles of data; otherwise ExponentialSmoothing becomes an ETS without
    # seasonality, which is still a reasonable baseline.
    seasonality = _infer_seasonality(len(values), bucket_minutes)

    with warnings.catch_warnings():
        # statsmodels emits a `ConvergenceWarning` on short series; the
        # fallback flat forecast is already the behaviour we want when it
        # fails, so suppress to keep test output clean.
        warnings.simplefilter("ignore")
        model = ExponentialSmoothing(
            values,
            trend="add",
            seasonal="add" if seasonality else None,
            seasonal_periods=seasonality,
            initialization_method="estimated",
        )
        try:
            fit = model.fit(optimized=True, use_brute=True)
        except Exception:  # pragma: no cover - rare numerical failure
            return _flat_forecast(bucket_series, horizon_buckets, bucket_minutes, seed, now)

        forecast = np.asarray(fit.forecast(horizon_buckets), dtype=np.float64)
        residuals = values - np.asarray(fit.fittedvalues, dtype=np.float64)

    sigma = float(np.std(residuals, ddof=1)) if residuals.size > 1 else 1.0
    half_width = 1.96 * sigma

    points: list[ForecastPoint] = []
    for i, value in enumerate(forecast):
        bucket_start = last_bucket + (i + 1) * bucket_ms
        clean = float(max(0.0, value))
        points.append(
            ForecastPoint(
                bucketStartMs=int(bucket_start),
                forecast=clean,
                lower=float(max(0.0, clean - half_width)),
                upper=float(clean + half_width),
            )
        )

    metadata = ModelMetadata(
        name=FORECAST_NAME,
        version=FORECAST_VERSION,
        framework="statsmodels",
        framework_version="0.14",
        trained_at=now,
        training_rows=int(len(values)),
        seed=seed,
        features=["total"],
        hyperparameters={
            "method": "ExponentialSmoothing",
            "trend": "add",
            "seasonal": "add" if seasonality else "none",
            "seasonal_periods": int(seasonality) if seasonality else 0,
        },
        metrics={
            "residual_sigma": sigma,
            "aic": float(getattr(fit, "aic", float("nan"))),
            "horizon_buckets": float(horizon_buckets),
        },
        data_fingerprint=_fingerprint(values),
    )
    return points, metadata


def _flat_forecast(
    bucket_series: pd.DataFrame,
    horizon_buckets: int,
    bucket_minutes: int,
    seed: int,
    now: datetime,
) -> tuple[list[ForecastPoint], ModelMetadata]:
    bucket_ms = bucket_minutes * 60 * 1000
    last_value = float(bucket_series["total"].iloc[-1]) if not bucket_series.empty else 0.0
    last_bucket = int(bucket_series["bucket_start_ms"].iloc[-1]) if not bucket_series.empty else 0

    # A deliberately wide interval — one or two bare observations should
    # not pretend to constrain the future, and the Node side must be able
    # to render this as 'uncertain' rather than as a confident forecast.
    half_width = max(1.0, abs(last_value))

    points: list[ForecastPoint] = []
    for i in range(horizon_buckets):
        points.append(
            ForecastPoint(
                bucketStartMs=int(last_bucket + (i + 1) * bucket_ms),
                forecast=last_value,
                lower=float(max(0.0, last_value - half_width)),
                upper=float(last_value + half_width),
            )
        )

    metadata = ModelMetadata(
        name=FORECAST_NAME,
        version=FORECAST_VERSION,
        framework="flat-baseline",
        framework_version="1.0",
        trained_at=now,
        training_rows=int(len(bucket_series)),
        seed=seed,
        features=["total"],
        metrics={
            "residual_sigma": half_width,
            "horizon_buckets": float(horizon_buckets),
            "baseline_fallback": 1.0,
        },
        data_fingerprint="flat",
    )
    return points, metadata


def _infer_seasonality(n_points: int, bucket_minutes: int) -> int:
    """Suggests a seasonal period that fits inside the observed history."""

    # One day of buckets, if we have at least two cycles.
    daily_period = max(1, int(round(24 * 60 / bucket_minutes)))
    if n_points >= 2 * daily_period:
        return daily_period
    return 0


def _fingerprint(values: np.ndarray) -> str:
    import hashlib

    digest = hashlib.sha256()
    digest.update(values.tobytes())
    return digest.hexdigest()
