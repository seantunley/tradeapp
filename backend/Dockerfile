# The same Python major/minor used by the backend lock and CI.
FROM python:3.11-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PLAYWRIGHT_BROWSERS_PATH=/pw-browsers \
    HOME=/home/tradeapp

WORKDIR /app/backend
COPY requirements.txt ./
RUN python -m pip install --no-cache-dir -r requirements.txt \
    && python -m playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 tradeapp \
    && useradd --uid 10001 --gid 10001 --create-home tradeapp \
    && chown -R tradeapp:tradeapp /pw-browsers

COPY --chown=10001:10001 . .
USER 10001:10001
EXPOSE 8000
# Expand the platform's PORT and replace the shell for signal handling.
CMD ["sh", "-c", "exec python -m uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-proxy-headers"]
