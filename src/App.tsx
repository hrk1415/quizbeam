import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Flame,
  Lightbulb,
  RefreshCw,
  ShieldCheck,
  SkipForward,
  Trophy,
  XCircle,
} from "lucide-react";
import {
  ApiError,
  TOPICS,
  fetchPrimusStatus,
  fetchQuestion,
  type PrimusStatus,
  type QuizQuestion,
} from "./lib/primus";

const LETTERS = ["A", "B", "C", "D"];

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export default function App() {
  const [question, setQuestion] = useState<QuizQuestion | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [stats, setStats] = useState({ answered: 0, correct: 0, streak: 0 });
  const [status, setStatus] = useState<PrimusStatus | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    fetchPrimusStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  const load = useCallback(async (topic?: string, fresh = false) => {
    const ticket = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchQuestion(topic, fresh);
      if (ticket === requestId.current) {
        setQuestion(next);
        setPicked(null);
      }
    } catch (err) {
      if (ticket === requestId.current) {
        setError(err instanceof ApiError ? err.message : "Could not reach the attestor.");
      }
    } finally {
      if (ticket === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function choose(option: string) {
    if (!question || picked) return;
    setPicked(option);
    const isCorrect = option === question.answer;
    setStats((prev) => ({
      answered: prev.answered + 1,
      correct: prev.correct + (isCorrect ? 1 : 0),
      streak: isCorrect ? prev.streak + 1 : 0,
    }));
  }

  function nextQuestion() {
    if (!question) return;
    const next = TOPICS[(question.topicIndex + 1) % TOPICS.length];
    void load(next.slug);
  }

  const attested = question?.verification?.valid === true;
  const wasCorrect = picked !== null && question !== null && picked === question.answer;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Lightbulb size={19} />
          </span>
          <div>
            <h1>Quizbeam</h1>
            <p>Attested Wikipedia trivia</p>
          </div>
        </div>
        <span className="primus-pill" title={status?.fallbackReason ?? "Primus zkTLS"}>
          <ShieldCheck size={14} aria-hidden="true" />
          {status?.networkConfigured && !status.fallbackReason
            ? "Primus Network"
            : "Primus zkTLS · demo attestor"}
        </span>
      </header>

      <main className="main">
        <section className="hero">
          <p className="eyebrow">Primus zkTLS · Wikipedia trivia</p>
          <h2>Guess the topic. Verify the source.</h2>
          <p className="lede">
            Every puzzle is built from a Wikipedia summary that Quizbeam&rsquo;s attestor fetched
            and signed on this server. The answer is hidden in the excerpt — and sealed in the
            attestation.
          </p>
        </section>

        <section className="scorebar" aria-label="Your score">
          <div className="score-chip">
            <Trophy size={15} aria-hidden="true" />
            <span className="score-label">Score</span>
            <span className="score-value">
              {stats.correct}/{stats.answered}
            </span>
          </div>
          <div className="score-chip">
            <Flame size={15} aria-hidden="true" />
            <span className="score-label">Streak</span>
            <span className="score-value">{stats.streak}</span>
          </div>
          <div className="score-chip score-chip-wide">
            <Lightbulb size={15} aria-hidden="true" />
            <span className="score-label">Round</span>
            <span className="score-value">
              {question
                ? `${question.isDaily ? "Daily" : "Practice"} · topic ${question.topicIndex + 1}/${question.topicCount}`
                : "—"}
            </span>
          </div>
        </section>

        <section className="panel" aria-live="polite">
          {loading && !question && (
            <div className="state">
              <span className="spinner" aria-hidden="true" />
              <p>Attesting today&rsquo;s excerpt…</p>
            </div>
          )}

          {error && (
            <div className="state state-error" role="alert">
              <p className="state-title">Could not fetch a question</p>
              <p className="state-detail">{error}</p>
              <button type="button" className="btn" onClick={() => void load(undefined, true)}>
                Try again
              </button>
            </div>
          )}

          {question && !error && (
            <>
              <div className="q-top">
                <span className={`q-badge${question.isDaily ? " is-daily" : ""}`}>
                  {question.isDaily ? "Daily question" : "Practice"} · {question.date}
                </span>
                <div className="q-actions">
                  {loading && <span className="q-loading">Attesting…</span>}
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void load(question.topic, true)}
                    disabled={loading}
                  >
                    <RefreshCw size={14} className={loading ? "spin" : ""} aria-hidden="true" />
                    Re-attest
                  </button>
                </div>
              </div>

              <div className="excerpt-wrap">
                <span className="excerpt-label">Attested excerpt · answer masked</span>
                <blockquote className="excerpt">{question.maskedExtract}</blockquote>
              </div>

              <div className="options" role="group" aria-label="Answer options">
                {question.options.map((option, index) => {
                  const isAnswer = option === question.answer;
                  const isPicked = option === picked;
                  let stateClass = "";
                  if (picked) {
                    if (isAnswer) stateClass = " is-correct";
                    else if (isPicked) stateClass = " is-wrong";
                    else stateClass = " is-dim";
                  }
                  return (
                    <button
                      key={option}
                      type="button"
                      className={`option${stateClass}`}
                      onClick={() => choose(option)}
                      disabled={picked !== null}
                    >
                      <span className="option-letter">{LETTERS[index] ?? "?"}</span>
                      <span className="option-text">{option}</span>
                      {picked && isAnswer && <CheckCircle2 size={17} aria-hidden="true" />}
                      {picked && isPicked && !isAnswer && <XCircle size={17} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>

              {picked ? (
                <div className={`feedback${wasCorrect ? " is-correct" : " is-wrong"}`} role="status">
                  <div className="feedback-copy">
                    <p className="feedback-title">
                      {wasCorrect ? "Correct!" : "Not quite."} The sealed answer is{" "}
                      <strong>{question.answer}</strong>.
                    </p>
                    <a
                      className="feedback-link"
                      href={question.sourceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      Read {question.answer} on Wikipedia
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={nextQuestion}
                    disabled={loading}
                  >
                    Next question
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="skip-row">
                  <span className="skip-hint">Pick one of the four titles above.</span>
                  <button type="button" className="btn btn-ghost" onClick={nextQuestion} disabled={loading}>
                    <SkipForward size={14} aria-hidden="true" />
                    Skip
                  </button>
                </div>
              )}

              <div className="proof">
                <div className="proof-head">
                  <span className={`seal${attested ? " is-valid" : ""}`}>
                    <ShieldCheck size={15} aria-hidden="true" />
                    {attested ? "Verified by Primus zkTLS" : "Verification failed"}
                  </span>
                  <span className="mode-tag" title={question.modeLabel}>
                    {question.mode === "primus-network" ? "Primus Network" : "Local demo attestor"}
                  </span>
                </div>
                <dl className="proof-grid">
                  <div>
                    <dt>Attestor</dt>
                    <dd title={question.attestorAddress}>{shortAddress(question.attestorAddress)}</dd>
                  </div>
                  <div>
                    <dt>Attested at</dt>
                    <dd>{new Date(question.attestation.timestamp).toLocaleTimeString()}</dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd title={question.attestation.request.url}>en.wikipedia.org</dd>
                  </div>
                  <div>
                    <dt>Excerpt</dt>
                    <dd>{question.extractLength} chars</dd>
                  </div>
                </dl>
                <details className="proof-details">
                  <summary>Inspect the signed source fields</summary>
                  <pre>{JSON.stringify(JSON.parse(question.attestation.data), null, 2)}</pre>
                </details>
              </div>
            </>
          )}
        </section>

        <footer className="footnote">
          <span>
            Excerpts from Wikipedia&rsquo;s REST API, sealed server-side by the Primus zkTLS
            attestor. Revealing the proof reveals the answer.
          </span>
          <span>
            Developer: <strong>Hasinur</strong> · X:{" "}
            <a href="https://x.com/hasinur1995" target="_blank" rel="noreferrer noopener">
              @hasinur1995
            </a>{" "}
            · GitHub:{" "}
            <a href="https://github.com/hrk1415" target="_blank" rel="noreferrer noopener">
              github.com/hrk1415
            </a>
            {question ? ` · Cached ${new Date(question.cachedAt).toLocaleTimeString()}` : ""}
          </span>
        </footer>
      </main>
    </div>
  );
}
