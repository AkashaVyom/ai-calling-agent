"""The only file that knows about the voice company (Google Gemini Live).

To try another one later, write a new run_voice_session with the same inputs. Nothing else changes.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from google.genai import types
from livekit.agents import Agent, AgentSession, RunContext, function_tool
from livekit.plugins import google
from pydantic import BaseModel, Field

from conversation import ARE_YOU_THERE, GREETING, TIME_NEARLY_OVER

logger = logging.getLogger("voice-provider")

DEFAULT_MODEL = "gemini-live-1"
# These models use tools only when thinking is LOW or higher. Without it they talk but never look anything up or save.
MODELS_THAT_NEED_THINKING = ("gemini-live-1", "gemini-4-live")
QUIET_SECONDS = 20.0


class VoiceFailed(Exception):
    """The AI voice stopped working."""


@dataclass
class CallTools:
    search: Callable[[str, str], Awaitable[dict[str, Any]]]
    check_order: Callable[[list[dict[str, Any]]], Awaitable[dict[str, Any]]]
    save_order: Callable[..., Awaitable[dict[str, Any]]]
    save_message: Callable[..., Awaitable[dict[str, Any]]]


class OrderItem(BaseModel):
    product: str = Field(description="The product name exactly as the shop writes it.")
    quantity: int = Field(description="How many.")


class ShopVoiceAgent(Agent):
    def __init__(self, instructions: str, tools: CallTools, end_call: Callable[[], None]) -> None:
        super().__init__(instructions=instructions)
        self._call_tools = tools
        self._hang_up = end_call
        # What the customer was last told the price of. Only this can be saved.
        self._checked: list[dict[str, Any]] | None = None

    async def _safely(self, work: Awaitable[dict[str, Any]]) -> dict[str, Any]:
        try:
            return await work
        except Exception as err:  # noqa: BLE001 - the AI must hear the truth, not silence
            logger.warning("A tool did not work: %s", type(err).__name__)
            return {"ok": False, "problem": "This did not work just now. Say so honestly. Do not say it was saved."}

    @function_tool()
    async def search_shop_info(self, context: RunContext, query: str, original: str = "") -> dict[str, Any]:
        """Find this shop's approved products, prices and answers.

        Args:
            query: Two to four English words, such as "sofa price" or "home delivery".
            original: The customer's own words, in their language.
        """
        return await self._safely(self._call_tools.search(query, original))

    @function_tool()
    async def check_order(self, context: RunContext, items: list[OrderItem]) -> dict[str, Any]:
        """Get the exact prices, stock and total for an order. It saves nothing. Always use it before save_order_request,
        and again whenever the customer adds, removes or changes something.

        Args:
            items: EVERY item the customer wants now, not only the new ones.
        """
        wanted = [{"product": item.product, "quantity": item.quantity} for item in items]
        answer = await self._safely(self._call_tools.check_order(wanted))
        self._checked = wanted if answer.get("ok") else None
        if answer.get("ok"):
            answer["next"] = "Say each item with its price, and the total. Ask if it is right. Save only after a clear yes."
        return answer

    @function_tool()
    async def save_order_request(self, context: RunContext, customer_name: str, phone: str) -> dict[str, Any]:
        """Save the order you just checked with check_order. Use only after the customer heard the total and said yes.
        One call has one order: saving again replaces the items and keeps the same order number.

        Args:
            customer_name: The customer's name.
            phone: The 10-digit phone number, digits only.
        """
        if not self._checked:
            return {"ok": False, "problem": "Call check_order first with every item, and tell the customer the prices and the total."}
        answer = await self._safely(self._call_tools.save_order(items=self._checked, name=customer_name, phone=phone))
        if answer.get("ok"):
            answer["next"] = (
                "Tell the customer, BEFORE any goodbye: the order is saved, the order number, and that the shop will call to confirm it. "
                f"Then say: the order summary is on their screen now, and when this call ends, a PDF named Order {answer.get('orderNumber')} "
                "from this shop downloads by itself. It is from us and safe to open. It is not a bill."
            )
        return answer

    @function_tool()
    async def save_message(self, context: RunContext, message: str, customer_name: str, phone: str) -> dict[str, Any]:
        """Save a message so the shop can call the customer back. Use only after the customer said yes.

        Args:
            message: What the customer wants, in one or two clear sentences.
            customer_name: The customer's name.
            phone: The 10-digit phone number, digits only.
        """
        call = context.function_call
        return await self._safely(self._call_tools.save_message(id=call.call_id, message=message, name=customer_name, phone=phone))

    @function_tool()
    async def end_call(self, context: RunContext) -> str:
        """End the call. Use only after the customer is finished and you have said goodbye."""
        await context.wait_for_playout()
        self._hang_up()
        return "The call is ending."


def create_model() -> google.realtime.RealtimeModel:
    model = os.getenv("GEMINI_LIVE_MODEL", "").strip() or DEFAULT_MODEL
    options: dict[str, Any] = {}
    if model.startswith(MODELS_THAT_NEED_THINKING):
        level = os.getenv("GEMINI_THINKING_LEVEL", "").strip().upper() or "LOW"
        if level not in ("LOW", "MEDIUM", "HIGH"):
            logger.warning("GEMINI_THINKING_LEVEL=%s would switch the AI's tools off. Using LOW.", level)
            level = "LOW"
        options["thinking_config"] = types.ThinkingConfig(thinking_level=types.ThinkingLevel[level])
    logger.info("Voice model: %s %s", model, "with thinking" if options else "")
    return google.realtime.RealtimeModel(
        model=model, voice=os.getenv("GEMINI_LIVE_VOICE", "").strip() or "Puck", temperature=0.4, **options
    )


async def run_voice_session(
    *,
    room: Any,
    instructions: str,
    tools: CallTools,
    on_ready: Callable[[], Awaitable[None]],
    on_line: Callable[[dict[str, Any]], None],
    max_seconds: int,
    model: Any = None,
    start_timeout: float = 20.0,
) -> str:
    """Talks until the call ends. Returns "ai_finished" or "left". Raises VoiceFailed if the voice breaks."""
    loop = asyncio.get_running_loop()
    done: asyncio.Future[str] = loop.create_future()
    speaking = asyncio.Event()
    heard_end_at: float | None = None
    reply_ms: int | None = None
    quiet_task: asyncio.Task[None] | None = None

    def finish(result: str) -> None:
        if not done.done():
            done.set_result(result)

    def break_off(reason: str) -> None:
        if not done.done():
            done.set_exception(VoiceFailed(reason))

    session: AgentSession = AgentSession(llm=model or create_model(), user_away_timeout=QUIET_SECONDS)

    @session.on("agent_state_changed")
    def _agent_state(ev: Any) -> None:
        nonlocal heard_end_at, reply_ms
        if ev.new_state == "speaking":
            speaking.set()
            if heard_end_at is not None:
                reply_ms = max(0, round((time.monotonic() - heard_end_at) * 1000))
                heard_end_at = None

    async def _check_quiet() -> None:
        session.generate_reply(instructions=ARE_YOU_THERE)
        await asyncio.sleep(QUIET_SECONDS + 5)
        logger.info("The customer stayed quiet, so the call ends.")
        finish("ai_finished")

    @session.on("user_state_changed")
    def _user_state(ev: Any) -> None:
        nonlocal heard_end_at, quiet_task
        if ev.new_state == "speaking" and quiet_task:
            quiet_task.cancel()
            quiet_task = None
        if ev.old_state == "speaking" and ev.new_state != "speaking":
            heard_end_at = time.monotonic()
        # Free minutes are few: ask once, then stop talking to an empty chair.
        if ev.new_state == "away" and speaking.is_set() and quiet_task is None:
            quiet_task = asyncio.create_task(_check_quiet())

    @session.on("conversation_item_added")
    def _item(ev: Any) -> None:
        nonlocal reply_ms
        item = ev.item
        text = (getattr(item, "text_content", None) or "").strip()
        role = {"user": "customer", "assistant": "ai"}.get(getattr(item, "role", ""))
        if not text or not role:
            return
        line: dict[str, Any] = {
            "id": item.id, "role": role, "text": text[:4000],
            "spokenAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(item.created_at)) + f".{int(item.created_at % 1 * 1000):03d}Z",
        }
        if role == "ai" and reply_ms is not None:
            line["latencyMs"], reply_ms = min(reply_ms, 120_000), None
        on_line(line)

    @session.on("error")
    def _error(ev: Any) -> None:
        if not getattr(ev.error, "recoverable", False):
            break_off(type(ev.error).__name__)

    @session.on("close")
    def _close(ev: Any) -> None:
        if ev.error is not None or str(getattr(ev.reason, "value", ev.reason)) == "error":
            break_off("the voice session closed with an error")
        else:
            finish("left")

    time_task: asyncio.Task[None] | None = None
    try:
        await session.start(room=room, agent=ShopVoiceAgent(instructions, tools, lambda: finish("ai_finished")), record=False)
        session.generate_reply(instructions=GREETING)

        # "Connected" is said to the customer only when the AI's voice has really started.
        started = asyncio.create_task(speaking.wait())
        await asyncio.wait({started, done}, timeout=start_timeout, return_when=asyncio.FIRST_COMPLETED)
        started.cancel()
        if done.done():
            return done.result()
        if not speaking.is_set():
            raise VoiceFailed("the AI did not start talking in time")
        await on_ready()

        async def _time_warning() -> None:
            await asyncio.sleep(max(0, max_seconds - 40))
            session.generate_reply(instructions=TIME_NEARLY_OVER)

        if max_seconds > 60:
            time_task = asyncio.create_task(_time_warning())
        return await done
    finally:
        for task in (quiet_task, time_task):
            if task:
                task.cancel()
        await session.aclose()
