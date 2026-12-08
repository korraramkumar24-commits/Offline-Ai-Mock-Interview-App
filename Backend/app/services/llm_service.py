"""Serialized llama.cpp inference, with streaming work kept off the event loop."""

import asyncio
import json
import logging
import os
import queue
import threading
from collections.abc import AsyncIterator, Iterator
from typing import Any

from app.config import Settings

logger = logging.getLogger(__name__)

QUESTIONS_SCHEMA = {
    "type": "object",
    "properties": {
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "number": {"type": ["string", "null"]},
                    "text": {"type": "string"},
                    "page": {"type": "integer"},
                    "marks_if_present": {"type": ["string", "null"]},
                },
                "required": ["number", "text", "page", "marks_if_present"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["questions"],
    "additionalProperties": False,
}


class LLMService:
    """A single local GGUF model guarded against concurrent llama.cpp access."""

    def __init__(self, model: Any, settings: Settings) -> None:
        self._model = model
        self.settings = settings
        self._lock = threading.Lock()
        from llama_cpp import LlamaGrammar

        self._grammar_type = LlamaGrammar

    @classmethod
    def load(cls, settings: Settings) -> "LLMService":
        """Load the configured GGUF model from disk and fail clearly if absent."""
        if not settings.llm_model_path.is_file():
            raise FileNotFoundError(f"Local GGUF model is missing: {settings.llm_model_path}")
        from llama_cpp import Llama

        model = Llama(
            model_path=str(settings.llm_model_path),
            n_ctx=settings.llm_context_size,
            n_gpu_layers=settings.llm_gpu_layers,
            n_threads=os.cpu_count() or 1,
            verbose=False,
        )
        return cls(model, settings)

    def generate_json(self, prompt: str, schema: dict[str, Any]) -> dict[str, Any]:
        """Generate constrained JSON and retry once if decoder output is invalid."""
        grammar = self._grammar_type.from_json_schema(json.dumps(schema))
        last_error: Exception | None = None
        for attempt in range(2):
            retry_prompt = prompt if attempt == 0 else (
                f"{prompt}\n\nReturn exactly one valid JSON object matching the schema. "
                "Do not include markdown or commentary."
            )
            try:
                with self._lock:
                    result = self._model.create_completion(
                        prompt=retry_prompt,
                        max_tokens=self.settings.llm_max_tokens,
                        temperature=0,
                        grammar=grammar,
                    )
                text = result["choices"][0]["text"].strip()
                parsed = json.loads(text)
                if not isinstance(parsed, dict):
                    raise ValueError("Expected a JSON object")
                return parsed
            except (ValueError, KeyError, TypeError) as exc:
                last_error = exc
                logger.warning("Constrained JSON generation attempt %d failed", attempt + 1)
        raise ValueError("Local model did not return valid JSON") from last_error

    def _stream(self, prompt: str, stop: threading.Event) -> Iterator[str]:
        with self._lock:
            for item in self._model.create_completion(
                prompt=prompt,
                max_tokens=self.settings.llm_max_tokens,
                temperature=self.settings.llm_temperature,
                stream=True,
            ):
                if stop.is_set():
                    break
                token = item["choices"][0].get("text", "")
                if token:
                    yield token

    async def stream(self, prompt: str) -> AsyncIterator[str]:
        """Yield model tokens asynchronously while generation runs in a worker."""
        stop = threading.Event()
        events: queue.Queue[tuple[str, Any]] = queue.Queue()
        loop = asyncio.get_running_loop()

        def produce() -> None:
            try:
                for token in self._stream(prompt, stop):
                    asyncio.run_coroutine_threadsafe(events.put(("token", token)), loop).result()
                asyncio.run_coroutine_threadsafe(events.put(("done", None)), loop).result()
            except Exception as exc:
                asyncio.run_coroutine_threadsafe(events.put(("error", exc)), loop).result()

        worker = asyncio.create_task(asyncio.to_thread(produce))
        try:
            while True:
                kind, value = await events.get()
                if kind == "token":
                    yield value
                elif kind == "error":
                    raise RuntimeError("Local language model generation failed") from value
                else:
                    break
        finally:
            stop.set()
            if not worker.done():
                worker.cancel()
