"""Piper subprocess wrapper for incremental local raw-PCM synthesis."""

import asyncio
import json
import shutil
from collections.abc import AsyncIterator
from pathlib import Path

from app.config import Settings


class TTSService:
    """Stream sentence audio from the configured local Piper voice."""

    def __init__(self, settings: Settings, sample_rate: int) -> None:
        self.settings = settings
        self.sample_rate = sample_rate

    @classmethod
    def load(cls, settings: Settings) -> "TTSService":
        """Validate local voice files and discover the Piper executable."""
        if not settings.piper_model_path.is_file():
            raise FileNotFoundError(f"Local Piper voice is missing: {settings.piper_model_path}")
        if not settings.piper_config_path.is_file():
            raise FileNotFoundError(f"Local Piper voice config is missing: {settings.piper_config_path}")
        binary = shutil.which(settings.piper_binary)
        if binary is None and not Path(settings.piper_binary).is_file():
            raise FileNotFoundError(f"Piper executable is not available: {settings.piper_binary}")
        settings.piper_binary = binary or settings.piper_binary
        voice_config = json.loads(settings.piper_config_path.read_text(encoding="utf-8"))
        sample_rate = int(voice_config.get("audio", {}).get("sample_rate", settings.tts_sample_rate))
        return cls(settings, sample_rate)

    async def synthesize(self, sentence: str) -> AsyncIterator[bytes]:
        """Yield raw 16-bit mono PCM chunks from a local Piper process."""
        process = await asyncio.create_subprocess_exec(
            self.settings.piper_binary,
            "--model",
            str(self.settings.piper_model_path),
            "--config",
            str(self.settings.piper_config_path),
            "--output-raw",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        if process.stdin is None or process.stdout is None:
            process.kill()
            raise RuntimeError("Piper audio pipes could not be opened")
        process.stdin.write(sentence.encode("utf-8") + b"\n")
        await process.stdin.drain()
        process.stdin.close()
        try:
            while chunk := await process.stdout.read(4096):
                yield chunk
            stderr = await process.stderr.read() if process.stderr else b""
            code = await process.wait()
            if code != 0:
                raise RuntimeError(f"Piper exited with status {code}: {stderr.decode(errors='replace')[-500:]}")
        except asyncio.CancelledError:
            process.kill()
            await process.wait()
            raise
