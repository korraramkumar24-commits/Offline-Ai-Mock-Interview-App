# Deterministic scoring and interview orchestration

## Scoring scales and formulas

All score fields and normalized content signals use a 0–100 scale. This is equivalent to the
contract's normalized 0–1 weighted formula after multiplying each component by 100:

```text
content = 0.50 * keywordCoverage + 0.30 * semantic + 0.20 * completeness
delivery = 0.30 * paceScore + 0.30 * fillerScore + 0.20 * pauseScore
         + 0.10 * lengthScore + 0.10 * clarityScore
final = round(0.60 * content + 0.40 * delivery)
```

`keywordCoverage` is the percentage of expected keyword phrases matched after Porter stemming.
Matching is phrase-aware and accepts the local canonical/alias mappings in
`src/backend/scoring/synonyms.json`. `semantic` is the best answer-to-chunk cosine rescaled as
`clamp((cosine - 0.30) / 0.50, 0, 1) * 100`. If model embeddings are absent, deterministic
hashed vectors are used; they are a local lexical fallback, not semantic model inference.
`completeness` counts three answer features: definition, example, and purpose; each present feature
contributes one third. For HR mode or HR questions, STAR coverage replaces completeness:
`0.70 * (STAR cues present / 4 * 100) + 0.30 * semantic`.

Delivery signals are raw measurements: word rate, filler utterances per minute, pause count,
duration, filler counts, and average ASR confidence. A pause is a gap strictly greater than
2 seconds. Multiword fillers are counted as phrases and all fillers use word boundaries. Invalid
or tiny durations are clamped for rate division; empty words produce zero WPM. Missing confidence
is represented by `0.5`.

The deterministic delivery component thresholds are:

- `paceScore = clamp(100 - abs(wpm - 135) * (100 / 135))`.
- `fillerScore = clamp((10 - fillersPerMin) / 8 * 100)`: full score at 2/min or fewer; zero at
  10/min or higher.
- `pauseScore = clamp((6 - pausesPerMinute) / 5 * 100)`: full score at 1/min or fewer; zero at
  6/min or higher.
- `lengthScore` is 100 within the question-type target range. It declines linearly to zero at
  zero seconds below the range and at twice the upper bound above it. Targets in seconds:
  rapid-fire 5–20; fill-gap 5–25; definition 15–55; follow-up 20–75; explain 20–65;
  example/why 25–75; compare/challenge 35–100; scenario 40–110; interview-style/coding/resume
  30–120; HR 45–150.
- `clarityScore = clamp(avgConfidence * 100)`. The default for text-mode interviews is a neutral
  delivery score of 50; synthetic timings remain stored in the raw signals and do not claim to
  measure real delivery.

Scores use no randomness or wall-clock input. Identical transcripts, timings, question metadata,
and embeddings produce identical score output. Timestamps are used only when persisting records.

## Persistence, retries, and recovery

`AnswerRepo` encrypts transcript and feedback JSON for password-protected profiles, while retaining
the `ScoreBreakdown.signals` needed to explain scoring. `SessionRepo` encrypts question snapshots
and used phrase variants. Each answer is written before running session totals are updated.
Retry records point to the earlier answer via the existing `followupOf` field; the history can
load that earlier record for comparison. Finishing computes averages using the latest answer per
question, updates EWMA topic mastery, creates a review card for scores below 60, and evaluates
the supported badges.

On restart, `resumeUnfinished()` returns the latest in-progress session. Starting it again reads
the encrypted question plan and advances to the first question without an answer record.

## Contract constraints and proposals

The current event catalogue does not include `SESSION_WARNING`, and the `INTERVIEW_STATE` payload
does not represent the orchestrator's detailed states. No event signature is changed here. Until
the contract owner approves a migration, internal states are projected to the existing public
states (`speaking`, `listening`, `scoring`, `idle`, `done`) and the 15-minute warning is not
emitted.

Proposed contract migration:

1. Add `SESSION_WARNING: { sessionId: ID; elapsedMs: number; limitMs: number }`; clients should
   treat it as an advisory event and older clients may ignore it.
2. Expand `INTERVIEW_STATE.state` with the internal state names; clients must continue handling
   the original five values during a transition release.
3. Optionally add `previousScore?: ScoreBreakdown` to retry results. Until approved,
   `followupOf` is the stable link to the earlier score record.

## Teacher-score calibration

Prepare a CSV with `predicted_score,teacher_score` columns, both on a 0–100 scale, then run:

```sh
npm run calibrate -- ./scores.csv
```

The script reports the number of examples and mean absolute difference (MAE). Calibration data
should be anonymized and kept local; it is not read by the application at runtime.
