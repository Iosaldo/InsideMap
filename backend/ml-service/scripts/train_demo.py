"""Reproducible training entry point.

Generates a synthetic event log with a fixed seed, trains the SLA-risk
model, persists it under `${ML_MODEL_STORE}`, and prints the metrics
report. Used both as a smoke test for the install (`python -m
scripts.train_demo`) and as the artefact-production script a maintainer
runs after bumping lightgbm or scikit-learn.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

# Allow `python scripts/train_demo.py` without PYTHONPATH gymnastics.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.fixtures import generate_event_log  # noqa: E402
from app.training import save_model, train_sla_risk_model  # noqa: E402
from app.types import CanonicalEvent  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Train and persist the SLA-risk model.")
    parser.add_argument("--cases", type=int, default=400, help="Number of synthetic cases to generate.")
    parser.add_argument("--seed", type=int, default=42, help="RNG seed; same value => same model.")
    parser.add_argument("--sla-ms", type=int, default=15_000, help="SLA target in milliseconds.")
    parser.add_argument("--version", type=str, default="v1", help="Version label for the model artefact.")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(os.environ.get("ML_MODEL_STORE", "/tmp/insidemap-ml")),
        help="Model-store directory.",
    )
    args = parser.parse_args()

    synthetic = generate_event_log(cases=args.cases, seed=args.seed)
    events = [CanonicalEvent.model_validate(event.as_json()) for event in synthetic]

    model = train_sla_risk_model(
        events,
        sla_target_ms=args.sla_ms,
        seed=args.seed,
        model_version=args.version,
    )
    path = save_model(model, args.out)

    report = {
        "artefact": str(path),
        "metadata": model.metadata.model_dump(mode="json"),
    }
    print(json.dumps(report, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
