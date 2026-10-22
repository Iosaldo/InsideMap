"""InsideMap predictive ML micro-service (Phase 3 of the local-AI plan).

The whole service is designed around one invariant: the Node backend is the
source of truth, this service is a *calculator*. It receives event logs over
HTTP, trains or scores models in-process, and returns numbers with explicit
uncertainty. Nothing is persisted across requests except model artefacts; no
tenant data lives here between calls.
"""
