"""PDF validation, text extraction, question detection and document persistence."""

import json
import logging
import re
import uuid
from collections import Counter
from pathlib import Path
from typing import Any

import fitz
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings
from app.models.document import Answer, Document, Question
from app.services.llm_service import QUESTIONS_SCHEMA
from app.services.rag_service import RAGService

logger = logging.getLogger(__name__)

QUESTION_START = re.compile(
    r"^\s*(?:(?:question\s*)?q?\s*(\d{1,3})[.)]|(\([a-z]\))|(\d{1,3}[.)]))\s*(.*)$",
    re.IGNORECASE,
)
MARKS = re.compile(r"\[\s*(\d{1,3})\s*marks?\s*\]|\(\s*(\d{1,3})\s*marks?\s*\)", re.I)


class PDFService:
    """Coordinate PDF processing while keeping all paths inside configured storage."""

    def __init__(
        self,
        settings: Settings,
        sessions: sessionmaker[Session],
        rag: RAGService,
        llm: Any,
    ) -> None:
        self.settings = settings
        self.sessions = sessions
        self.rag = rag
        self.llm = llm

    def process(self, document_id: str) -> None:
        """Extract, index and persist one pending document, recording failures."""
        with self.sessions() as session:
            document = session.get(Document, document_id)
            if document is None:
                return
            document.status = "processing"
            session.commit()
            stored_name = document.stored_name
        path = self.settings.upload_dir / stored_name
        try:
            pages = self.extract_pages(path)
            questions = self.extract_questions(pages)
            self.rag.build_index(document_id, pages)
            with self.sessions() as session:
                document = session.get(Document, document_id)
                if document is None:
                    return
                document.questions = [
                    Question(
                        id=str(uuid.uuid4()),
                        position=position,
                        number=item["number"],
                        text=item["text"],
                        page=item["page"],
                        marks_if_present=item["marks_if_present"],
                    )
                    for position, item in enumerate(questions)
                ]
                document.status = "done"
                document.error_message = None
                session.commit()
        except Exception:
            logger.exception("PDF processing failed for document %s", document_id)
            with self.sessions() as session:
                document = session.get(Document, document_id)
                if document is not None:
                    document.status = "failed"
                    document.error_message = "PDF processing failed. Check the server log for details."
                    session.commit()
            return

    def extract_pages(self, path: Path) -> list[tuple[int, str]]:
        """Extract text page-by-page, OCRing scanned or nearly empty pages."""
        pages: list[tuple[int, str]] = []
        with fitz.open(path) as pdf:
            if len(pdf) > self.settings.max_pdf_pages:
                raise ValueError(f"PDF exceeds the configured {self.settings.max_pdf_pages}-page limit")
            for index, page in enumerate(pdf):
                text = page.get_text("text")
                if len(text.strip()) < self.settings.ocr_min_chars:
                    text = self._ocr_page(path, index + 1)
                pages.append((index + 1, text))
        return clean_pages(pages)

    def _ocr_page(self, path: Path, page_number: int) -> str:
        """Render and OCR one page without retaining a full-document image."""
        from pdf2image import convert_from_path
        import pytesseract

        images = convert_from_path(
            str(path),
            first_page=page_number,
            last_page=page_number,
            thread_count=1,
        )
        if not images:
            return ""
        try:
            return pytesseract.image_to_string(images[0], lang=self.settings.ocr_language)
        finally:
            images[0].close()

    def extract_questions(self, pages: list[tuple[int, str]]) -> list[dict[str, Any]]:
        """Detect question candidates, then confirm and split them with the local LLM."""
        candidates = detect_question_candidates(pages)
        if not candidates:
            return []
        prompt = (
            "Confirm which candidates are actual questions and split multi-part questions "
            "into separate entries. Keep the original page and marks, do not invent questions. "
            "Return JSON matching the required schema.\n\n"
            f"Candidates:\n{json.dumps(candidates, ensure_ascii=False)}"
        )
        try:
            parsed = self.llm.generate_json(prompt, QUESTIONS_SCHEMA)
            return validate_questions(parsed.get("questions"), len(pages))
        except (ValueError, KeyError, TypeError):
            logger.warning("Question confirmation failed; retaining regex-detected candidates")
            return validate_questions(candidates, len(pages))

    def questions(self, document_id: str) -> list[Question]:
        """Read questions for a completed document."""
        with self.sessions() as session:
            return list(
                session.scalars(
                    select(Question)
                    .where(Question.document_id == document_id)
                    .order_by(Question.position)
                )
            )

    def answer(self, question_id: str) -> dict[str, Any]:
        """Generate one answer with retrieved context and persist its provenance."""
        with self.sessions() as session:
            question = session.get(Question, question_id)
            if question is None:
                raise LookupError("Question was not found")
            document_id = question.document_id
            question_text = question.text
        chunks = self.rag.retrieve(document_id, question_text)
        response = self.llm.generate_json(
            self.rag.answer_prompt(question_text, chunks),
            {
                "type": "object",
                "properties": {
                    "answer": {"type": "string"},
                    "source": {"type": "string", "enum": ["document", "general_knowledge"]},
                },
                "required": ["answer", "source"],
                "additionalProperties": False,
            },
        )
        text = str(response["answer"]).strip()
        source = str(response["source"])
        if not text or source not in {"document", "general_knowledge"}:
            raise ValueError("Local model returned an invalid answer")
        if not chunks:
            source = "general_knowledge"
        page_references = sorted(
            {int(chunk["page"]) for chunk in chunks}
        ) if source == "document" else []
        with self.sessions() as session:
            saved = Answer(
                id=str(uuid.uuid4()),
                question_id=question_id,
                text=text,
                source=source,
                page_references=page_references,
            )
            session.add(saved)
            session.commit()
        return {
            "question_id": question_id,
            "answer": text,
            "source": source,
            "page_references": page_references,
        }

    def ask(self, document_id: str, question: str) -> dict[str, Any]:
        """Answer a free-form question using the document's local vector index."""
        chunks = self.rag.retrieve(document_id, question)
        response = self.llm.generate_json(
            self.rag.answer_prompt(question, chunks),
            {
                "type": "object",
                "properties": {
                    "answer": {"type": "string"},
                    "source": {"type": "string", "enum": ["document", "general_knowledge"]},
                },
                "required": ["answer", "source"],
                "additionalProperties": False,
            },
        )
        text = str(response["answer"]).strip()
        source = response["source"]
        if not text or source not in {"document", "general_knowledge"}:
            raise ValueError("Local model returned an invalid answer")
        if not chunks:
            source = "general_knowledge"
        refs = sorted({int(chunk["page"]) for chunk in chunks}) if source == "document" else []
        return {"answer": text, "source": source, "page_references": refs}


def clean_pages(pages: list[tuple[int, str]]) -> list[tuple[int, str]]:
    """Remove repeated page furniture, page-only counters and wrapped hyphenation."""
    normalized = [(number, text.replace("\r\n", "\n").replace("\r", "\n")) for number, text in pages]
    lines_by_page = [text.splitlines() for _, text in normalized]
    candidates: list[str] = []
    for lines in lines_by_page:
        page_furniture = {
            re.sub(r"\s+", " ", line).casefold()
            for line in (lines[:3] + lines[-3:])
            if line.strip()
        }
        candidates.extend(page_furniture)
    counts = Counter(candidates)
    threshold = max(2, (len(pages) + 1) // 2)
    repeated = {line for line, count in counts.items() if count >= threshold}
    cleaned: list[tuple[int, str]] = []
    for number, text in normalized:
        lines = []
        for line in text.splitlines():
            normalized_line = re.sub(r"\s+", " ", line).strip()
            if not normalized_line or normalized_line.casefold() in repeated:
                if not normalized_line:
                    lines.append("")
                continue
            if re.fullmatch(r"(?:page\s*)?\d+(?:\s*(?:of|/)\s*\d+)?", normalized_line, re.I):
                continue
            lines.append(line.rstrip())
        content = "\n".join(lines)
        content = re.sub(r"(?<=\w)-\s*\n\s*(?=\w)", "", content)
        cleaned.append((number, content.strip()))
    return cleaned


def detect_question_candidates(pages: list[tuple[int, str]]) -> list[dict[str, Any]]:
    """Find numbered and question-mark-terminated question blocks."""
    found: list[dict[str, Any]] = []
    for page_number, text in pages:
        current: dict[str, Any] | None = None
        for raw in text.splitlines():
            line = raw.strip()
            if not line:
                if current is not None and current["text"].strip():
                    found.append(current)
                    current = None
                continue
            match = QUESTION_START.match(line)
            if match:
                if current is not None:
                    found.append(current)
                number = match.group(1) or match.group(2) or match.group(3)
                content = match.group(4).strip()
                current = _candidate(number, content, page_number)
            elif current is not None and not current["text"].rstrip().endswith("?"):
                current["text"] = f"{current['text']} {line}".strip()
            elif line.endswith("?"):
                found.append(_candidate(None, line, page_number))
                current = None
            elif current is not None:
                found.append(current)
                current = None
        if current is not None:
            found.append(current)
    unique: dict[tuple[int, str], dict[str, Any]] = {}
    for item in found:
        text = item["text"].strip()
        if text:
            unique[(item["page"], text.casefold())] = {**item, "text": text}
    return list(unique.values())


def _candidate(number: str | None, text: str, page: int) -> dict[str, Any]:
    marks_match = MARKS.search(text)
    marks = next((value for value in marks_match.groups() if value), None) if marks_match else None
    if marks_match:
        text = MARKS.sub("", text).strip()
    return {"number": number, "text": text, "page": page, "marks_if_present": marks}


def validate_questions(value: Any, page_count: int) -> list[dict[str, Any]]:
    """Validate model-generated question JSON before saving it."""
    if not isinstance(value, list):
        raise ValueError("Questions must be an array")
    questions: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        page = item.get("page")
        if (
            not isinstance(text, str)
            or not text.strip()
            or not isinstance(page, int)
            or isinstance(page, bool)
            or not 1 <= page <= page_count
        ):
            continue
        number = item.get("number")
        marks = item.get("marks_if_present")
        questions.append(
            {
                "number": str(number) if number is not None else None,
                "text": text.strip()[:4000],
                "page": page,
                "marks_if_present": str(marks)[:32] if marks is not None else None,
            }
        )
    return questions
