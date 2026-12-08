"""WebSocket real-time offline voice pipeline."""

import asyncio
import json
import logging
import re
import time
import uuid
from collections import deque
from collections.abc import AsyncIterator

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.config import Settings
from app.services.container import Services

logger = logging.getLogger(__name__)
router = APIRouter()


async def _event(websocket: WebSocket, lock: asyncio.Lock, event: str, **data: object) -> None:
    async with lock:
        await websocket.send_json({"event": event, **data})


async def _audio(websocket: WebSocket, lock: asyncio.Lock, chunk: bytes) -> None:
    async with lock:
        await websocket.send_bytes(chunk)


def _sentences(tokens: AsyncIterator[str]) -> AsyncIterator[str]:
    async def split() -> AsyncIterator[str]:
        pending = ""
        async for token in tokens:
            pending += token
            while True:
                match = re.search(r"[.!?\n]+(?:\s+|$)", pending)
                if not match:
                    break
                sentence = pending[: match.end()].strip()
                pending = pending[match.end() :].lstrip()
                if sentence:
                    yield sentence
        if pending.strip():
            yield pending.strip()

    return split()


@router.websocket("/ws/voice")
async def voice_socket(websocket: WebSocket) -> None:
    """Receive 16 kHz PCM frames, detect turns, and stream generated PCM audio."""
    await websocket.accept()
    app = websocket.app
    settings = app.state.settings
    services = app.state.services
    send_lock = asyncio.Lock()
    active_turn: asyncio.Task[None] | None = None
    configured_document: str | None = None
    frame_bytes = 512 * 2
    audio_buffer = bytearray()
    preroll: deque[bytes] = deque(maxlen=max(1, settings.vad_preroll_ms // settings.vad_frame_ms))
    utterance = bytearray()
    speaking = False
    silence_frames = 0
    silence_limit = max(1, settings.vad_silence_ms // settings.vad_frame_ms)
    started = time.perf_counter()
    last_partial = 0.0
    partial_tasks: set[asyncio.Task[None]] = set()
    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            if message.get("bytes") is not None:
                data = message["bytes"]
                if len(data) > settings.max_voice_frame_bytes:
                    await _event(websocket, send_lock, "error", message="Audio frame is too large")
                    continue
                audio_buffer.extend(data)
                while len(audio_buffer) >= frame_bytes:
                    frame = bytes(audio_buffer[:frame_bytes])
                    del audio_buffer[:frame_bytes]
                    vad_started = time.perf_counter()
                    is_speech = await asyncio.to_thread(services.vad.is_speech, frame)
                    if is_speech:
                        if not speaking:
                            logger.info("voice vad_detect_ms=%.1f", (time.perf_counter() - vad_started) * 1000)
                            speaking = True
                            silence_frames = 0
                            utterance = bytearray(b"".join(preroll))
                            services.vad.reset()
                            if active_turn and not active_turn.done():
                                active_turn.cancel()
                                await _event(websocket, send_lock, "interrupted")
                            await _event(websocket, send_lock, "vad_start")
                        utterance.extend(frame)
                        silence_frames = 0
                        now = time.perf_counter()
                        if (
                            now - last_partial >= settings.partial_transcript_interval_seconds
                            and len(utterance) >= int(
                                settings.voice_sample_rate
                                * 2
                                * settings.partial_transcript_interval_seconds
                            )
                        ):
                            last_partial = now
                            partial = asyncio.create_task(
                                _send_partial(websocket, send_lock, services, bytes(utterance))
                            )
                            partial_tasks.add(partial)
                            partial.add_done_callback(partial_tasks.discard)
                    elif speaking:
                        utterance.extend(frame)
                        silence_frames += 1
                        if silence_frames >= silence_limit:
                            speaking = False
                            audio = bytes(utterance)
                            silence_frames = 0
                            started = time.perf_counter()
                            active_turn = asyncio.create_task(
                                _respond(
                                    websocket,
                                    send_lock,
                                    services,
                                    settings,
                                    audio,
                                    configured_document,
                                    started,
                                )
                            )
                    else:
                        preroll.append(frame)
                continue

            text = message.get("text")
            if text is None:
                continue
            try:
                control = json.loads(text)
            except json.JSONDecodeError:
                await _event(websocket, send_lock, "error", message="Invalid JSON control message")
                continue
            action = control.get("type") or control.get("action")
            if action == "start":
                await _event(
                    websocket,
                    send_lock,
                    "ready",
                    input_sample_rate=settings.voice_sample_rate,
                    frame_ms=settings.voice_frame_ms,
                )
            elif action == "config":
                configured_document = control.get("document_id")
                if configured_document:
                    from app.models.document import Document

                    try:
                        identifier = str(uuid.UUID(str(configured_document)))
                    except ValueError:
                        await _event(websocket, send_lock, "error", message="Invalid document id")
                        continue
                    with app.state.db.sessions() as session:
                        document = session.get(Document, identifier)
                    if document is None or document.status != "done":
                        await _event(websocket, send_lock, "error", message="Document is not available")
                        configured_document = None
                await _event(websocket, send_lock, "config", document_id=configured_document)
            elif action == "interrupt":
                if active_turn and not active_turn.done():
                    active_turn.cancel()
                await _event(websocket, send_lock, "interrupted")
            elif action == "stop":
                speaking = False
                if utterance:
                    active_turn = asyncio.create_task(
                        _respond(
                            websocket,
                            send_lock,
                            services,
                            settings,
                            bytes(utterance),
                            configured_document,
                            time.perf_counter(),
                        )
                    )
                    utterance.clear()
            else:
                await _event(websocket, send_lock, "error", message="Unknown control message")
    except WebSocketDisconnect:
        pass
    finally:
        if active_turn and not active_turn.done():
            active_turn.cancel()
            try:
                await active_turn
            except (asyncio.CancelledError, Exception):
                pass
        for task in partial_tasks:
            task.cancel()


async def _respond(
    websocket: WebSocket,
    lock: asyncio.Lock,
    services: Services,
    settings: Settings,
    audio: bytes,
    document_id: str | None,
    started: float,
) -> None:
    try:
        stt_started = time.perf_counter()
        transcript = await asyncio.to_thread(services.stt.transcribe_pcm, audio, settings.voice_sample_rate)
        logger.info("voice stt_ms=%.1f", (time.perf_counter() - stt_started) * 1000)
        if not transcript:
            await _event(websocket, lock, "error", message="No speech was recognized")
            return
        await _event(websocket, lock, "final_transcript", text=transcript)
        if document_id:
            chunks = await asyncio.to_thread(services.rag.retrieve, document_id, transcript)
            prompt = services.pdf.rag.answer_prompt(transcript, chunks)
        else:
            prompt = f"{settings.system_prompt}\n\nUser: {transcript}\nAssistant:"

        first_token = True

        async def tokens() -> AsyncIterator[str]:
            nonlocal first_token
            async for token in services.llm.stream(prompt):
                if first_token:
                    first_token = False
                    logger.info("voice llm_first_token_ms=%.1f", (time.perf_counter() - started) * 1000)
                await _event(websocket, lock, "llm_token", text=token)
                yield token

        sentences = _sentences(tokens())
        await _event(
            websocket,
            lock,
            "tts_start",
            sample_rate=services.tts.sample_rate,
            channels=1,
            format="pcm_s16le",
        )
        tts_started = time.perf_counter()
        first_audio = True
        async for sentence in sentences:
            async for chunk in services.tts.synthesize(sentence):
                if first_audio:
                    first_audio = False
                    logger.info("voice tts_first_chunk_ms=%.1f", (time.perf_counter() - tts_started) * 1000)
                await _audio(websocket, lock, chunk)
        await _event(websocket, lock, "tts_end")
        logger.info("voice total_ms=%.1f", (time.perf_counter() - started) * 1000)
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Voice turn failed")
        try:
            await _event(websocket, lock, "error", message="Local voice processing failed")
        except Exception:
            logger.debug("Unable to send voice error after disconnect")


async def _send_partial(
    websocket: WebSocket,
    lock: asyncio.Lock,
    services: Services,
    audio: bytes,
) -> None:
    try:
        transcript = await asyncio.to_thread(
            services.stt.transcribe_pcm,
            audio,
            services.stt.sample_rate,
        )
        if transcript:
            await _event(websocket, lock, "partial_transcript", text=transcript)
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.debug("Partial voice transcription failed", exc_info=True)
