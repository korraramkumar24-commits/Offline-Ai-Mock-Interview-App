"""Typed references to the singletons initialized during FastAPI lifespan."""

from dataclasses import dataclass
from typing import Any

from app.services.llm_service import LLMService
from app.services.pdf_service import PDFService
from app.services.rag_service import RAGService
from app.services.stt_service import STTService
from app.services.tts_service import TTSService
from app.services.vad_service import VADService


@dataclass
class Services:
    """Heavy model-backed services loaded once per application process."""

    llm: LLMService
    rag: RAGService
    pdf: PDFService
    stt: STTService
    tts: TTSService
    vad: VADService


def load_services(settings: Any, sessions: Any) -> Services:
    """Load each local model once; report the missing local dependency directly."""
    llm = LLMService.load(settings)
    rag = RAGService.load(settings)
    stt = STTService.load(settings)
    tts = TTSService.load(settings)
    vad = VADService.load(settings)
    return Services(
        llm=llm,
        rag=rag,
        pdf=PDFService(settings, sessions, rag, llm),
        stt=stt,
        tts=tts,
        vad=vad,
    )
