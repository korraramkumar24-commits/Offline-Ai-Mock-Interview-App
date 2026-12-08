# TalkReady Local Backend

The interview question bank and answer scoring run locally in this Node gateway. They use no
OpenAI, Gemini, or other internet API. The frontend calls `http://localhost:8787`; the gateway
binds to loopback by default. Allow-list the frontend origin with `ALLOWED_ORIGINS` if it is not
`http://localhost:5173` or `http://127.0.0.1:5173`.

To use the gateway-backed API and code runner, start the backend from the repository root in a
separate terminal from the frontend:

```sh
npm run start:backend
```

Alternatively, run `npm start` from this directory. If this gateway is unavailable, the interview
page uses its bundled question bank and answer scorer locally.

The gateway exposes the following HTTP APIs:

| Method and path | Request | Response |
|---|---|---|
| `GET /api/health` | No body | Same local gateway status as `/v1/health` |
| `GET /v1/health` | No body | `{"ok":true,"backend":"local","codeRunner":"judge0-local","languages":["c","cpp","java"],"interview":{"offline":true,"rounds":["fresher","hr","technical","behavioral"],"questionCount":50}}` |
| `GET /api/interview/questions` | Optional query `?round=fresher\|hr\|technical\|behavioral` | `{"questions":[{"id":"fresher-01","round":"fresher","text":"Tell me about yourself and your education.","expectedKeywords":["education","skills","project","goal"],"sampleAnswer":"I studied [field] and applied my skills in a project to reach [goal]."}]}` |
| `POST /api/interview/start` | `{"round":"technical"}` (round is optional; defaults to `fresher`) | `{"sessionId":"<uuid>","round":"technical","question":"Explain the difference between a process and a thread.","questionData":{"id":"technical-01","round":"technical","text":"Explain the difference between a process and a thread.","expectedKeywords":["process","thread","memory","concurrency"],"sampleAnswer":"A process has its own memory; its threads share that memory and can run concurrently."}}` |
| `POST /api/interview/answer` | `{"sessionId":"<uuid>","questionId":"fresher-01","answer":"My education taught me useful skills. I successfully built a project with my team. We planned the work, tested each feature, documented the result, and shared it with our instructor. The experience improved my communication and gave me a clear example to discuss."}` | `{"questionId":"fresher-01","sessionId":"<uuid>","score":8,"feedback":"Strong answer. Keep it focused and support your points with a specific example.","strengths":["Covered 3 of 4 key ideas.","Provided a developed answer.","Used confident, action-oriented language."],"improvements":["Address more key ideas, such as goal."],"matchedKeywords":["education","skills","project"],"missingKeywords":["goal"],"metrics":{"wordCount":43,"keywordCoverage":75,"confidenceWords":["successfully","improved"]}}` |
| `POST /v1/run` | `{"language":"cpp","code":"...","stdin":"","timeLimitMs":3000}` | `{"stdout":"ok","stderr":"","exitCode":0,"timeMs":12,"timedOut":false}` |
| `POST /v1/run/batch` | `{"language":"java","code":"...","tests":[{"input":"a"},{"input":"b"}],"timeLimitMs":3000}` | `{"results":[{"stdout":"a","stderr":"","exitCode":0,"timeMs":12,"timedOut":false},{"stdout":"b","stderr":"","exitCode":0,"timeMs":12,"timedOut":false}]}` |

`GET /api/interview/questions` returns all 50 local questions with a sample answer; filter by one
of the four rounds to get that round's questions. `POST /api/interview/start` selects a question
from the requested round and includes its sample answer. `POST /api/interview/answer` scores
keyword coverage, answer length, and confidence/action
words. The score combines keyword coverage (up to 5 points), answer length (up to 3 points at
10/25/50 words), and recognized confidence phrases (up to 2 points), rounded to an integer out of
10. Answers are evaluated in memory and are not sent to a service or saved by the gateway.

The optional C/C++/Java execution APIs require a **local** Judge0 instance. The gateway rejects
non-local runner URLs; JavaScript, Python, and SQL continue to use the app's local runners. To run
Judge0 with Docker Compose, install Docker and run `npm run configure` once, then `docker compose
up --build`. Images must already be available locally if the machine has no internet access.
Compose binds the gateway port to host loopback only. No external runner API is called.

The streaming code runner is available as `ws://localhost:8787/v1/run/stream`. Send one JSON
frame matching the `/v1/run` request; it responds with `stdout`/`stderr` chunks and a final
`{"done":true,"exitCode":0,"timeMs":12}` frame.

Invalid request bodies return `400` with `{"error":{"code":"VALIDATION","message":"..."}}`.
Unknown question IDs return `404` with `{"error":{"code":"NOT_FOUND","message":"..."}}`.
Rate limiting and the 100 KB request / 64 KB output limits also apply to gateway APIs.
