# InsideMap — ML micro-service

Phase 3 of the local-AI plan: a Python/FastAPI service that trains and
scores the predictive models the Node backend quotes through the AI
assistant. See [`../docs/ai-ml.md`](../docs/ai-ml.md) for the full guide
in Portuguese; this README is the quick-start.

## Run

```bash
# Install (one-off).
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

# Start the service.
PYTHONPATH=. uvicorn app.main:app --reload --port 8000
```

The service listens on `:8000` and exposes `/health`, `/predict/sla-risk`,
`/anomalies`, `/forecast`, `/conformance`. Set `ML_API_KEY` to require a
bearer token on every call; leave it unset or empty for a local dev
instance that accepts anything.

## Train and persist the demo model

```bash
PYTHONPATH=. python scripts/train_demo.py --seed 42 --cases 400
# Writes to ${ML_MODEL_STORE:-/tmp/insidemap-ml}/sla-risk-v1/model.joblib
# and prints a JSON report with the metadata and CV metrics.
```

## Test

```bash
PYTHONPATH=. python -m pytest
```

## Docker

```bash
docker build -t insidemap-ml .
docker run --rm -p 8000:8000 -e ML_API_KEY=s3cret insidemap-ml
```

The service is designed to be reached over the internal network — the
Node side points `ML_BASE_URL` at it. It is **never** meant to be
publicly exposed.
