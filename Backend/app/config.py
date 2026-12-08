"""Environment-backed configuration for the offline service."""

from functools import lru_cache
from pathlib import Path

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    """Runtime settings. Model paths must point to already-downloaded local files."""

    model_config = SettingsConfigDict(
        env_file=BACKEND_ROOT / ".env",
        env_file_encoding="utf-8",
        env_prefix="PYTHON_",
        extra="ignore",
        env_ignore_empty=True,
    )

    app_name: str = "Offline Study Assistant"
    log_level: str = "INFO"
    host: str = "127.0.0.1"
    port: int = Field(default=8788, ge=1, le=65535)
    cors_origins: list[str] = Field(default_factory=lambda: ["http://127.0.0.1:5173"])
    rate_limit_per_minute: int = Field(default=120, gt=0)

    model_dir: Path = BACKEND_ROOT / "models"
    llm_model_path: Path = BACKEND_ROOT / "models" / "assistant.gguf"
    embedding_model_path: Path = BACKEND_ROOT / "models" / "embeddings"
    whisper_model_path: Path = BACKEND_ROOT / "models" / "whisper-small"
    piper_model_path: Path = BACKEND_ROOT / "models" / "en_US-lessac-medium.onnx"
    piper_config_path: Path = BACKEND_ROOT / "models" / "en_US-lessac-medium.onnx.json"
    piper_binary: str = "piper"

    database_path: Path = BACKEND_ROOT / "storage" / "index" / "documents.sqlite3"
    upload_dir: Path = BACKEND_ROOT / "storage" / "uploads"
    index_dir: Path = BACKEND_ROOT / "storage" / "index" / "faiss"

    llm_context_size: int = 4096
    llm_gpu_layers: int = 0
    llm_temperature: float = 0.2
    llm_max_tokens: int = 768
    chat_history_turns: int = 8
    chat_context_chars: int = 12000
    chat_max_sessions: int = 1000
    max_upload_bytes: int = Field(default=25 * 1024 * 1024, gt=0)
    max_pdf_pages: int = Field(default=250, gt=0)
    ocr_min_chars: int = 30
    ocr_language: str = "eng"
    chunk_words: int = 400
    chunk_overlap_words: int = 64
    rag_top_k: int = 4
    rag_min_similarity: float = 0.2
    stt_device: str = "cpu"
    stt_compute_type: str = "int8"
    vad_threshold: float = 0.5
    vad_silence_ms: int = 700
    vad_preroll_ms: int = 200
    voice_sample_rate: int = 16000
    voice_frame_ms: int = 20
    vad_frame_ms: int = 32
    max_voice_frame_bytes: int = 16000
    partial_transcript_interval_seconds: float = 0.75
    tts_sample_rate: int = 22050

    system_prompt: str = (
        "You are a concise, helpful offline study and interview assistant. "
        "Use supplied document context when available, and do not claim a document "
        "supports facts that are not present in the context."
    )

    @property
    def database_url(self) -> str:
        """Return a SQLite URL for the configured local database."""
        return f"sqlite:///{self.database_path.as_posix()}"

    def validate_local_paths(self) -> None:
        """Ensure model paths cannot escape the configured local model directory."""
        if self.host not in {"127.0.0.1", "localhost", "::1"}:
            raise ValueError("PYTHON_HOST must be a loopback address for offline use")
        root = self.model_dir.resolve()
        for path in (
            self.llm_model_path,
            self.embedding_model_path,
            self.whisper_model_path,
            self.piper_model_path,
            self.piper_config_path,
        ):
            try:
                path.resolve().relative_to(root)
            except ValueError as exc:
                raise ValueError(f"Configured model path must remain under {root}: {path}") from exc

    @model_validator(mode="after")
    def validate_chunk_sizes(self) -> "Settings":
        if self.chunk_overlap_words >= self.chunk_words:
            raise ValueError("chunk_overlap_words must be smaller than chunk_words")
        return self


@lru_cache
def get_settings() -> Settings:
    """Return the process-wide settings object."""
    settings = Settings()
    settings.validate_local_paths()
    return settings
