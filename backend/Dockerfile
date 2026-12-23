# Match the backend lock and CI; use repository-root build context.
# Pinned by digest, so a rebuild of the same commit starts from the same image. Dependabot proposes the next one. Debian's
# own fixes still arrive with every build (apt-get upgrade below).
FROM python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PLAYWRIGHT_BROWSERS_PATH=/pw-browsers \
    HOME=/home/tradeapp \
    KREDO_SPECS_PATH=/var/lib/tradeapp/vehicle_specs_kredo.json.gz

WORKDIR /app/backend
COPY backend/requirements.txt ./
# Runtime requires no package installer. Remove pip (including its embedded
# vendor SBOM), setuptools, wheel and unused ensurepip bootstrap wheels after
# dependency validation, rather than suppressing any scanner finding.
# Playwright's own driver (Node) needs libatomic1 before it can install Chromium and its system packages (#1256).
RUN python -m pip install --no-cache-dir --upgrade pip setuptools wheel \
    && python -m pip install --no-cache-dir -r requirements.txt \
    && apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && python -m playwright install --with-deps chromium \
    && apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    && python -m pip uninstall -y setuptools wheel \
    && python -c "import pathlib,sysconfig; p=pathlib.Path(sysconfig.get_path('stdlib'))/'ensurepip'/'_bundled'; [w.unlink() for w in p.glob('*.whl')]" \
    && python -m pip check \
    && python -m pip uninstall -y pip \
    && python -c "import importlib.util; assert importlib.util.find_spec('pip') is None" \
    && groupadd --gid 10001 tradeapp \
    && useradd --uid 10001 --gid 10001 --create-home tradeapp \
    && chown -R tradeapp:tradeapp /pw-browsers

# Keep the application directory and all code root-owned and non-writable.
# The mutable catalogue and its backups live in a dedicated data directory.
COPY backend/ /app/backend/
COPY mobile/assets/images/condition-interior.webp mobile/assets/images/condition-dashboard.webp /app/mobile/assets/images/
COPY mobile/assets/images/body-panels.json mobile/assets/images/body-panels.webp /app/mobile/assets/images/
COPY mobile/assets/images/logo-tradeapp.png mobile/assets/images/logo-tradeapp-on-light.png /app/mobile/assets/images/
COPY mobile/assets/make-icons/ /app/mobile/assets/make-icons/
COPY mobile/assets/make-logos/ /app/mobile/assets/make-logos/
RUN install -d -m 0750 -o tradeapp -g tradeapp /var/lib/tradeapp \
    && install -m 0640 -o tradeapp -g tradeapp /app/backend/vehicle_specs_kredo.json.gz /var/lib/tradeapp/vehicle_specs_kredo.json.gz \
    && chmod -R go-w /app/backend /app/mobile \
    && test ! -e /app/backend/.cors-origins
USER 10001:10001
EXPOSE 8000
CMD ["sh", "-c", "exec python -m uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-proxy-headers"]
