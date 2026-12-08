"""FAISS persistence and page-aware retrieval tests."""

from pathlib import Path

from app.config import Settings
from app.services.rag_service import RAGService


class FakeEncoder:
    def encode(self, texts, **kwargs):
        import numpy as np

        vectors = []
        for text in texts:
            lowered = text.lower()
            vectors.append([
                float("rag" in lowered or "retrieval" in lowered),
                float("embeddings" in lowered or "vectors" in lowered),
            ])
        return np.asarray(vectors, dtype="float32")


def test_rag_index_persists_and_returns_relevant_page(tmp_path: Path):
    settings = Settings(
        model_dir=tmp_path / "models",
        llm_model_path=tmp_path / "models" / "llm.gguf",
        embedding_model_path=tmp_path / "models" / "embed",
        whisper_model_path=tmp_path / "models" / "whisper",
        piper_model_path=tmp_path / "models" / "voice.onnx",
        piper_config_path=tmp_path / "models" / "voice.onnx.json",
        database_path=tmp_path / "db.sqlite3",
        upload_dir=tmp_path / "uploads",
        index_dir=tmp_path / "index",
        chunk_words=5,
        chunk_overlap_words=1,
    )
    rag = RAGService(FakeEncoder(), settings)
    rag.build_index(
        "document-id",
        [
            (2, "Unrelated cooking instructions describe boiling water for pasta."),
            (7, "RAG retrieval searches relevant passages. Embeddings represent text as vectors."),
        ],
    )

    results = rag.retrieve("document-id", "How does RAG retrieval work?")
    assert results
    assert results[0]["page"] == 7
    assert "RAG" in results[0]["text"]
    prompt = rag.answer_prompt("What is RAG?", results)
    assert "[Page 7]" in prompt
    assert "general_knowledge" in prompt
