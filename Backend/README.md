# Offline AI Mock Interview Backend

## Python FastAPI local sidecar

The existing service in this folder is **Node.js/Express** (`server.js`, `/api/v1`).
The following Python service is an additive FastAPI sidecar on port `8788`; it does
not replace the Express API or the repository's existing interview gateway. It adds
offline PDF question answering, SSE chat and a streaming voice WebSocket. The Python
entry point is `run_python.py` and the ASGI app is `app.main:app`.

### Prepare models and dependencies

Use Python 3.10 or newer. Install dependencies and download models while connected,
then disconnect before starting the service:

```powershell
cd Backend
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python scripts\download_models.py
```

The Python 3.14 interpreter available during this implementation was used for API
tests, but native inference wheels/builds are hardware and Python-version dependent.
If llama.cpp or PyTorch does not provide a compatible wheel for your Python version,
use Python 3.11 or 3.12. To prepare an offline wheelhouse on the target OS and Python:

```powershell
python -m pip download --dest wheelhouse -r requirements.txt
python -m pip install --no-index --find-links wheelhouse -r requirements.txt
```

`scripts/download_models.py` is the online model-asset downloader for this Python
service. It stores a GGUF, faster-whisper model, Piper voice/config and embedding model
under `Backend/models/`. Runtime code sets `HF_HUB_OFFLINE=1` and
`TRANSFORMERS_OFFLINE=1`, uses local paths, and fails at startup with the missing
model's path. Model assets are not fetched at runtime. The downloader accepts
`--llm-repo`, `--llm-file`, `--whisper-repo`, `--embedding-repo`, `--piper-repo`
and `--piper-voice-prefix` overrides for approved model choices.

On Windows, install OCR tools only if scanned PDFs must be supported. Add both
executables to `PATH`:

```powershell
winget install --id UB-Mannheim.TesseractOCR -e
winget install --id oschwartz10612.Poppler -e
```

On Ubuntu/Debian use `sudo apt-get install tesseract-ocr poppler-utils`; on macOS use
`brew install tesseract poppler`. Piper is installed by `piper-tts`; no espeak-ng
service is called by the API. llama.cpp may need Visual Studio Build Tools with the
Desktop C++ workload on Windows (or `build-essential` and `cmake` on Linux).

Python-specific options use the `PYTHON_` prefix in the shared `.env` file; see the
new entries in `.env.example`. The prefix keeps the existing Express `PORT` and other
settings independent. Defaults bind FastAPI to loopback only. To run:

```powershell
python run_python.py
python -m pytest tests
```

For CPU-only inference, keep `PYTHON_LLM_GPU_LAYERS=0` and
`PYTHON_STT_DEVICE=cpu`, `PYTHON_STT_COMPUTE_TYPE=int8`. Set `PYTHON_LLM_GPU_LAYERS`
to a supported offload count only when llama.cpp was built with the relevant GPU
backend. `PYTHON_CORS_ORIGINS` is a JSON list, e.g.
`["http://127.0.0.1:5173"]`.

### Python API examples

Upload a PDF (multipart field name `file`); the response is accepted immediately and
background processing updates its status:

```powershell
curl.exe -F "file=@question-set.pdf;type=application/pdf" http://127.0.0.1:8788/api/pdf/upload
curl.exe http://127.0.0.1:8788/api/pdf/<document-id>/status
curl.exe http://127.0.0.1:8788/api/pdf/<document-id>/questions
curl.exe -H "Content-Type: application/json" -d "{\"question\":\"Explain the key idea\"}" http://127.0.0.1:8788/api/pdf/<document-id>/ask
curl.exe -H "Content-Type: application/json" -d "{\"stream\":true}" -N http://127.0.0.1:8788/api/pdf/<document-id>/answer
```

Chat streams server-sent events. Supply a client-generated `session_id` to keep
conversation memory between requests; set `document_id` to ground the chat in a PDF:

```powershell
curl.exe -N -H "Content-Type: application/json" -d "{\"session_id\":\"demo\",\"message\":\"Summarize this document\",\"document_id\":\"<document-id>\"}" http://127.0.0.1:8788/api/chat
```

Open `http://127.0.0.1:8788/static/voice_test.html` from the local service, allow
microphone access, and click **Start microphone**. The client sends mono 16 kHz,
signed 16-bit PCM in 20 ms frames. WebSocket JSON controls are `start`, `config`
(`document_id` optional), `stop` and `interrupt`. Server JSON events include VAD,
partial/final transcripts, streamed LLM tokens and TTS start/end; TTS audio arrives as
binary mono `pcm_s16le` at the sample rate announced in `tts_start`.

The automated voice round-trip uses generated recorded-WAV input and fake local model
objects. No real model files are present in the checkout, so end-to-end inference
latency has **not** been benchmarked on this machine. Startup logs report STT,
first-token, first-audio and total turn times once local models are installed. For
lower CPU latency, use a 1.5B–3B instruct GGUF quantized to Q4, reduce `PYTHON_LLM_CONTEXT_SIZE`
and output tokens, and keep Whisper at `small`/`int8`; a compatible GPU build with
measured layer offload can reduce first-token and transcription time.

This is a local-only Node.js/Express backend. It uses local MongoDB, an Ollama-compatible local LLM endpoint, local speech engines, local compiler executables, and on-disk files. Runtime source contains no external API integrations. Configuration rejects non-loopback hosts for MongoDB, the model endpoint, the bind address, and the allowed origin.

The existing TalkReady interview screen calls the lightweight gateway contract at `/api/interview/start` and `/api/interview/answer`, served from `runner-gateway/`. To start the backend that matches that app contract, run `npm run start:backend` from the repository root. This `Backend/` service exposes the separate versioned `/api/v1` API and is not a drop-in replacement for the gateway.

## Folder structure

```text
Backend/
  server.js
  package.json
  .env.example
  README.md
  scripts/
    seed-question-bank.js
  src/
    app.js
    config.js
    socket.js
    controllers/
    data/
      question-bank.json
    middleware/
    models/
    routes/
    services/
    utils/
  tests/
    backend.test.js
  models/                 # locally provisioned model files; ignored by Git
  data/                   # uploads, audio cache, seeded fallback bank; ignored
  logs/                   # local Winston log; ignored
```

## Modules

- **Configuration and startup:** `src/config.js` loads environment-backed limits and rejects non-loopback service URLs. `server.js` checks local dependencies, connects MongoDB, starts Express and Socket.IO, and logs unavailable engines.
- **Authentication and persistence:** Mongoose models define users, embedded interview questions/answers/evaluations, chat messages, and resume analyses. Passwords are bcrypt-hashed; JWTs are invalidated at logout by incrementing the user's token version.
- **Local AI:** `llm.service.js` serializes calls to the loopback Ollama API. Question generation validates JSON and retries once before using the bundled bank. Evaluation and resume extraction require valid structured local-model output.
- **Speech:** STT converts non-WAV audio with local ffmpeg before running Whisper.cpp (or the configured Vosk-compatible CLI). Piper writes WAV audio into a deterministic disk cache.
- **Interviews, chat, resume, history and reports:** Services own business rules; controllers/routes expose the versioned REST API. PDFKit streams reports without using a remote service.
- **Compiler:** Submissions run in unique temporary working directories with no shell, a time limit, memory options where supported by the selected runtime, output limits, basic dangerous-operation checks, and automatic cleanup. See the security note below.
- **Offline guard and health:** startup scans runtime JS for hard-coded non-loopback HTTP(S) URLs. `/api/v1/health` reports database, local model, speech, ffmpeg, and language runtime availability.

## Offline setup

### Prepare while online

1. Install Node.js 20 or newer, MongoDB Community Server, Ollama, ffmpeg, Whisper.cpp (or the supported Vosk CLI), Piper, and whichever language compilers you intend to use. Obtain their installers and binaries before disconnecting. Use locally trusted installers; this backend does not download tools.
2. Obtain the model files in advance:
   - Ollama: pull a small instruct model such as `llama3.2:3b`, then confirm it appears in the local model list.
   - Whisper.cpp: download a local GGML model such as `ggml-base.en.bin`.
   - Vosk alternative: obtain a local Vosk model and a `VOSK_BINARY` executable implementing `-m <model-directory> -i <audio-file>`.
   - Piper: obtain the voice `.onnx` file and its matching `.onnx.json` configuration.
3. Prepare the exact npm dependencies from a local npm cache or local registry mirror before disconnecting, then retain `Backend/node_modules` and the generated `Backend/package-lock.json`. Runtime does not run npm or fetch packages. (This development environment had no offline cache for the new packages, so it could not generate that lockfile here.)
4. Put model files in `Backend/models/`, or set their absolute/relative paths in `.env`. Add the backend directory to the local folders protected by your machine's backup policy if desired; model files and runtime data are Git-ignored.

### Configure and run without internet

1. In `Backend`, copy `.env.example` to `.env`. Set a unique random `JWT_SECRET` of at least 32 characters. Keep `BIND_ADDRESS`, `MONGO_URI`, `LLM_BASE_URL`, and `ALLOWED_ORIGIN` on loopback. Paths may be absolute.
2. Start MongoDB locally. Start Ollama locally and make sure its configured model is already present. Do not rely on model auto-pulls.
3. Run `npm run seed:questions` to seed a writable copy of the bundled fallback question bank (the bundled file itself remains the fallback if this is skipped).
4. Run `npm start`. Missing engines are logged individually; the process still starts so that the health endpoint can report degraded status and the question-bank fallback can be used.
5. Inspect `GET /api/v1/health` before using speech, TTS, or compiler features. A missing engine returns `status: "missing"` and a reason; the corresponding operation returns a clear service error.

`WHISPER_BINARY`, `PIPER_BINARY`, `FFMPEG_BINARY`, and `VOSK_BINARY` may be executable names on `PATH` or absolute local executable paths. The current STT adapter expects Whisper.cpp CLI flags `-m <model> -f <audio> -otxt -of <output> -nt`; the Vosk option expects a local CLI with `-m <model> -i <audio>`. All model files stay on disk.

## API

Base path: `/api/v1`. Successful JSON responses use `{ "success": true, "data": ... }`; errors use `{ "success": false, "error": { "code": "...", "message": "...", "details": [] } }`. All routes require `Authorization: Bearer <token>` except `GET /health`, `POST /auth/register`, and `POST /auth/login`. JSON content type is `application/json`, except multipart upload routes and the PDF/WAV download responses.

### Authentication

| Method | Path | Purpose |
|---|---|---|
| POST | `/auth/register` | Register `{ "name": "Ada", "email": "ada@local.test", "password": "a-long-local-password" }`; returns token and user. |
| POST | `/auth/login` | Login with `{ "email": "...", "password": "..." }`; returns token and user. |
| POST | `/auth/logout` | Invalidate all current access tokens for the account. |
| GET | `/auth/me` | Return the authenticated user's id, name, and email. |

### Interviews and evaluation

| Method | Path | Purpose |
|---|---|---|
| POST | `/sessions` | Start `{ "role": "Backend Engineer", "level": "Mid-level", "type": "mixed", "count": 6, "resumeId": "optional-object-id" }`. Returns the saved session and first question. |
| GET | `/sessions/:sessionId/next` | Get the next unanswered question; returns `question: null` after all questions are answered. |
| POST | `/sessions/:sessionId/answers` | Submit `{ "questionId": "...", "text": "..." }`; returns validated criteria scores and feedback. |
| POST | `/sessions/:sessionId/end` | Mark the session completed. |

An evaluation has `relevance`, `technicalAccuracy`, `clarity`, and `completeness` scores (each 0–10), `feedback`, `strengths`, and `improvements`.

### Speech, chat and resume

| Method | Path | Purpose |
|---|---|---|
| POST | `/stt` | Multipart field `audio`; transcribes the uploaded audio locally. Response includes `{ "transcript": "...", "partial": false }`. |
| POST | `/tts` | JSON `{ "text": "Question text" }`; streams a WAV file. |
| POST | `/tts/info` | Same JSON; returns the local cached WAV path instead of streaming audio. |
| POST | `/chat` | JSON `{ "message": "How should I structure a behavioral answer?" }`; returns the local model response. |
| GET | `/chat/history` | Return the authenticated user's retained short chat history. |
| POST | `/resume` | Multipart field `resume`, PDF or DOCX; extracts text locally and stores validated skills, experience summary, gaps, and suggestions. |

Use the returned resume analysis id as `resumeId` when starting an interview to incorporate its extracted skills into question generation.

### Compiler, history, progress and reports

| Method | Path | Purpose |
|---|---|---|
| POST | `/compiler/execute` | Execute `{ "language": "javascript|python|java|cpp", "code": "...", "stdin": "...", "testCases": [{ "stdin": "..." }] }`; returns stdout, stderr, exit code, execution time, timeout and output-limit status per case. |
| GET | `/history?page=1&limit=20` | Paginated session summaries for the current user. |
| GET | `/history/:sessionId` | Full session detail, including answers and evaluations. |
| GET | `/progress` | Completed-session count, average/criterion scores, score timeline, and weak areas by topic/question type. |
| GET | `/reports/:sessionId/pdf` | Download a PDF for a completed session. |
| GET | `/health` | Report local component availability; `status` is `ready` or `degraded`. |

Example successful response:

```json
{
  "success": true,
  "data": {
    "evaluation": {
      "relevance": 8,
      "technicalAccuracy": 7,
      "clarity": 8,
      "completeness": 6,
      "feedback": "The answer is clear and relevant, but needs more implementation detail.",
      "strengths": ["Explained the trade-off"],
      "improvements": ["Describe failure handling"]
    },
    "isComplete": false,
    "answered": 1
  }
}
```

## Socket.IO events

Connect using the same local server and supply `auth: { "token": "<JWT>" }` in the Socket.IO handshake. Socket connections are authenticated and joined only to the current user's room.

| Client event | Payload | Server event(s) |
|---|---|---|
| `session:start` | Same fields as `POST /sessions` | `session:question` |
| `session:next-question` | `{ "sessionId": "..." }` | `session:question` |
| `session:submit-answer` | `{ "sessionId": "...", "questionId": "...", "text": "..." }` | `session:evaluation-progress`, `session:evaluation-complete` |
| `chat:message` | `{ "message": "..." }` | `chat:token` (each streamed token), `chat:complete` |
| `stt:audio-start` | `{ "format": "webm" }` | `stt:ready` |
| `stt:audio-chunk` | binary or `{ "data": "<base64>" }` | none until final transcription |
| `stt:audio-end` | no payload | `stt:transcript` (`partial: false`) |

`socket:error` reports request/engine errors as `{ "event": "...", "code": "...", "message": "..." }`. Whisper.cpp and the configured Vosk command return a final transcript rather than partial hypotheses; the socket explicitly reports that partial transcription is unavailable.

## Offline verification checklist

Disconnect the machine from all networks only after installing dependencies, models, and tools. These checks use only loopback services and local files:

1. **Authentication:** Register, log in, call `/auth/me`, log out, and verify that the old token is rejected.
2. **Question generation:** Start interviews for technical, HR, and mixed types with Ollama stopped; verify the bundled question bank supplies the requested count and correct type mix. Then repeat with the local model running.
3. **Session management:** Start, get next question, submit an answer, observe evaluation progress on Socket.IO, end, and retrieve the session.
4. **Speech-to-text:** Upload an audio sample and send chunked audio over Socket.IO. Confirm final transcripts; stop the configured engine and verify a clear missing-engine error.
5. **Text-to-speech:** Request question audio twice; confirm local WAV output and that the second request uses the cache. Verify the missing-Piper error when Piper/model is unavailable.
6. **Answer evaluation:** Submit an answer while the local LLM runs; verify four scores in range and feedback arrays. Disconnect the LLM and confirm an explicit evaluation error.
7. **Offline chat:** Send a REST and Socket.IO chat prompt; confirm token events and bounded persisted history. Verify a clear error with Ollama stopped.
8. **Resume analysis:** Upload a text-bearing PDF and DOCX; confirm skills, summary, gaps, suggestions, then use its id in question generation. Test an unsupported file and size limit.
9. **Compiler:** Run one stdin/stdout test per installed language, a timeout case, an oversized-output case, and blocked-operation samples. Confirm temporary folders are removed.
10. **History:** Create and complete sessions; verify page/limit behavior, user scoping, and full detail.
11. **Progress:** Complete multiple evaluated sessions; verify criterion averages, dated averages, completed count, and weak topics.
12. **PDF reports:** Download a completed session report; confirm candidate/session data, per-question feedback, overall score, and improvement areas.
13. **Local health and offline guard:** Check `/health` with individual tools stopped, confirm missing components are identified, and start the backend to verify the hard-coded external-URL assertion passes.

## Operational and execution-security notes

- No application route calls an external host. The LLM URL is constrained to loopback; MongoDB and Socket.IO bind locally by default. Models, logs, uploads, generated audio, and reports are local files.
- The compiler feature executes user-provided native/interpreted code. Temporary folders, time/output bounds, basic source deny-patterns, and runtime memory flags are defense-in-depth only. Linux applies `prlimit` to Python/C++ submissions when it is installed; Node and Java use their runtime heap flags. Windows does not enforce a hard memory cap for Python/C++ with this implementation. Node's `child_process` and regular-expression checks are **not** a hardened OS sandbox and cannot reliably prevent filesystem access, network access, or resource exhaustion by adversarial source. Do not expose this endpoint to untrusted users or a network. For adversarial submissions, run the backend under an unprivileged OS account with an OS-enforced, no-network sandbox and memory/CPU limits.
- At FastAPI startup, the source guard rejects known network-client imports (including `http.client`, `requests`, `urllib3`, WebSocket clients, and cloud SDKs) and non-loopback HTTP(S) URL literals in the Python runtime package. This is a static safeguard, not a substitute for testing with networking disabled.
- This repository environment did not permit switching the host's network adapter off. The included automated tests and static offline assertion validate local source behavior; the manual checklist above is the required end-to-end disconnected-network verification.
