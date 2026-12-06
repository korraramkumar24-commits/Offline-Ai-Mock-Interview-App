# Offline AI Mock Interview Backend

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
- This repository environment did not permit switching the host's network adapter off. The included automated tests and static offline assertion validate local source behavior; the manual checklist above is the required end-to-end disconnected-network verification.
