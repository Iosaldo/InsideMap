# InsideMap ML micro-service — Phase 3.
#
# Multi-stage so the final image does not ship pip and build tooling. We stay
# on python:3.12-slim rather than Alpine because LightGBM, scikit-learn and
# pandas all compile against glibc wheels; Alpine would send pip into a long
# source build and bloat the image with musl shims.

FROM python:3.12-slim AS build

WORKDIR /app

# System toolchain. LightGBM and some scientific wheels need gcc/libgomp at
# install time; both are stripped out of the final image below.
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential libgomp1 \
 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt pyproject.toml ./
RUN pip install --no-cache-dir --upgrade pip \
 && pip install --no-cache-dir --prefix=/install -r requirements.txt


FROM python:3.12-slim AS runtime

# OpenMP is a runtime dep for LightGBM — install it standalone here so the
# toolchain layer above does not come along.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --home-dir /home/ml --shell /sbin/nologin ml

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    ML_MODEL_STORE=/var/lib/insidemap-ml \
    PORT=8000

WORKDIR /app
COPY --from=build /install /usr/local
COPY app ./app
COPY scripts ./scripts

RUN mkdir -p ${ML_MODEL_STORE} && chown -R ml:ml ${ML_MODEL_STORE} /app

USER ml

EXPOSE 8000

# Three workers covers a modest pilot without needing a reverse proxy. For
# anything larger the plan's Phase 5 brings in gunicorn/uvicorn tuning.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
