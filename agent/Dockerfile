# syntax=docker/dockerfile:1
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 UV_LINK_MODE=copy
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# The agent runs without admin rights, so it must own its folder.
RUN useradd --create-home agent && mkdir -p /home/agent/app && chown agent:agent /home/agent/app
WORKDIR /home/agent/app
USER agent

# uv.lock holds the exact versions that were tested.
COPY --chown=agent pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev

COPY --chown=agent *.py ./
CMD ["uv", "run", "--no-sync", "python", "main.py", "start"]
