"""SSE chat and per-session conversation-memory tests."""

import json


def test_chat_streams_tokens_and_retains_session_history(client):
    first = client.post(
        "/api/chat",
        json={"session_id": "chat-session", "message": "What is offline RAG?"},
    )
    assert first.status_code == 200
    assert first.headers["content-type"].startswith("text/event-stream")
    assert "event: token" in first.text
    assert "A local " in first.text
    assert "event: done" in first.text

    second = client.post(
        "/api/chat",
        json={"session_id": "chat-session", "message": "Repeat your answer"},
    )
    assert second.status_code == 200
    prompts = client.app.state.services.llm.prompts
    assert len(prompts) == 2
    assert "What is offline RAG?" in prompts[1]
    assert "A local voice reply." in prompts[1]


def test_offline_startup_guard_rejects_network_clients(tmp_path):
    from app.services.network_guard import assert_no_outbound_network_code
    import pytest

    (tmp_path / "unsafe.py").write_text("import requests\n", encoding="utf-8")
    with pytest.raises(RuntimeError, match="Outbound network client"):
        assert_no_outbound_network_code(tmp_path)
