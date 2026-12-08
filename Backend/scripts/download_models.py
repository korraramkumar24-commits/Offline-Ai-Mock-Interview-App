"""One-time, online model downloader. The runtime never imports this module."""

import argparse
from pathlib import Path

from huggingface_hub import hf_hub_download, snapshot_download

BACKEND_ROOT = Path(__file__).resolve().parents[1]
MODEL_ROOT = BACKEND_ROOT / "models"


def main() -> None:
    """Fetch the four configured model families into Backend/models."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--llm-repo", default="bartowski/Qwen2.5-3B-Instruct-GGUF")
    parser.add_argument("--llm-file", default="Qwen2.5-3B-Instruct-Q4_K_M.gguf")
    parser.add_argument("--whisper-repo", default="Systran/faster-whisper-small")
    parser.add_argument("--embedding-repo", default="sentence-transformers/all-MiniLM-L6-v2")
    parser.add_argument("--piper-repo", default="rhasspy/piper-voices")
    parser.add_argument(
        "--piper-voice-prefix",
        default="en/en_US/lessac/medium/en_US-lessac-medium",
    )
    args = parser.parse_args()
    MODEL_ROOT.mkdir(parents=True, exist_ok=True)

    llm_file = hf_hub_download(
        repo_id=args.llm_repo,
        filename=args.llm_file,
        local_dir=MODEL_ROOT,
        local_dir_use_symlinks=False,
    )
    llm_target = MODEL_ROOT / "assistant.gguf"
    if Path(llm_file) != llm_target:
        Path(llm_file).replace(llm_target)

    whisper_path = MODEL_ROOT / "whisper-small"
    snapshot_download(repo_id=args.whisper_repo, local_dir=whisper_path)
    embedding_path = MODEL_ROOT / "embeddings"
    snapshot_download(repo_id=args.embedding_repo, local_dir=embedding_path)

    voice_prefix = args.piper_voice_prefix
    for extension in (".onnx", ".onnx.json"):
        filename = f"{voice_prefix}{extension}"
        downloaded = hf_hub_download(
            repo_id=args.piper_repo,
            filename=filename,
            local_dir=MODEL_ROOT,
            local_dir_use_symlinks=False,
        )
        destination = MODEL_ROOT / f"en_US-lessac-medium{extension}"
        if Path(downloaded) != destination:
            Path(downloaded).replace(destination)

    for path in (llm_target, whisper_path, embedding_path,
                 MODEL_ROOT / "en_US-lessac-medium.onnx",
                 MODEL_ROOT / "en_US-lessac-medium.onnx.json"):
        print(path.resolve())


if __name__ == "__main__":
    main()
