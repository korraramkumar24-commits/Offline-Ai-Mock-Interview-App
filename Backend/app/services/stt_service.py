"""Local faster-whisper transcription from 16 kHz PCM."""

import io
import threading
import wave
from typing import Any

from app.config import Settings


class STTService:
    """Transcribe short audio utterances with a preloaded local Whisper model."""

    def __init__(self, model: Any) -> None:
        self.model = model
        self.sample_rate = 16000
        self._lock = threading.Lock()

    @classmethod
    def load(cls, settings: Settings) -> "STTService":
        """Load a faster-whisper model from disk without looking online."""
        if not settings.whisper_model_path.is_dir():
            raise FileNotFoundError(f"Local Whisper model directory is missing: {settings.whisper_model_path}")
        from faster_whisper import WhisperModel

        model = WhisperModel(
            str(settings.whisper_model_path),
            device=settings.stt_device,
            compute_type=settings.stt_compute_type,
            local_files_only=True,
        )
        return cls(model)

    def transcribe_pcm(self, pcm: bytes, sample_rate: int = 16000) -> str:
        """Transcribe signed 16-bit mono PCM held in memory."""
        if not pcm or len(pcm) % 2:
            raise ValueError("Audio must contain complete 16-bit PCM samples")
        audio = io.BytesIO()
        with wave.open(audio, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(sample_rate)
            wav.writeframes(pcm)
        audio.seek(0)
        with self._lock:
            segments, _ = self.model.transcribe(
                audio,
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
            )
            text = " ".join(segment.text.strip() for segment in segments).strip()
        return text
