"""Reusable offline service fakes for FastAPI integration tests."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services.container import Services
from app.services.pdf_service import PDFService


class FakeLLM:
    def __init__(self) -> None:
        self.prompts: list[str] = []

    def generate_json(self, prompt: str, schema: dict[str, Any]) -> dict[str, Any]:
        if "Confirm which candidates" in prompt:
            return {"questions": [
                {"number": "1", "text": "What is RAG?", "page": 1, "marks_if_present": "5"},
                {"number": "2", "text": "Describe local embeddings.", "page": 1, "marks_if_present": None},
            ]}
        return {"answer": "RAG retrieves local context.", "source": "document"}

    async def stream(self, prompt: str):
        self.prompts.append(prompt)
        for token in ("A local ", "voice reply."):
            await asyncio.sleep(0)
            yield token


class FakeRAG:
    def __init__(self) -> None:
        self.documents: dict[str, list[tuple[int, str]]] = {}

    def build_index(self, document_id: str, pages: list[tuple[int, str]]) -> None:
        self.documents[document_id] = pages

    def retrieve(self, document_id: str, query: str, top_k: int | None = None) -> list[dict[str, Any]]:
        return [{"page": 1, "text": "RAG retrieves relevant document passages.", "score": 0.9}]

    def answer_prompt(self, question: str, chunks: list[dict[str, Any]]) -> str:
        return f"Question: {question}\nContext: {chunks}"


class FakeSTT:
    sample_rate = 16000

    def transcribe_pcm(self, pcm: bytes, sample_rate: int) -> str:
        return "How does local RAG work?"


class FakeTTS:
    sample_rate = 22050

    async def synthesize(self, sentence: str):
        yield b"\x01\x00" * 256


class FakeVAD:
    def is_speech(self, frame: bytes) -> bool:
        samples = memoryview(frame).cast("h")
        return any(abs(sample) > 500 for sample in samples)

    def reset(self) -> None:
        pass


@pytest.fixture
def client(tmp_path: Path):
    model_dir = tmp_path / "models"
    settings = Settings(
        model_dir=model_dir,
        llm_model_path=model_dir / "assistant.gguf",
        embedding_model_path=model_dir / "embeddings",
        whisper_model_path=model_dir / "whisper-small",
        piper_model_path=model_dir / "voice.onnx",
        piper_config_path=model_dir / "voice.onnx.json",
        database_path=tmp_path / "database.sqlite3",
        upload_dir=tmp_path / "uploads",
        index_dir=tmp_path / "index",
        max_upload_bytes=1024 * 1024,
        vad_silence_ms=64,
        vad_preroll_ms=64,
    )
    llm = FakeLLM()
    rag = FakeRAG()

    def fake_services(database):
        return Services(
            llm=llm,
            rag=rag,
            pdf=PDFService(settings, database.sessions, rag, llm),
            stt=FakeSTT(),
            tts=FakeTTS(),
            vad=FakeVAD(),
        )

    application = create_app(settings, services_override=fake_services)
    with TestClient(application) as test_client:
        yield test_client


def create_sample_pdf() -> bytes:
    """Create a small text PDF for extraction tests without checked-in binaries."""
    import fitz

    document = fitz.open()
    page = document.new_page()
    page.insert_text((72, 72), "1. What is RAG? [5 marks]\n\nQ2) Describe local embeddings.")
    content = document.tobytes()
    document.close()
    return content


def create_recorded_wav() -> bytes:
    """Build a short recorded-style WAV with voiced audio followed by silence."""
    import math
    import struct
    import wave
    from io import BytesIO

    rate = 16000
    samples = [
        int(8000 * math.sin(2 * math.pi * 440 * index / rate)) if index < rate // 4 else 0
        for index in range(rate)
    ]
    audio = BytesIO()
    with wave.open(audio, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(struct.pack(f"<{len(samples)}h", *samples))
    return audio.getvalue()
