from __future__ import annotations

import asyncio
import json

import httpx
import pytest

import voice_provider
from conversation import GREETING, build_instructions, choose_greeting
from main import handle_call
from server_client import ServerClient
from fake_voice import FakeModel, SessionWithoutRoom

CONTEXT = {
    "shop": {"name": "Demo Shop", "phone": "040", "description": None, "openingHours": "10 to 8", "openStatus": "Open now, until 8:00 PM"},
    "reason": "no_answer", "maxDurationSec": 300, "complete": True, "categories": ["Living Room"],
    "products": [{"name": "Teak Sofa", "aliases": "సోఫా", "category": "Living Room", "priceInr": 42000, "description": "Solid teak.", "inStock": True},
                 {"name": "TV Unit", "aliases": "", "category": "Living Room", "priceInr": 14500, "description": "", "inStock": False}],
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
        if name == "check-order":
            return httpx.Response(200, json={"ok": True, "items": body["items"], "totalInr": 84000})
        if name == "order":
            return httpx.Response(200, json={"ok": True, "orderNumber": 101, "totalInr": 84000})
        if name == "ticket":
            return httpx.Response(200, json={"ok": True, "ticketNumber": 1042})
        if name == "email-status":
            return httpx.Response(200, json={"ok": True, "verified": True, "codeSent": True})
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


def run(server, model, act=None, start_timeout=3.0, room=None):
    async def go():
        async def connect():
            pass

        async def voice(**kwargs):
            return await voice_provider.run_voice_session(model=model, start_timeout=start_timeout, **kwargs)

        task = asyncio.create_task(
            handle_call(room, json.dumps({"callId": "c1", "callKey": "key-1"}), connect, voice=voice, make_client=server.client)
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
    who = {"customer_name": "Test", "phone": "9000000000"}
    results = []

    def script(kind, text):
        if kind == "instruction":
            return "నమస్తే. Hello."
        if kind == "tool_result":
            results.append(text)
            if "check_order first" in text:
                return "Let me check the total."
            if "orderNumber" in text:
                return "Saved. Your order number is 101."
            if "totalInr" in text:
                return "Two sofas, eighty four thousand rupees. Right?"
            if "42000" in text:
                return "Forty two thousand rupees."
        if text == "సోఫా ధర ఎంత?":
            return {"tool": "search_shop_info", "args": {"query": "sofa price", "original": text}}
        if text in ("order two", "yes"):
            return {"tool": "save_order_request", "args": who}
        if text == "what is the total":
            return {"tool": "check_order", "args": {"items": [{"product": "Teak Sofa", "quantity": 2}]}}
        if text == "bye":
            return {"tool": "end_call", "args": {}}
        return None

    async def act(model, server):
        await until(lambda: "ready" in server.names(), "ready")
        assert model.tools_seen == ["check_email", "check_order", "end_call", "open_email_box", "open_ticket", "save_message", "save_order_request", "search_shop_info", "show_product"]
        await until(lambda: ("ai", "నమస్తే. Hello.") in server.lines(), "greeting saved")
        model.live.customer_says("సోఫా ధర ఎంత?")
        await until(lambda: ("ai", "Forty two thousand rupees.") in server.lines(), "price")
        # Even if the model tries to save too early, nothing is saved before the total was checked.
        model.live.customer_says("order two")
        await until(lambda: ("ai", "Let me check the total.") in server.lines(), "refused")
        assert "order" not in server.names()
        model.live.customer_says("what is the total")
        await until(lambda: any("eighty four" in text for _, text in server.lines()), "total")
        model.live.customer_says("yes")
        await until(lambda: ("ai", "Saved. Your order number is 101.") in server.lines(), "order")
        model.live.customer_says("bye")

    server = FakeServer()
    assert run(server, FakeModel(script), act) == "ai_finished"
    saved = next(text for text in results if "orderNumber" in text)
    assert "PDF named Order 101" in saved and "safe to open" in saved
    assert dict(server.seen)["search"] == {"query": "sofa price", "original": "సోఫా ధర ఎంత?"}
    assert dict(server.seen)["order"] == {"items": [{"product": "Teak Sofa", "quantity": 2}], "name": "Test", "phone": "9000000000"}
    assert ("customer", "సోఫా ధర ఎంత?") in server.lines()
    assert server.names()[-1] == "finished" and "failed" not in server.names()
    ids = [line["id"] for n, b in server.seen if n == "transcript" for line in b["lines"]]
    assert len(ids) == len(set(ids))


class FakeRoom:
    def __init__(self):
        self.listeners = []

    def on(self, _event, callback):
        self.listeners.append(callback)

    def off(self, _event, callback):
        self.listeners.remove(callback)

    def joins(self, identity):
        for callback in list(self.listeners):
            callback(type("Person", (), {"identity": identity})())


def test_a_person_joins_and_the_ai_says_goodbye_and_leaves():
    room = FakeRoom()

    async def act(model, server):
        await until(lambda: "ready" in server.names(), "ready")
        room.joins("customer-c1")  # The customer came back after a refresh. Nothing changes.
        await asyncio.sleep(0.2)
        assert room.listeners
        room.joins("staff-7")
        room.joins("staff-7")

    server = FakeServer()
    assert run(server, FakeModel(lambda _, text: "Someone from the shop is here. Goodbye." if "has joined the call" in text else "Hello."), act, room=room) == "handed_over"
    assert [t for _, t in server.lines()].count("Someone from the shop is here. Goodbye.") == 1
    assert not {"finished", "failed"} & set(server.names()) and room.listeners == []


def test_ticket_and_email_box():
    results = []

    def script(kind, text):
        if kind == "tool_result":
            results.append(text)
            return f"Answer {len(results)}"
        return {
            "leg broken": {"tool": "open_ticket", "args": {"problem": "Sofa leg broken", "customer_name": "Test", "phone": "9000000000"}},
            "email": {"tool": "open_email_box", "args": {"spoken_email": "a@b.test"}},
            "typed it": {"tool": "check_email", "args": {}},
            "show me": {"tool": "show_product", "args": {"product": "Teak Sofa"}},
            "bye": {"tool": "end_call", "args": {}},
        }.get(text, "Hello." if kind == "instruction" else None)

    async def act(model, server):
        await until(lambda: "ready" in server.names(), "ready")
        for n, text in enumerate(("leg broken", "email", "typed it", "show me"), 1):
            model.live.customer_says(text)
            await until(lambda n=n: ("ai", f"Answer {n}") in server.lines(), text)
        model.live.customer_says("bye")

    server = FakeServer()
    assert run(server, FakeModel(script), act) == "ai_finished"
    seen = dict(server.seen)
    assert seen["ticket"]["problem"] == "Sofa leg broken" and seen["ticket"]["id"]
    assert seen["email-box"] == {"email": "a@b.test"}
    assert seen["show-product"] == {"product": "Teak Sofa"}
    assert "1042" in results[0] and "not say it" in results[1] and '"verified": true' in results[2].replace("True", "true").replace("'", '"')


def test_the_first_words_fit_the_situation():
    assert choose_greeting(CONTEXT) == GREETING
    assert "Teak Sofa" in choose_greeting({**CONTEXT, "askedAbout": {"name": "Teak Sofa"}})
    assert "connection to the staff was lost" in choose_greeting({**CONTEXT, "reason": "staff_lost"})
    assert "Do not greet again" in choose_greeting({**CONTEXT, "reason": "staff_lost", "again": True})


def test_offers_stock_email_and_earlier_words_in_the_instructions():
    sofa = {**CONTEXT["products"][0], "freeStock": 3, "hasPhotos": True, "offers": ["Offer price Rs 38,000 each for 2 or more, until 31 December"], "stockNote": "Not counted lately. The shop will confirm the stock."}
    text = build_instructions({**CONTEXT, "products": [sofa], "askedAbout": sofa, "emailOn": True, "earlier": [{"role": "customer", "text": "I want two"}]})
    for part in ("in stock, 3 free. Offer price Rs 38,000", "Not counted lately", "Has photos", "called from the page", "They TYPE it on the screen", "Customer: I want two", "call open_ticket"):
        assert part in text, part
    assert "open_email_box" not in build_instructions(CONTEXT) and "<earlier>" not in build_instructions(CONTEXT)


def test_google_understands_every_tool():
    """The list of items must reach Google as a list of product and quantity."""
    from livekit.agents import llm
    from livekit.plugins.google.utils import create_tools_config

    agent = voice_provider.ShopVoiceAgent("x", None, lambda: None)
    config, _ = create_tools_config(llm.ToolContext(agent.tools), use_parameters_json_schema=False)
    tools = config[0].model_dump_json()
    for word in ("check_order", "items", "product", "quantity", "customer_name", "10-digit"):
        assert word in tools, word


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
        answer = await client.save_order(items=[], name="T", phone="12")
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
    for part in ("Teak Sofa", "సోఫా", "Rs 42000, in stock", "Rs 14500, OUT OF STOCK", "say its price first", "Yes, in the city.", "Open now, until 8:00 PM", "cannot confirm an order", "save_message"):
        assert part in text
    big = build_instructions({**CONTEXT, "complete": False, "products": [], "answers": []})
    assert "MUST call search_shop_info" in big and "42000" not in big


@pytest.mark.parametrize(("name", "level", "expected"), [("", "", "LOW"), ("gemini-live-1", "minimal", "LOW"), ("gemini-live-1", "medium", "MEDIUM")])
def test_the_model_is_always_allowed_to_use_its_tools(monkeypatch, name, level, expected):
    monkeypatch.setenv("GOOGLE_API_KEY", "not-a-real-key")
    monkeypatch.setenv("GEMINI_LIVE_MODEL", name)
    monkeypatch.setenv("GEMINI_THINKING_LEVEL", level)
    assert voice_provider.create_model()._opts.thinking_config.thinking_level.name == expected
