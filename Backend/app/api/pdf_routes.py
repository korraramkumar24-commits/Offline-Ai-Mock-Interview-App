"""Upload and question-answer routes for local PDF documents."""

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from app.models.document import Document, Question
from app.schemas.api import AnswerRequest, AskRequest, QuestionResponse, UploadAccepted

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/pdf", tags=["pdf"])
PDF_MIME = "application/pdf"
PDF_MAGIC = b"%PDF-"


def _uuid(value: str) -> str:
    try:
        return str(uuid.UUID(value))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Document or question was not found") from exc


def _document(request: Request, document_id: str) -> Document:
    with request.app.state.db.sessions() as session:
        document = session.get(Document, _uuid(document_id))
        if document is None:
            raise HTTPException(status_code=404, detail="Document was not found")
        session.expunge(document)
        return document


@router.post("/upload", response_model=UploadAccepted, status_code=202)
async def upload_pdf(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile,
) -> UploadAccepted:
    """Validate a bounded PDF upload and enqueue local processing."""
    settings = request.app.state.settings
    if file.content_type != PDF_MIME:
        raise HTTPException(status_code=415, detail="Upload must use the application/pdf MIME type")
    document_id = str(uuid.uuid4())
    stored_name = f"{document_id}.pdf"
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    target = settings.upload_dir / stored_name
    temporary = target.with_suffix(".tmp")
    total = 0
    prefix = b""
    try:
        with temporary.open("xb") as output:
            while chunk := await file.read(64 * 1024):
                total += len(chunk)
                if total > settings.max_upload_bytes:
                    raise HTTPException(status_code=413, detail="PDF exceeds the configured upload limit")
                if len(prefix) < len(PDF_MAGIC):
                    prefix += chunk[: len(PDF_MAGIC) - len(prefix)]
                output.write(chunk)
        if prefix != PDF_MAGIC:
            raise HTTPException(status_code=415, detail="Uploaded file does not have a PDF signature")
        temporary.replace(target)
    except Exception:
        temporary.unlink(missing_ok=True)
        target.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    original_name = Path((file.filename or "document.pdf").replace("\\", "/")).name[:255]
    try:
        with request.app.state.db.sessions() as session:
            session.add(
                Document(
                    id=document_id,
                    filename=original_name,
                    stored_name=stored_name,
                    status="pending",
                )
            )
            session.commit()
    except Exception:
        target.unlink(missing_ok=True)
        raise
    background_tasks.add_task(request.app.state.services.pdf.process, document_id)
    return UploadAccepted(document_id=document_id, status="pending")


@router.get("/{document_id}/status")
def document_status(request: Request, document_id: str) -> dict[str, str | None]:
    """Return one of pending, processing, done or failed."""
    document = _document(request, document_id)
    return {"document_id": document.id, "status": document.status, "error": document.error_message}


@router.get("/{document_id}/questions", response_model=list[QuestionResponse])
def document_questions(request: Request, document_id: str) -> list[QuestionResponse]:
    """List extracted questions for a completed document."""
    document = _document(request, document_id)
    if document.status == "failed":
        raise HTTPException(status_code=422, detail=document.error_message or "PDF processing failed")
    if document.status != "done":
        raise HTTPException(status_code=409, detail="PDF processing is not complete")
    with request.app.state.db.sessions() as session:
        questions = session.scalars(
            select(Question)
            .where(Question.document_id == document.id)
            .order_by(Question.position)
        )
        return [
            QuestionResponse(
                id=item.id,
                number=item.number,
                text=item.text,
                page=item.page,
                marks_if_present=item.marks_if_present,
            )
            for item in questions
        ]


@router.post("/{document_id}/answer", response_model=None)
async def answer_questions(
    request: Request,
    document_id: str,
    body: AnswerRequest,
) -> dict[str, object] | StreamingResponse:
    """Answer all detected questions, or the requested subset, with optional SSE."""
    document = _document(request, document_id)
    if document.status != "done":
        raise HTTPException(status_code=409, detail="PDF processing is not complete")
    with request.app.state.db.sessions() as session:
        statement = select(Question).where(Question.document_id == document.id)
        if body.question_ids is not None:
            ids = [_uuid(value) for value in body.question_ids]
            statement = statement.where(Question.id.in_(ids))
        questions = list(session.scalars(statement.order_by(Question.position)))
    if body.question_ids is not None and len(questions) != len(set(body.question_ids)):
        raise HTTPException(status_code=404, detail="One or more questions were not found")

    async def results() -> AsyncIterator[str]:
        for question in questions:
            try:
                answer = await asyncio.to_thread(request.app.state.services.pdf.answer, question.id)
                yield f"event: answer\ndata: {json.dumps(answer, ensure_ascii=False)}\n\n"
            except Exception:
                logger.exception("Answer generation failed for question %s", question.id)
                yield (
                    "event: error\ndata: "
                    + json.dumps({"question_id": question.id, "message": "Answer generation failed"})
                    + "\n\n"
                )
        yield "event: done\ndata: {}\n\n"

    if body.stream:
        return StreamingResponse(results(), media_type="text/event-stream")
    answers = []
    for question in questions:
        try:
            answers.append(await asyncio.to_thread(request.app.state.services.pdf.answer, question.id))
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Answer generation failed for question %s", question.id)
            raise HTTPException(status_code=503, detail="Local answer generation failed") from exc
    return {"document_id": document.id, "answers": answers}


@router.post("/{document_id}/ask")
async def ask_document(request: Request, document_id: str, body: AskRequest) -> dict[str, object]:
    """Answer a free-form question using retrieved local document chunks."""
    document = _document(request, document_id)
    if document.status != "done":
        raise HTTPException(status_code=409, detail="PDF processing is not complete")
    try:
        answer = await asyncio.to_thread(request.app.state.services.pdf.ask, document.id, body.question)
        return {"document_id": document.id, **answer}
    except Exception as exc:
        logger.exception("Document question answering failed for document %s", document.id)
        raise HTTPException(status_code=503, detail="Local document answering failed") from exc
