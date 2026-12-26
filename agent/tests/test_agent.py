from __future__ import annotations

import asyncio
import json

import httpx
import pytest

import voice_provider
from conversation import build_instructions
from main import handle_call
from server_client import ServerClient
from fake_voice import FakeModel, SessionWithoutRoom

CONTEXT = {
    "shop": {"name": "Demo Shop", "phone": "040", "description": None, "openingHours": "10 to 8", "openStatus": "Open now, until 8:00 PM"},
    "reason": "no_answer", "maxDurationSec": 300, "complete": True, "categories": ["Living Room"],
    "products": [{"name": "Teak Sofa", "aliases": "సోఫా", "category": "Living Room", "priceInr": 42000, "description": "Solid teak."}],
    "answers": [{"question": "Delivery?", "aliases": "", "answer": "Yes, in the city."}],
}


class FakeServer:
    """Answers like our real server and remembers everything it was sent."""

    def __init__(self, fail_first: dict[str, int] | None = None, status: dict[str, int] | None = None):
        self.seen: list[tuple[str, dict]] = []
        self.fail_first, self.status = fail_first or {}, status or {}

    def handle(self, request: httpx.Request) -> httpx.Response:
        name = request.url.path.rsplit("/", 1)[1]
        assert request.headers["x-call-key"] == "key-1"
        if self.fail_first.get(name, 0) > 0:
            self.fail_first[name] -= 1
            return httpx.Response(503)
        body = json.loads(request.content) if request.content and request.content != b"null" else {}
        self.seen.append((name, body))
        if name in self.status:
            return httpx.Response(self.status[name], json={"error": "Please enter a full phone number."})
        if name == "context":
            return httpx.Response(200, json=CONTEXT)
        if name == "search":
            return httpx.Response(200, json={"found": True, "products": CONTEXT["products"], "answers": []})
        return httpx.Response(200, json={"ok": True, "saved": body})

    def client(self, *args):
        return ServerClient(*args, transport=httpx.MockTransport(self.handle))

    def names(self):
        return [n for n, _ in self.seen]

    def lines(self):
        return [(line["role"], line["text"]) for n, b in self.seen if n == "transcript" for line in b["lines"]]


@pytest.fixture(autouse=True)
def _no_room(monkeypatch):
    monkeypatch.setattr(voice_provider, "AgentSession", SessionWithoutRoom)


def run(server, model, act=None, start_timeout=3.0):
    async def go():
        async def connect():
            pass

        async def voice(**kwargs):
            return await voice_provider.run_voice_session(model=model, start_timeout=start_timeout, **kwargs)

        task = asyncio.create_task(
            handle_call(None, json.dumps({"callId": "c1", "callKey": "key-1"}), connect, voice=voice, make_client=server.client)
        )
        if act:
            await act(model, server)
        return await asyncio.wait_for(task, 15)

    return asyncio.run(go())


async def until(check, what, seconds=6.0):
    for _ in range(int(seconds / 0.02)):
        if check():
            return
        await asyncio.sleep(0.02)
    raise AssertionError(f"timed out: {what}")


def test_a_whole_call_lookup_order_goodbye():
    order = {"item": "Teak Sofa", "quantity": 2, "customer_name": "Test", "phone": "9000000000"}

    def script(kind, text):
        if kind == "instruction":
            return "నమస్తే. Hello."
        if text == "సోఫా ధర ఎంత?":
            return {"tool": "search_shop_info", "args": {"query": "sofa price", "original": text}}
        if "42000" in text:
            return "Forty two thousand rupees."
        if text == "yes, order two":
            return {"tool": "save_order_request", "args": order}
        if '"ok": true' in text.lower() or "'ok': True" in text:
            return "Saved. The shop will confirm."
        if text == "bye":
            return {"tool": "end_call", "args": {}}
        return None

    async def act(model, server):
        await until(lambda: "ready" in server.names(), "ready")
        assert model.tools_seen == ["end_call", "save_message", "save_order_request", "search_shop_info"]
        await until(lambda: ("ai", "నమస్తే. Hello.") in server.lines(), "greeting saved")
        model.live.customer_says("సోఫా ధర ఎంత?")
        await until(lambda: ("ai", "Forty two thousand rupees.") in server.lines(), "price")
        model.live.customer_says("yes, order two")
        await until(lambda: ("ai", "Saved. The shop will confirm.") in server.lines(), "order")
        model.live.customer_says("bye")

    server = FakeServer()
    assert run(server, FakeModel(script), act) == "ai_finished"
    assert dict(server.seen)["search"] == {"query": "sofa price", "original": "సోఫా ధర ఎంత?"}
    assert dict(server.seen)["order"] == {"item": "Teak Sofa", "quantity": 2, "name": "Test", "phone": "9000000000"}
    assert ("customer", "సోఫా ధర ఎంత?") in server.lines()
    assert server.names()[-1] == "finished" and "failed" not in server.names()
    ids = [line["id"] for n, b in server.seen if n == "transcript" for line in b["lines"]]
    assert len(ids) == len(set(ids))


def test_ready_is_not_said_when_the_voice_never_starts():
    server = FakeServer()
    assert run(server, FakeModel(lambda *_: None, silent=True), start_timeout=0.4) == "failed"
    assert "ready" not in server.names() and server.names()[-1] == "failed"


def test_voice_breaking_in_the_middle_is_reported_and_words_are_kept():
    async def act(model, server):
        await until(lambda: "ready" in server.names(), "ready")
        await asyncio.sleep(0.2)
        model.live.breaks()

    server = FakeServer(fail_first={"transcript": 1})
    assert run(server, FakeModel(lambda *_: "Hello."), act) == "failed"
    assert "failed" in server.names()
    assert ("ai", "Hello.") in server.lines()


def test_ai_leaves_quietly_when_the_call_is_already_over():
    server = FakeServer(status={"ready": 409})
    assert run(server, FakeModel(lambda *_: "Hello.")) == "call_over"
    assert "failed" not in server.names()


def test_a_refused_phone_number_reaches_the_ai_as_a_problem():
    async def go():
        server = FakeServer(status={"order": 400})
        client = server.client("http://x", "s", "c1", "key-1")
        answer = await client.save_order(item="Sofa", quantity=1, name="T", phone="12")
        await client.close()
        return answer

    assert asyncio.run(go()) == {"ok": False, "problem": "Please enter a full phone number."}


def test_short_server_trouble_is_retried():
    server = FakeServer(fail_first={"context": 1})
    assert asyncio.run(_context(server))["shop"]["name"] == "Demo Shop"


async def _context(server):
    client = server.client("http://x", "s", "c1", "key-1")
    try:
        return await client.context()
    finally:
        await client.close()


def test_missing_call_details_stop_at_once():
    assert asyncio.run(handle_call(None, "{}", None)) == "bad_metadata"


def test_instructions_hold_the_facts_and_the_rules():
    text = build_instructions(CONTEXT)
    for part in ("Teak Sofa", "సోఫా", "Rs 42000", "Yes, in the city.", "Open now, until 8:00 PM", "cannot confirm an order", "save_message"):
        assert part in text
    big = build_instructions({**CONTEXT, "complete": False, "products": [], "answers": []})
    assert "MUST call search_shop_info" in big and "42000" not in big


@pytest.mark.parametrize(("name", "level", "expected"), [("", "", "LOW"), ("gemini-live-1", "minimal", "LOW"), ("gemini-live-1", "medium", "MEDIUM")])
def test_the_model_is_always_allowed_to_use_its_tools(monkeypatch, name, level, expected):
    monkeypatch.setenv("GOOGLE_API_KEY", "not-a-real-key")
    monkeypatch.setenv("GEMINI_LIVE_MODEL", name)
    monkeypatch.setenv("GEMINI_THINKING_LEVEL", level)
    assert voice_provider.create_model()._opts.thinking_config.thinking_level.name == expected
