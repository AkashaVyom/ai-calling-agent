"""Talks to our own server for ONE call. The call key works for no other call and no other shop."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx

logger = logging.getLogger("server-client")


class CallOver(Exception):
    """The server says this call ended or no longer needs the AI."""


class ServerClient:
    def __init__(
        self, base_url: str, secret: str, call_id: str, call_key: str, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._http = httpx.AsyncClient(
            base_url=f"{base_url.rstrip('/')}/api/agent/{call_id}",
            headers={"x-agent-secret": secret, "x-call-key": call_key},
            timeout=8.0,
            transport=transport,
        )
        self._lines: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._sender: asyncio.Task[None] | None = None

    async def _send(self, method: str, path: str, body: dict[str, Any] | None = None, tries: int = 3) -> dict[str, Any]:
        """Repeating is safe: the server ignores a repeat of the same line, order or message."""
        for attempt in range(1, tries + 1):
            try:
                res = await self._http.request(method, path, json=body)
                if res.status_code == 409:
                    raise CallOver(res.json().get("error", "Call ended."))
                if res.status_code == 400:
                    return {"ok": False, "problem": res.json().get("error", "Some details are not correct.")}
                res.raise_for_status()
                return res.json()
            except (httpx.TransportError, httpx.HTTPStatusError) as err:
                refused = isinstance(err, httpx.HTTPStatusError) and err.response.status_code < 500
                if refused or attempt == tries:
                    raise
                await asyncio.sleep(0.4 * attempt)
        raise AssertionError("unreachable")

    async def context(self) -> dict[str, Any]:
        return await self._send("GET", "/context")

    async def ready(self) -> None:
        await self._send("POST", "/ready")
        self._sender = asyncio.create_task(self._send_lines())

    async def failed(self) -> None:
        await self._send("POST", "/failed")

    async def finished(self) -> None:
        await self._send("POST", "/finished")

    async def search(self, query: str, original: str) -> dict[str, Any]:
        return await self._send("POST", "/search", {"query": query[:200], "original": original[:300]})

    async def check_order(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        return await self._send("POST", "/check-order", {"items": items})

    async def save_order(self, **order: Any) -> dict[str, Any]:
        return await self._send("POST", "/order", order)

    async def save_message(self, **message: Any) -> dict[str, Any]:
        return await self._send("POST", "/message", message)

    async def save_ticket(self, **ticket: Any) -> dict[str, Any]:
        return await self._send("POST", "/ticket", ticket)

    async def open_email_box(self, spoken: str) -> dict[str, Any]:
        return await self._send("POST", "/email-box", {"email": spoken[:200]})

    async def email_status(self) -> dict[str, Any]:
        return await self._send("GET", "/email-status")

    async def show_product(self, product: str) -> dict[str, Any]:
        return await self._send("POST", "/show-product", {"product": product[:200]})

    # ---------- the words of the call ----------

    def add_line(self, line: dict[str, Any]) -> None:
        """Never waits, so saving can never slow the conversation down."""
        self._lines.put_nowait(line)

    async def _send_lines(self) -> None:
        while True:
            lines = [await self._lines.get()]
            while len(lines) < 50 and not self._lines.empty():
                lines.append(self._lines.get_nowait())
            try:
                await self._send("POST", "/transcript", {"lines": lines}, tries=5)
            except CallOver:
                logger.warning("The call ended before %d line(s) were saved.", len(lines))
            except Exception as err:  # noqa: BLE001 - losing a line must not end the call
                logger.warning("Could not save %d line(s): %s", len(lines), type(err).__name__)
            finally:
                for _ in lines:
                    self._lines.task_done()

    async def close(self) -> None:
        """Saves the last words first."""
        if self._sender:
            try:
                await asyncio.wait_for(self._lines.join(), timeout=6.0)
            except asyncio.TimeoutError:
                logger.warning("Some last words could not be saved in time.")
            self._sender.cancel()
        await self._http.aclose()
