"""Anomaly detection over the event-rate time-series.

Two detectors, both deliberately simple and running without any training —
Phase 3 is a PoC and the plan calls out that 'begin simple' is the right
default:

  * Robust z-score (median + MAD): the primary detector. Immune to the
    very outliers it is trying to detect, works with as few as a dozen
    buckets, and produces a sigma figure the UI can show next to the
    anomaly flag.
  * IsolationForest (scikit-learn): a sanity check. Flags a point only
    when the forest also agrees — gives a second opinion on the top-of-
    series spikes but has no voice on quiet periods, where the robust
    z-score is more honest.

Both are swappable for PyOD, Matrix Profile or SpectralResidual as the plan
mentions; nothing above here depends on which detector produced the point.
"""

from __future__ import annotations

from datetime import datetime, timezone

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest

from .types import AnomalyPoint, ModelMetadata


DETECTOR_NAME = "anomaly-event-rate"
DETECTOR_VERSION = "v1"


def detect_anomalies(
    bucket_series: pd.DataFrame,
    *,
    seed: int = 42,
    z_threshold: float = 3.0,
) -> tuple[list[AnomalyPoint], ModelMetadata]:
    """Returns one `AnomalyPoint` per bucket in the series.

    `is_anomaly` becomes true when BOTH the robust z-score and the
    IsolationForest agree. Agreement is deliberately conservative —
    anomalies drive operator attention and a chatty detector is worse
    than a quiet one for Phase 3.
    """

    now = datetime.now(timezone.utc)

    if bucket_series.empty:
        metadata = ModelMetadata(
            name=DETECTOR_NAME,
            version=DETECTOR_VERSION,
            framework="scikit-learn+robust-zscore",
            framework_version="1.0",
            trained_at=now,
            training_rows=0,
            seed=seed,
            features=["total"],
            metrics={"buckets": 0.0},
            data_fingerprint="",
        )
        return [], metadata

    observed = bucket_series["total"].astype(float).to_numpy()
    median = float(np.median(observed))
    mad = float(np.median(np.abs(observed - median)))
    # 1.4826 scales the MAD to be a drop-in replacement for the standard
    # deviation under a Gaussian assumption. When MAD is zero (a flat
    # series) we fall back to the plain standard deviation to avoid an
    # infinity-producing division.
    sigma = 1.4826 * mad if mad > 1e-9 else float(np.std(observed) or 1.0)
    deviations = (observed - median) / sigma

    # IsolationForest contamination rate is a hint about how many points
    # are 'outliers', not a hard threshold. A small contamination keeps
    # the sanity check conservative.
    contamination = max(0.01, min(0.2, (np.abs(deviations) > z_threshold).mean() or 0.05))
    forest = IsolationForest(
        contamination=contamination,
        random_state=seed,
        n_estimators=100,
    )
    forest.fit(observed.reshape(-1, 1))
    forest_flags = forest.predict(observed.reshape(-1, 1)) == -1
    forest_scores = -forest.score_samples(observed.reshape(-1, 1))

    points: list[AnomalyPoint] = []
    for i, bucket_start in enumerate(bucket_series["bucket_start_ms"].astype(int).to_numpy()):
        # Combined score: squashed robust z-score (0..1) tempered by the
        # forest's agreement. A point the forest ignores but the z-score
        # calls extreme gets a reduced score — the UI should surface it
        # only when both agree.
        z_component = float(np.tanh(abs(deviations[i]) / z_threshold))
        forest_component = float(np.tanh(forest_scores[i]))
        combined = (z_component + forest_component) / 2.0

        points.append(
            AnomalyPoint(
                bucketStartMs=int(bucket_start),
                observed=float(observed[i]),
                expected=median,
                deviationSigma=float(deviations[i]),
                anomalyScore=float(min(1.0, combined)),
                isAnomaly=bool(abs(deviations[i]) > z_threshold and forest_flags[i]),
            )
        )

    metadata = ModelMetadata(
        name=DETECTOR_NAME,
        version=DETECTOR_VERSION,
        framework="scikit-learn+robust-zscore",
        framework_version="1.0",
        trained_at=now,
        training_rows=int(len(observed)),
        seed=seed,
        features=["total"],
        hyperparameters={
            "z_threshold": z_threshold,
            "forest_contamination": contamination,
            "forest_estimators": 100,
        },
        metrics={
            "flagged": float(sum(1 for p in points if p.is_anomaly)),
            "median": median,
            "sigma": sigma,
        },
        data_fingerprint=_fingerprint(observed),
    )

    return points, metadata


def _fingerprint(values: np.ndarray) -> str:
    import hashlib

    digest = hashlib.sha256()
    digest.update(values.tobytes())
    return digest.hexdigest()
