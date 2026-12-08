"""Local Silero VAD wrapper for 32 ms, 16 kHz PCM frames."""

from typing import Any

from app.config import Settings


class VADService:
    """Run Silero VAD on complete 512-sample frames."""

    def __init__(self, model: Any, settings: Settings) -> None:
        self.model = model
        self.settings = settings
        import torch

        self._torch = torch

    @classmethod
    def load(cls, settings: Settings) -> "VADService":
        """Load the Silero model bundled with the installed package."""
        from silero_vad import load_silero_vad

        return cls(load_silero_vad(onnx=True), settings)

    def is_speech(self, frame: bytes) -> bool:
        """Return whether a 512-sample PCM frame contains speech."""
        if len(frame) != 512 * 2:
            raise ValueError("Silero VAD expects exactly 512 mono PCM samples")
        samples = self._torch.frombuffer(bytearray(frame), dtype=self._torch.int16)
        normalized = samples.to(self._torch.float32) / 32768.0
        confidence = self.model(normalized, self.settings.voice_sample_rate)
        return float(confidence.item()) >= self.settings.vad_threshold

    def reset(self) -> None:
        """Clear recurrent VAD state between utterances."""
        reset = getattr(self.model, "reset_states", None)
        if reset:
            reset()
