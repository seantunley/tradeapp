# Match the backend lock and CI; use repository-root build context.
FROM python:3.11-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PLAYWRIGHT_BROWSERS_PATH=/pw-browsers \
    HOME=/home/tradeapp

WORKDIR /app/backend
COPY backend/requirements.txt ./
# Remove unused ensurepip bootstrap wheels as well as installed build tooling;
# Python 3.11 can bundle an older setuptools archive even after pip uninstall.
RUN python -m pip install --no-cache-dir --upgrade pip setuptools wheel \
    && python -m pip install --no-cache-dir -r requirements.txt \
    && python -m playwright install --with-deps chromium \
    && apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    && python -m pip uninstall -y setuptools wheel \
    && python -c "import pathlib,sysconfig; p=pathlib.Path(sysconfig.get_path('stdlib'))/'ensurepip'/'_bundled'; [w.unlink() for w in p.glob('*.whl')]" \
    && python -m pip check \
    && groupadd --gid 10001 tradeapp \
    && useradd --uid 10001 --gid 10001 --create-home tradeapp \
    && chown -R tradeapp:tradeapp /pw-browsers

# Keep runtime code root-owned. The catalogue uploader also writes a sibling
# backup file, so the backend directory must permit that operation; sticky
# bit prevents removal of existing root-owned entries by the runtime user.
COPY backend/ /app/backend/
COPY mobile/assets/images/logo-tradeapp.png /app/mobile/assets/images/logo-tradeapp.png
COPY mobile/assets/make-icons/ /app/mobile/assets/make-icons/
RUN chown tradeapp:tradeapp /app/backend/vehicle_specs_kredo.json.gz \
    && chmod 1777 /app/backend \
    && test ! -e /app/backend/.cors-origins
USER 10001:10001
EXPOSE 8000
CMD ["sh", "-c", "exec python -m uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-proxy-headers"]
