# TalkReady Backend Architecture

Phase 0 establishes the shared contract and mock implementation.

## Ownership

- `src/contracts/**` and `tests/contract/**` are shared and require frontend and backend approval.
- `src/backend/**`, `runner-gateway/**`, and `scripts/**` are backend-owned.
- `src/ui/**` is frontend-owned.

## Contract Changes

Contract signatures may change only through a pull request approved by both developers. The
change must include a migration note and update the mock implementation and contract tests.

Pre-login credential lookup and the limited profile list required by `AuthApi.listProfiles()`
are handled by `AuthRepo`; authenticated user data access remains behind `UserRepo`,
`SettingsRepo`, `PackRepo`, and `BackupRepo`, which require an unlocked session.

The current `AuthApi` has no typed activity-ping method. `AuthService.touch()` is available
internally and document activity is monitored as a fallback; adding a UI-callable `touch(): void`
requires an approved contract change.

## Runtime

The frontend obtains services only through `createBackend()`. Heavy work belongs in workers.
Sensitive persistence, crypto, database access, and model loading remain inside the backend.

## Voice back end

The microphone worklet resamples capture frames to 16 kHz and suppresses frame delivery while
local speech output is active. The ASR worker is wired to the pinned sherpa-onnx 2.0.3
`vad-asr` WASM adapter and multilingual Whisper offline recognizer. Install
`whisper-encoder.onnx`, `whisper-decoder.onnx`, `whisper-tokens.txt`, and `silero_vad.onnx`
through `PackApi.importFile`; they are written under `talkready/models/asr/` in OPFS. The
worker reads language and silence-duration settings from `SettingsApi`, uses 512-sample Silero
VAD windows at 16 kHz, and reports model readiness through `MODEL_STATUS`.

Whisper operates on chunks rather than a streaming decoder. Partial captions are generated
after each additional second of captured speech, so a first partial under one second is not
guaranteed. This repository has no fixed WAV fixtures or reference transcripts yet; WER and
quiet-room accuracy targets remain unverified. The runtime adapter and model assets are also
not checked into the repository, so ASR correctly reports `MODEL_MISSING` until the pinned
WASM build and all four model files are installed locally. Runtime model downloads are disabled.
Prepare the upstream checkout at commit `38016c6e0622e90bf417c35e8b47e0eb805af417`, configure
Emscripten 4.0.23 and the local ASR/TTS build assets, then run
`bash scripts/build-sherpa-wasm.sh <sherpa-onnx-checkout>` from the repository root. The script
builds the official `vad-asr` and TTS targets and copies their JavaScript, WASM, and `.data`
files into `public/wasm/sherpa-onnx/`; it does not download models.

The Piper VITS worker uses the pinned local sherpa-onnx TTS adapter and expects
`piper-model.onnx`, `piper-tokens.txt`, and `piper-lexicon.txt` in OPFS at
`talkready/models/tts/`. Generated audio is transferred back for Web Audio playback. If that
local model is unavailable, browser speech synthesis is used only when a voice reports
`localService === true`; otherwise the API emits captions without audio. No model is downloaded
at runtime.

Text-mode answers use synthetic word timings at an estimated 150 words per minute. Those
timings are suitable for the shared answer pipeline, but delivery signals (pace, pauses, and
confidence) must remain neutral because no microphone audio was recorded. `WordTiming.start`
and `WordTiming.end` use seconds; `audioMs` remains milliseconds.

The `VoiceApi` contract currently has no idle-nudge callback. `VoiceService` supports an internal
callback for orchestration, but making it available to callers requires a contract change. A
future contract proposal should add either an `onIdleNudge` subscription method or a typed event.

Echo-control verification should run on a real device: begin recognition, speak a local TTS
sentence, assert worklet frames stop for the full playback interval, then verify frames resume
only after the 250 ms post-playback delay. The current unit test verifies the mute/unmute sequence;
it cannot validate acoustic echo cancellation or hardware timing.

## Notes, retrieval, and interview planning

`NotesService` extracts Markdown/text directly and uses the bundled PDF.js and Mammoth parsers
for PDF/DOCX. It chunks Markdown by heading and paragraph, extracts topic keywords and
definitions, then stores chunks and question candidates through `NoteRepo`. Note text, chunk
content, and question text/expected keywords are encrypted for password-protected profiles;
indexing metadata and embeddings remain available for local retrieval. Guest data is stored
without encryption because guest profiles do not have a DEK.

The embedding worker disables remote model access and loads MiniLM only from the local model
directory. Until those model files are installed, it reports the model as missing and returns
deterministic hashed vectors so import and retrieval still work offline; that fallback is lexical,
not semantic MiniLM inference. The six prebuilt note sets and the question phrasebank are bundled
and included in the PWA precache.

Question templates are generated locally. Selection prioritizes selected, weak, and due topics,
uses a difficulty ramp, requires at least three types when enough candidates exist, and filters
recent or near-duplicate questions. LLM-generated question candidates are validated before use;
the application does not currently have an installed question-generation model.

`ChatService` currently uses the offline RuleEngine: it retrieves local note chunks, answers from
those notes, strips URLs, limits output length, records encrypted chat history for protected
profiles, and streams response tokens through `CHAT_TOKEN`. It reports `engine() === 'rules'`.
The optional WebLLM worker and AI model-pack capability check are not implemented yet, so chat
does not claim to use an LLM even if unrelated model files are present. No chat model is fetched
from the network.
