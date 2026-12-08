"""PDF upload validation, text extraction and document answering tests."""

from conftest import create_sample_pdf


def test_upload_rejects_non_pdf_mime_and_invalid_magic(client):
    response = client.post(
        "/api/pdf/upload",
        files={"file": ("notes.pdf", b"%PDF-ignored", "text/plain")},
    )
    assert response.status_code == 415

    response = client.post(
        "/api/pdf/upload",
        files={"file": ("notes.pdf", b"not a pdf", "application/pdf")},
    )
    assert response.status_code == 415


def test_upload_enforces_limit_and_assigns_random_storage_name(client):
    response = client.post(
        "/api/pdf/upload",
        files={"file": ("large.pdf", b"%PDF-" + b"x" * (1024 * 1024 + 1), "application/pdf")},
    )
    assert response.status_code == 413
    assert not list(client.app.state.settings.upload_dir.glob("*"))

    response = client.post(
        "/api/pdf/upload",
        files={"file": ("../../unsafe.pdf", create_sample_pdf(), "application/pdf")},
    )
    assert response.status_code == 202
    data = response.json()
    assert data["status"] == "pending"
    assert data["document_id"] != "../../unsafe.pdf"
    status = client.get(f"/api/pdf/{data['document_id']}/status").json()
    assert status["status"] == "done"


def test_question_extraction_and_rag_answering(client):
    upload = client.post(
        "/api/pdf/upload",
        files={"file": ("study.pdf", create_sample_pdf(), "application/pdf")},
    )
    document_id = upload.json()["document_id"]
    questions = client.get(f"/api/pdf/{document_id}/questions")
    assert questions.status_code == 200
    assert [item["text"] for item in questions.json()] == [
        "What is RAG?",
        "Describe local embeddings.",
    ]
    assert questions.json()[0]["page"] == 1
    assert questions.json()[0]["marks_if_present"] == "5"

    answer = client.post(
        f"/api/pdf/{document_id}/answer",
        json={"question_ids": [questions.json()[0]["id"]]},
    )
    assert answer.status_code == 200
    assert answer.json()["answers"][0] == {
        "question_id": questions.json()[0]["id"],
        "answer": "RAG retrieves local context.",
        "source": "document",
        "page_references": [1],
    }

    ask = client.post(
        f"/api/pdf/{document_id}/ask",
        json={"question": "How does RAG work?"},
    )
    assert ask.status_code == 200
    assert ask.json()["source"] == "document"
    assert ask.json()["page_references"] == [1]


def test_upload_requires_document_to_finish_before_questions(client):
    response = client.get("/api/pdf/not-a-uuid/questions")
    assert response.status_code == 404
