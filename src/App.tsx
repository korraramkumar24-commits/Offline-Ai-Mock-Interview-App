import { useState } from 'react';
import './App.css';
import {
  startInterview,
  submitAnswer,
  type AnswerEvaluation,
  type InterviewRound,
  type InterviewStartResponse,
} from './interviewApi';

function App() {
  const [round, setRound] = useState<InterviewRound>('fresher');
  const [interview, setInterview] = useState<InterviewStartResponse>();
  const [answer, setAnswer] = useState('');
  const [evaluation, setEvaluation] = useState<AnswerEvaluation>();
  const [showSampleAnswer, setShowSampleAnswer] = useState(false);
  const [error, setError] = useState<string>();
  const [isStarting, setIsStarting] = useState(false);
  const [isScoring, setIsScoring] = useState(false);

  async function handleStartInterview() {
    setIsStarting(true);
    setInterview(undefined);
    setAnswer('');
    setEvaluation(undefined);
    setShowSampleAnswer(false);
    setError(undefined);

    try {
      setInterview(await startInterview(round));
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to start the interview. Please check that the backend is running.',
      );
    } finally {
      setIsStarting(false);
    }
  }

  async function handleSubmitAnswer() {
    if (!interview || !answer.trim()) return;
    setIsScoring(true);
    setEvaluation(undefined);
    setError(undefined);
    try {
      setEvaluation(await submitAnswer(interview.questionData.id, answer, interview.sessionId));
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to score the answer. Please try again.',
      );
    } finally {
      setIsScoring(false);
    }
  }

  return (
    <main className="interview-app">
      <h1>TalkReady</h1>
      <p>Practice with a fully offline question bank and instant local feedback.</p>
      <div className="interview-controls">
        <label htmlFor="round">Interview round</label>
        <select
          id="round"
          value={round}
          onChange={(event) => setRound(event.target.value as InterviewRound)}
          disabled={isStarting}
        >
          <option value="fresher">Fresher</option>
          <option value="hr">HR</option>
          <option value="technical">Technical</option>
          <option value="behavioral">Behavioral</option>
        </select>
        <button type="button" onClick={() => void handleStartInterview()} disabled={isStarting}>
          {isStarting ? 'Starting interview...' : 'Get a question'}
        </button>
      </div>
      {interview && (
        <section className="question" aria-live="polite" aria-labelledby="question-heading">
          <h2 id="question-heading">{interview.round} question</h2>
          <p>{interview.question}</p>
          <button
            type="button"
            className="sample-answer-toggle"
            onClick={() => setShowSampleAnswer((visible) => !visible)}
            aria-expanded={showSampleAnswer}
            aria-controls="sample-answer"
          >
            {showSampleAnswer ? 'Hide sample answer' : 'Show sample answer'}
          </button>
          {showSampleAnswer && (
            <div id="sample-answer" className="sample-answer" aria-live="polite">
              <h3>Sample answer</h3>
              <p>{interview.questionData.sampleAnswer}</p>
              <p className="sample-answer-note">
                Adapt the bracketed details to match your own experience.
              </p>
            </div>
          )}
          <label htmlFor="answer">Your answer</label>
          <textarea
            id="answer"
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            maxLength={10_000}
            rows={7}
            placeholder="Write your answer here..."
          />
          {!answer.trim() && (
            <p id="answer-hint" className="answer-hint">
              Enter your answer above to enable scoring.
            </p>
          )}
          <button
            type="button"
            onClick={() => void handleSubmitAnswer()}
            disabled={isScoring || !answer.trim()}
            aria-describedby={!answer.trim() ? 'answer-hint' : undefined}
          >
            {isScoring ? 'Scoring answer...' : 'Score answer'}
          </button>
        </section>
      )}
      {evaluation && (
        <section className="score-result" aria-live="polite" aria-labelledby="score-heading">
          <h2 id="score-heading">Score: {evaluation.score}/10</h2>
          <p>{evaluation.feedback}</p>
          <p>{evaluation.metrics.wordCount} words · {evaluation.metrics.keywordCoverage}% keyword coverage</p>
          {evaluation.strengths.length > 0 && (
            <>
              <h3>What went well</h3>
              <ul>{evaluation.strengths.map((strength) => <li key={strength}>{strength}</li>)}</ul>
            </>
          )}
          {evaluation.improvements.length > 0 && (
            <>
              <h3>Try improving</h3>
              <ul>{evaluation.improvements.map((improvement) => <li key={improvement}>{improvement}</li>)}</ul>
            </>
          )}
        </section>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}

export default App;
