"""WebSocket voice round-trip against the real streaming route and local fakes."""

import wave
from io import BytesIO

from conftest import create_recorded_wav


def test_voice_websocket_round_trip_from_recorded_wav(client):
    with client.websocket_connect("/ws/voice") as websocket:
        websocket.send_json({"type": "start"})
        assert websocket.receive_json()["event"] == "ready"

        with wave.open(BytesIO(create_recorded_wav()), "rb") as recorded:
            pcm = recorded.readframes(recorded.getnframes())
        frame_size = 320 * 2
        for offset in range(0, len(pcm), frame_size):
            websocket.send_bytes(pcm[offset : offset + frame_size])

        received_events = []
        received_audio = 0
        while "tts_end" not in received_events:
            message = websocket.receive()
            if message.get("text") is not None:
                event = __import__("json").loads(message["text"])
                received_events.append(event["event"])
                if event["event"] == "final_transcript":
                    assert event["text"] == "How does local RAG work?"
            elif message.get("bytes") is not None:
                received_audio += len(message["bytes"])

    assert "vad_start" in received_events
    assert "final_transcript" in received_events
    assert "llm_token" in received_events
    assert "tts_start" in received_events
    assert received_audio > 0
