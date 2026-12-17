# Build from repository root and deploy only by reviewed image digest.
FROM postgres:18-alpine AS application
RUN apk upgrade --no-cache && apk add --no-cache python3 py3-pip ca-certificates tzdata && python3 -m venv /opt/recovery \
    && /opt/recovery/bin/pip install --no-cache-dir --only-binary=:all: \
       botocore==1.44.20 cryptography==50.0.2 'psycopg[binary]==3.3.10'
WORKDIR /app
COPY backend/core/media_refs.py backend/core/recovery_check.py ./core/
COPY infrastructure/recovery/archive.py infrastructure/recovery/database.py infrastructure/recovery/run.py ./
COPY infrastructure/recovery/vault.py infrastructure/recovery/incremental.py infrastructure/recovery/maintenance.py ./
USER postgres
ENV PYTHONDONTWRITEBYTECODE=1

FROM application AS rehearsal
USER root
RUN /opt/recovery/bin/pip install --no-cache-dir --only-binary=:all: pytest==9.2.0
COPY infrastructure/recovery/test_recovery.py infrastructure/recovery/access.sql ./
COPY infrastructure/recovery/test_manual_copy.py infrastructure/recovery/stack.yaml ./
USER postgres
RUN /opt/recovery/bin/python -m pytest -q -p no:cacheprovider test_recovery.py test_manual_copy.py && touch /tmp/passed

FROM application
COPY --from=rehearsal /tmp/passed /app/pg18-tested
ENTRYPOINT ["/opt/recovery/bin/python", "/app/run.py"]
CMD ["verify"]
