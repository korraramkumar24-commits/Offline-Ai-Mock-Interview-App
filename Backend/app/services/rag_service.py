"""Local embedding, FAISS indexing and document-grounded answer generation."""

import json
import logging
import re
import threading
from pathlib import Path
from typing import Any

from app.config import Settings

logger = logging.getLogger(__name__)


class RAGService:
    """Build and query one persisted FAISS index per uploaded document."""

    def __init__(self, encoder: Any, settings: Settings) -> None:
        self.encoder = encoder
        self.settings = settings
        self._lock = threading.Lock()

    @classmethod
    def load(cls, settings: Settings) -> "RAGService":
        """Load the sentence-transformers model from the local directory only."""
        if not settings.embedding_model_path.is_dir():
            raise FileNotFoundError(
                f"Local embedding model directory is missing: {settings.embedding_model_path}"
            )
        from sentence_transformers import SentenceTransformer

        model = SentenceTransformer(
            str(settings.embedding_model_path),
            local_files_only=True,
            trust_remote_code=False,
        )
        return cls(model, settings)

    def build_index(self, document_id: str, pages: list[tuple[int, str]]) -> None:
        """Chunk page text, embed locally, and atomically persist its FAISS index."""
        import faiss
        import numpy as np

        chunks = self._chunks(pages)
        if not chunks:
            raise ValueError("No readable PDF text was available to index")
        with self._lock:
            embeddings = self.encoder.encode(
                [chunk["text"] for chunk in chunks],
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
        matrix = np.asarray(embeddings, dtype="float32")
        index = faiss.IndexFlatIP(matrix.shape[1])
        index.add(matrix)
        self.settings.index_dir.mkdir(parents=True, exist_ok=True)
        target = self._index_path(document_id)
        temporary = target.with_suffix(".tmp")
        faiss.write_index(index, str(temporary))
        temporary.replace(target)
        metadata_target = self._metadata_path(document_id)
        metadata_tmp = metadata_target.with_suffix(".tmp")
        metadata_tmp.write_text(json.dumps(chunks), encoding="utf-8")
        metadata_tmp.replace(metadata_target)

    def retrieve(self, document_id: str, query: str, top_k: int | None = None) -> list[dict[str, Any]]:
        """Return the closest local chunks and their source page numbers."""
        import faiss
        import numpy as np

        index_path = self._index_path(document_id)
        metadata_path = self._metadata_path(document_id)
        if not index_path.is_file() or not metadata_path.is_file():
            raise FileNotFoundError("The document search index is not ready")
        index = faiss.read_index(str(index_path))
        chunks = json.loads(metadata_path.read_text(encoding="utf-8"))
        with self._lock:
            vector = self.encoder.encode(
                [query],
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
        scores, ids = index.search(np.asarray(vector, dtype="float32"), top_k or self.settings.rag_top_k)
        return [
            {**chunks[int(chunk_id)], "score": float(scores[0][position])}
            for position, chunk_id in enumerate(ids[0])
            if chunk_id >= 0 and float(scores[0][position]) >= self.settings.rag_min_similarity
        ]

    def _index_path(self, document_id: str) -> Path:
        return self.settings.index_dir / f"{document_id}.faiss"

    def _metadata_path(self, document_id: str) -> Path:
        return self.settings.index_dir / f"{document_id}.json"

    def _chunks(self, pages: list[tuple[int, str]]) -> list[dict[str, Any]]:
        chunks: list[dict[str, Any]] = []
        size = self.settings.chunk_words
        step = max(1, size - self.settings.chunk_overlap_words)
        for page_number, text in pages:
            words = text.split()
            for start in range(0, len(words), step):
                part = words[start : start + size]
                if part:
                    chunks.append({"page": page_number, "text": " ".join(part)})
        return chunks

    def answer_prompt(self, question: str, chunks: list[dict[str, Any]]) -> str:
        """Build a citation-aware answer prompt from retrieved passages."""
        context = "\n\n".join(
            f"[Page {chunk['page']}]\n{chunk['text']}" for chunk in chunks
        ) or "(No relevant document passages were found.)"
        return (
            f"{self.settings.system_prompt}\n\n"
            "Answer the question using the context when it contains the answer. "
            "If the answer is not supported by the context, use general knowledge and "
            'set source to "general_knowledge"; otherwise set source to "document". '
            'Return JSON with keys "answer" and "source".\n\n'
            f"Context:\n{context}\n\nQuestion: {question}"
        )
