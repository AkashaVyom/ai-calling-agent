"""A pretend voice model, run by the REAL LiveKit agent library. No internet and no Gemini key needed."""

from __future__ import annotations

import asyncio
import json
import time

from livekit import rtc
from livekit.agents import AgentSession, llm
from livekit.agents.voice import io


async def _stream(*items):
    for item in items:
        yield item


class FakeModel(llm.RealtimeModel):
    """`script(kind, text)` answers with a string to say, or {"tool": name, "args": {...}}."""

    def __init__(self, script, silent=False):
        super().__init__(
            capabilities=llm.RealtimeCapabilities(
                message_truncation=False, turn_detection=True, user_transcription=True,
                auto_tool_reply_generation=True, audio_output=True, manual_function_calls=False,
            )
        )
        self.script, self.silent, self.live, self.tools_seen = script, silent, None, []

    def session(self, *, turn_detection_disabled=False):
        self.live = FakeSession(self)
        return self.live

    async def aclose(self):
        pass


class FakeSession(llm.RealtimeSession):
    def __init__(self, model):
        super().__init__(model)
        self._ctx, self._tools, self._n, self._answered = llm.ChatContext.empty(), llm.ToolContext.empty(), 0, set()
        self.fake = model

    @property
    def chat_ctx(self):
        return self._ctx

    @property
    def tools(self):
        return self._tools

    async def update_instructions(self, instructions):
        pass

    async def update_chat_ctx(self, chat_ctx):
        self._ctx = chat_ctx.copy()
        for item in chat_ctx.items:
            if item.type == "function_call_output" and item.call_id not in self._answered:
                self._answered.add(item.call_id)
                self._emit(self.fake.script("tool_result", item.output))

    async def update_tools(self, tools):
        self._tools = llm.ToolContext(tools)
        self.fake.tools_seen = sorted(t.info.name for t in self._tools.function_tools.values())

    def _generation(self, answer, user_initiated=False):
        self._n += 1
        modalities = asyncio.get_running_loop().create_future()
        modalities.set_result(["audio", "text"])
        messages, calls = [], []
        if isinstance(answer, dict):
            calls.append(llm.FunctionCall(call_id=f"call-{self._n}", name=answer["tool"], arguments=json.dumps(answer["args"])))
        elif answer:
            frame = rtc.AudioFrame(data=b"\0\0" * 2400, sample_rate=24000, num_channels=1, samples_per_channel=2400)
            messages.append(llm.MessageGeneration(message_id=f"ai-{self._n}", text_stream=_stream(answer), audio_stream=_stream(frame), modalities=modalities))
        return llm.GenerationCreatedEvent(
            message_stream=_stream(*messages), function_stream=_stream(*calls), user_initiated=user_initiated, response_id=f"r{self._n}"
        )

    def _emit(self, answer):
        if answer:
            self.emit("generation_created", self._generation(answer))

    def generate_reply(self, *, instructions=None, tool_choice=None, tools=None):
        future = asyncio.get_running_loop().create_future()
        if not self.fake.silent:
            event = self._generation(self.fake.script("instruction", str(instructions)), user_initiated=True)
            self.emit("generation_created", event)
            future.set_result(event)
        return future

    def customer_says(self, text):
        self._n += 1
        self.emit("input_speech_started", llm.InputSpeechStartedEvent())
        self.emit("input_speech_stopped", llm.InputSpeechStoppedEvent(user_transcription_enabled=True))
        self.emit("input_audio_transcription_completed", llm.InputTranscriptionCompleted(item_id=f"cu-{self._n}", transcript=text, is_final=True))
        self._emit(self.fake.script("customer", text))

    def breaks(self):
        self.emit("error", llm.RealtimeModelError(timestamp=time.time(), label="fake", error=RuntimeError("quota"), recoverable=False))

    def update_options(self, **_):
        pass

    def push_audio(self, frame):
        pass

    def push_video(self, frame):
        pass

    def commit_audio(self):
        pass

    def clear_audio(self):
        pass

    def interrupt(self):
        pass

    def truncate(self, **_):
        pass

    async def aclose(self):
        pass


class Speaker(io.AudioOutput):
    def __init__(self):
        super().__init__(label="fake", capabilities=io.AudioOutputCapabilities(pause=False), sample_rate=24000)
        self._length = 0.0

    async def capture_frame(self, frame):
        await super().capture_frame(frame)
        if not self._length:
            self.on_playback_started(created_at=time.time())
        self._length += frame.duration

    def flush(self):
        super().flush()
        length, self._length = self._length, 0.0
        if length:
            self.on_playback_finished(playback_position=length, interrupted=False)

    def clear_buffer(self):
        self.flush()


class SessionWithoutRoom(AgentSession):
    async def start(self, agent, *, room=None, record=False, **_):
        self.output.audio = Speaker()
        await super().start(agent, record=False)
