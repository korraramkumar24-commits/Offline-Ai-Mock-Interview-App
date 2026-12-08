"""Typed HTTP API payloads."""

from pydantic import BaseModel, Field


class UploadAccepted(BaseModel):
    """Upload acknowledgement returned before PDF processing starts."""

    document_id: str
    status: str


class QuestionResponse(BaseModel):
    """Question extracted from a PDF."""

    id: str
    number: str | None
    text: str
    page: int
    marks_if_present: str | None


class AnswerRequest(BaseModel):
    """Answer selection and streaming preference."""

    question_ids: list[str] | None = None
    stream: bool = False


class AskRequest(BaseModel):
    """Free-form question about a document."""

    question: str = Field(min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    """Chat message and optional session id."""

    message: str = Field(min_length=1, max_length=8000)
    session_id: str = Field(min_length=1, max_length=128)
    document_id: str | None = None


class VoiceConfig(BaseModel):
    """Optional document grounding for one WebSocket session."""

    document_id: str | None = None
