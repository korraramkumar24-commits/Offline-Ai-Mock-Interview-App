"""SSE chat endpoint with bounded in-memory conversation history."""

import asyncio
import hashlib
import json
import logging
from collections.abc import AsyncIterator

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from app.models.document import Document
from app.schemas.api import ChatRequest

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["chat"])


@router.post("/chat")
async def chat(request: Request, body: ChatRequest) -> StreamingResponse:
    """Stream local LLM tokens and retain only the last configured turns."""
    settings = request.app.state.settings
    memory: dict[str, list[dict[str, str]]] = request.app.state.chat_memory
    lock: asyncio.Lock = request.app.state.chat_lock
    lock_index = hashlib.blake2b(body.session_id.encode("utf-8"), digest_size=1).digest()[0] % len(
        request.app.state.chat_locks
    )
    session_lock: asyncio.Lock = request.app.state.chat_locks[lock_index]

    document_context = ""
    if body.document_id:
        with request.app.state.db.sessions() as session:
            document = session.get(Document, body.document_id)
        if document is None:
            raise HTTPException(status_code=404, detail="Document was not found")
        if document.status != "done":
            raise HTTPException(status_code=409, detail="PDF processing is not complete")
        try:
            chunks = await asyncio.to_thread(
                request.app.state.services.rag.retrieve,
                document.id,
                body.message,
            )
            document_context = "\n\n".join(
                f"[Page {chunk['page']}] {chunk['text']}" for chunk in chunks
            )
        except Exception as exc:
            logger.exception("Chat document retrieval failed")
            raise HTTPException(status_code=503, detail="Local document retrieval failed") from exc

    user_budget = max(0, settings.chat_context_chars - len(settings.system_prompt) - 64)
    message_content = body.message[-user_budget:] if user_budget else ""
    fixed_prompt_chars = len(settings.system_prompt) + len(message_content) + 64
    context_budget = max(0, settings.chat_context_chars - fixed_prompt_chars)
    document_context = document_context[:context_budget]
    user_content = (
        f"Document context:\n{document_context}\n\nUser: {message_content}"
        if document_context
        else message_content
    )

    def compose_prompt(messages: list[dict[str, str]]) -> str:
        return "\n".join(
            [
                f"System: {settings.system_prompt}",
                *(
                    f"{'User' if item['role'] == 'user' else 'Assistant'}: {item['content']}"
                    for item in messages
                ),
                f"User: {user_content}",
                "Assistant:",
            ]
        )

    async def events() -> AsyncIterator[str]:
        parts: list[str] = []
        try:
            async with session_lock:
                history = list(memory.get(body.session_id, []))
                prompt = compose_prompt(history)
                while history and len(prompt) > settings.chat_context_chars:
                    history.pop(0)
                    prompt = compose_prompt(history)
                async for token in request.app.state.services.llm.stream(prompt):
                    parts.append(token)
                    yield f"event: token\ndata: {json.dumps({'token': token}, ensure_ascii=False)}\n\n"
                async with lock:
                    updated = memory.get(body.session_id, [])
                    updated.extend(
                        [
                            {"role": "user", "content": body.message},
                            {"role": "assistant", "content": "".join(parts)},
                        ]
                    )
                    max_messages = max(2, settings.chat_history_turns * 2)
                    memory[body.session_id] = updated[-max_messages:]
                    if len(memory) > settings.chat_max_sessions:
                        for oldest in memory:
                            if oldest != body.session_id:
                                memory.pop(oldest, None)
                                break
                yield "event: done\ndata: {}\n\n"
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Chat generation failed for session %s", body.session_id)
            yield "event: error\ndata: " + json.dumps({"message": "Local chat generation failed"}) + "\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")
