"""Joins a call when the server asks, and leaves when it is over."""

from __future__ import annotations

import json
import logging
import os
import sys

from dotenv import load_dotenv
from livekit import agents

from conversation import build_instructions, choose_greeting
from server_client import CallOver, ServerClient
from voice_provider import CallTools, run_voice_session

load_dotenv()
logging.basicConfig(level=logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger("ai-calling-agent")

AGENT_NAME = os.getenv("AGENT_NAME", "").strip() or "shop-ai-assistant"


async def handle_call(room, metadata: str, connect, voice=run_voice_session, make_client=ServerClient) -> str:
    """The whole life of one AI call. Returns how it ended, for the log."""
    try:
        meta = json.loads(metadata or "{}")
        call_id, call_key = str(meta["callId"]), str(meta["callKey"])
    except (ValueError, KeyError, TypeError):
        logger.error("The call details are missing. Is the server updated to the same version as the agent?")
        return "bad_metadata"

    server = make_client(
        os.getenv("SERVER_URL", "").strip() or "http://localhost:4000",
        os.getenv("AGENT_SHARED_SECRET", "").strip(),
        call_id,
        call_key,
    )
    try:
        context = await server.context()
        await connect()
        result = await voice(
            room=room,
            instructions=build_instructions(context),
            tools=CallTools(
                search=server.search, check_order=server.check_order, save_order=server.save_order, save_message=server.save_message,
                save_ticket=server.save_ticket, open_email_box=server.open_email_box, email_status=server.email_status, show_product=server.show_product,
            ),
            on_ready=server.ready,
            on_line=server.add_line,
            max_seconds=int(context["maxDurationSec"]),
            greeting=choose_greeting(context),
            customer=str(context.get("customer") or ""),
        )
        if result == "ai_finished":
            await server.finished()
        return result
    except CallOver:
        return "call_over"
    except Exception as err:  # noqa: BLE001 - whatever went wrong, the customer must get the message form
        logger.exception("The AI failed on call %s: %s", call_id, type(err).__name__)
        try:
            await server.failed()
        except Exception as report:  # noqa: BLE001 - the server also notices by itself
            logger.warning("Could not tell the server: %s", type(report).__name__)
        return "failed"
    finally:
        await server.close()


async def entrypoint(ctx: agents.JobContext) -> None:
    result = await handle_call(
        ctx.room, ctx.job.metadata, lambda: ctx.connect(auto_subscribe=agents.AutoSubscribe.AUDIO_ONLY)
    )
    logger.info("Call finished: %s", result)
    ctx.shutdown(reason=result)


if __name__ == "__main__":
    missing = [name for name in ("GOOGLE_API_KEY", "AGENT_SHARED_SECRET") if not os.getenv(name)]
    if missing and "download-files" not in sys.argv:
        raise SystemExit(f"Please set {' and '.join(missing)} in agent/.env (or in LiveKit Cloud secrets).")
    agents.cli.run_app(agents.WorkerOptions(entrypoint_fnc=entrypoint, agent_name=AGENT_NAME))
