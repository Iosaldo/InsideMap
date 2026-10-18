"""Lightweight conformance checking without the full PM4Py dependency.

The plan recommends PM4Py for process discovery and conformance (token
replay or alignments). PM4Py is ~100 MB with its transitive deps and
tends to be CPU-heavy for the small Phase-3 PoC loads — we would be
installing a graph library to count variants. The implementation below
takes the pragmatic shortcut: count distinct activity sequences, pick the
modal one as the reference "happy path", and score every other variant by
its longest-common-subsequence overlap with the reference.

For a serious deployment this is the right call to swap for PM4Py's
alignments. The HTTP contract and the Node-side tool call stay identical,
so a Phase 4 drop-in is one file change away.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pandas as pd

from .features import build_variants
from .types import ConformanceResponse, ModelMetadata, VariantSummary


CONFORMANCE_NAME = "conformance-variant"
CONFORMANCE_VERSION = "v1"


def analyse_conformance(
    frame: pd.DataFrame,
    *,
    organization_id: str,
    process_id: str,
    seed: int = 42,
) -> ConformanceResponse:
    now = datetime.now(timezone.utc)
    variants = build_variants(frame)

    if not variants:
        metadata = _metadata(now, seed, variants_count=0)
        return ConformanceResponse(
            organizationId=organization_id,
            processId=process_id,
            totalCases=0,
            distinctVariants=0,
            referenceVariant=[],
            referenceSupport=0.0,
            variants=[],
            conformanceScore=0.0,
            model=metadata,
        )

    total_cases = sum(count for _, count in variants)
    reference, reference_count = variants[0]
    reference_list = list(reference)
    reference_support = reference_count / total_cases

    summaries: list[VariantSummary] = []
    for variant, count in variants:
        summaries.append(
            VariantSummary(
                variant=list(variant),
                cases=int(count),
                conformanceScore=_lcs_ratio(reference, variant),
            )
        )

    overall = sum(summary.conformance_score * summary.cases for summary in summaries) / total_cases

    metadata = _metadata(now, seed, variants_count=len(summaries), reference_support=reference_support)
    return ConformanceResponse(
        organizationId=organization_id,
        processId=process_id,
        totalCases=total_cases,
        distinctVariants=len(summaries),
        referenceVariant=reference_list,
        referenceSupport=reference_support,
        variants=summaries,
        conformanceScore=float(overall),
        model=metadata,
    )


def _lcs_ratio(reference: tuple[str, ...], variant: tuple[str, ...]) -> float:
    """Length of the longest common subsequence, normalised against the
    reference. 1.0 means the variant *contains* the reference in order;
    0 means no activity in common.
    """

    if not reference or not variant:
        return 0.0

    # Classical O(len(reference)*len(variant)) DP. Small arrays — the
    # longest practical process has a few dozen activities, so a vectorised
    # implementation would add complexity for no speed.
    n, m = len(reference), len(variant)
    table = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            if reference[i - 1] == variant[j - 1]:
                table[i][j] = table[i - 1][j - 1] + 1
            else:
                table[i][j] = max(table[i - 1][j], table[i][j - 1])
    return table[n][m] / len(reference)


def _metadata(
    now: datetime,
    seed: int,
    *,
    variants_count: int,
    reference_support: float | None = None,
) -> ModelMetadata:
    metrics: dict[str, float] = {"variants": float(variants_count)}
    if reference_support is not None:
        metrics["reference_support"] = float(reference_support)

    return ModelMetadata(
        name=CONFORMANCE_NAME,
        version=CONFORMANCE_VERSION,
        framework="variant-lcs",
        framework_version="1.0",
        trained_at=now,
        training_rows=variants_count,
        seed=seed,
        features=["event_type_sequence"],
        metrics=metrics,
        data_fingerprint="",
    )
