FROM python:3.11-slim

# System dependencies install cheyyadam
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system appuser \
    && useradd --system --gid appuser --create-home appuser

WORKDIR /app

# Python environments & buffering settings
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV ENVIRONMENT=production

# Install pinned binary backend dependencies with verified hashes
COPY requirements.lock .
RUN pip install --no-cache-dir --only-binary :all: --require-hashes -r requirements.lock

# Copy backend code and datasets with least-privilege ownership
COPY --chown=appuser:appuser backend/ ./backend/
COPY --chown=appuser:appuser data/ ./data/
RUN chown -R appuser:appuser /app

USER appuser

# Render default dynamic port
EXPOSE 10000

# Uvicorn with WebSocket Ping-Pong, Keep-Alive & 16MB Max Frame Size for 24kHz Audio
CMD ["sh", "-c", "exec uvicorn backend.api:app --host 0.0.0.0 --port ${PORT:-10000} --ws websockets --ws-ping-interval 20 --ws-ping-timeout 20 --ws-max-size 16777216 --timeout-keep-alive 120"]
