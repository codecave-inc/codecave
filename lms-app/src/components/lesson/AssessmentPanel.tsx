import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { friendlyError } from "../../lib/errors";
import { Alert, Spinner } from "../ui";

type QuestionOption = { id: string; text: string };
type Question = {
  _id: Id<"assessmentQuestions">;
  type: "multiple_choice" | "short_answer" | "list" | "paragraph" | "link" | "screenshot" | "document";
  prompt: string;
  options: QuestionOption[];
  points: number;
  order: number;
};
type AttemptResult = {
  questionId: Id<"assessmentQuestions">;
  type: Question["type"];
  prompt: string;
  options: QuestionOption[];
  points: number;
  yourAnswer: {
    optionId: string | null;
    selectedOption: string | null;
    text: string | null;
    url: string | null;
    fileName: string | null;
    fileUrl: string | null;
  };
  score: number | null;
  feedback: string | null;
  gradedBy: string | null;
  modelAnswer: string | null;
};
type Attempt = {
  _id: Id<"assessmentAttempts">;
  number: number;
  status: "grading" | "pending_review" | "released";
  submittedAt: number;
  reviewRequested: boolean;
  releasedAt: number | null;
  score: number | null;
  maxScore: number | null;
  pct: number | null;
  passed: boolean | null;
  results: AttemptResult[];
};
type Draft = { optionId?: string; text?: string; url?: string; fileId?: Id<"_storage">; fileName?: string };

const TYPE_LABEL: Record<Question["type"], string> = {
  multiple_choice: "Multiple choice",
  short_answer: "Short answer",
  list: "List",
  paragraph: "Written answer",
  link: "Link",
  screenshot: "Screenshot",
  document: "Document",
};

function AnswerInput({
  q, index, value, onChange, onFile, uploading, uploadErr,
}: {
  q: Question; index: number; value: Draft;
  onChange: (patch: Partial<Draft>) => void;
  onFile: (file: File | null) => void;
  uploading: boolean;
  uploadErr: string | null;
}) {
  if (q.type === "multiple_choice") {
    return (
      <div role="radiogroup" aria-label={`Question ${index + 1} options`} className="space-y-2">
        {q.options.map((o) => (
          <label key={o.id}
            className="flex cursor-pointer items-start gap-2.5 rounded-sm border border-line px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/10">
            <input type="radio" name={`q-${q._id}`} className="mt-1 accent-primary"
              checked={value.optionId === o.id} onChange={() => onChange({ optionId: o.id })} />
            <span>{o.text}</span>
          </label>
        ))}
      </div>
    );
  }
  if (q.type === "link") {
    return (
      <input className="input" type="url" inputMode="url" placeholder="https://..."
        aria-label={`Answer to question ${index + 1}`}
        value={value.url ?? ""} onChange={(e) => onChange({ url: e.target.value })} />
    );
  }
  if (q.type === "list") {
    return (
      <textarea className="input" rows={4} placeholder="One item per line"
        aria-label={`Answer to question ${index + 1}`}
        value={value.text ?? ""} onChange={(e) => onChange({ text: e.target.value })} />
    );
  }
  if (q.type === "paragraph") {
    return (
      <textarea className="input" rows={6} placeholder="Write your answer..."
        aria-label={`Answer to question ${index + 1}`}
        value={value.text ?? ""} onChange={(e) => onChange({ text: e.target.value })} />
    );
  }
  if (q.type === "screenshot" || q.type === "document") {
    return (
      <div className="space-y-2">
        <input type="file" className="block w-full cursor-pointer text-sm text-ink-2 file:mr-3 file:rounded-sm file:border-0 file:bg-bg-alt file:px-3 file:py-2 file:text-sm file:font-semibold file:text-ink hover:file:bg-line"
          accept={q.type === "screenshot" ? "image/*" : ".pdf,.doc,.docx,.txt,.zip,.png,.jpg,.jpeg"}
          aria-label={`Upload ${q.type} for question ${index + 1}`}
          onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
        {uploading && <p className="text-xs text-muted">Uploading…</p>}
        {!uploading && value.fileName && <p className="text-xs text-success">Uploaded: {value.fileName}</p>}
        {uploadErr && <Alert>{uploadErr}</Alert>}
      </div>
    );
  }
  return (
    <input className="input" type="text" placeholder="Your answer"
      aria-label={`Answer to question ${index + 1}`}
      value={value.text ?? ""} onChange={(e) => onChange({ text: e.target.value })} />
  );
}

function ResultView({ attempt, passPct }: { attempt: Attempt; passPct: number }) {
  const passed = !!attempt.passed;
  return (
    <section className="space-y-4 rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-xs uppercase tracking-[.2em] text-primary">Attempt {attempt.number}</p>
          <h3 className={`mt-1 text-lg ${passed ? "text-success" : "text-danger"}`}>{passed ? "Passed" : "Not passed yet"}</h3>
        </div>
        <p className="font-mono text-sm text-ink-2">
          {attempt.score} / {attempt.maxScore} · {attempt.pct}% <span className="text-muted">(pass mark {passPct}%)</span>
        </p>
      </div>
      {!passed && <Alert kind="info">Review the feedback below, then try again. Model answers unlock once you pass.</Alert>}
      <ol className="space-y-4">
        {attempt.results.map((r, i) => (
          <li key={r.questionId} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
            <div className="flex items-start justify-between gap-3">
              <p className="font-semibold"><span className="mr-2 font-mono text-xs text-muted">Q{i + 1}</span>{r.prompt}</p>
              <span className="shrink-0 font-mono text-xs text-muted">{r.score ?? 0} / {r.points}</span>
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm text-ink-2">
              <span className="font-semibold text-ink">Your answer: </span>
              {r.yourAnswer.selectedOption ?? r.yourAnswer.text ?? r.yourAnswer.url ?? r.yourAnswer.fileName ?? "(no answer)"}
              {r.yourAnswer.fileUrl && (
                <> — <a className="link" href={r.yourAnswer.fileUrl} target="_blank" rel="noopener noreferrer">view upload</a></>
              )}
            </p>
            {r.feedback && <p className="mt-1 text-sm"><span className="font-semibold">Feedback: </span>{r.feedback}</p>}
            {r.modelAnswer && (
              <div className="mt-2 rounded-sm border border-success/30 bg-success/10 p-3 text-sm">
                <p className="font-semibold text-success">Model answer</p>
                <p className="mt-1 whitespace-pre-wrap">{r.modelAnswer}</p>
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function ReviewBox({ attempt }: { attempt: Attempt }) {
  const request = useMutation(api.assessments.requestReview);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function send() {
    setBusy(true); setErr(null);
    try {
      await request({ attemptId: attempt._id, note: note.trim() || undefined });
      setOpen(false);
    } catch (e) {
      setErr(friendlyError(e, "We couldn't send your review request. Please try again."));
    }
    setBusy(false);
  }

  if (!open) {
    return (
      <button type="button" className="link text-sm" onClick={() => setOpen(true)}>
        Think this was graded unfairly? Ask for a review
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-sm border border-line bg-bg-alt p-3">
      <label htmlFor={`review-${attempt._id}`} className="text-sm font-semibold">What should the teacher look at? (optional)</label>
      <textarea id={`review-${attempt._id}`} className="input" rows={2} maxLength={600}
        value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tell us which answer you'd like reviewed." />
      {err && <Alert>{err}</Alert>}
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary !py-2 text-sm" disabled={busy} onClick={() => void send()}>
          {busy ? "Sending…" : "Send review request"}
        </button>
        <button type="button" className="btn btn-outline !py-2 text-sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

export function AssessmentPanel({ lessonId }: { lessonId: Id<"lessons"> }) {
  const data = useQuery(api.assessments.lessonAssessment, { lessonId });
  const submitAttempt = useMutation(api.assessments.submitAttempt);
  const generateUploadUrl = useMutation(api.assessments.generateUploadUrl);
  const [answers, setAnswers] = useState<Record<string, Draft>>({});
  const [uploads, setUploads] = useState<Record<string, boolean>>({});
  const [uploadErr, setUploadErr] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (data === undefined) return <div className="py-4 text-primary"><Spinner /></div>;
  if (data === null) return <Alert>Sign in to take this lesson's check.</Alert>;
  const questions = data.questions as Question[];
  if (questions.length === 0) {
    return <p className="text-sm text-ink-2">There's no check for this lesson yet. Keep watching and taking notes.</p>;
  }

  const attempts = data.attempts as Attempt[];
  const latest = attempts[0];
  const passPct = data.passPct;
  const inFlight = !!latest && (latest.status === "grading" || latest.status === "pending_review");
  const showForm = !latest || (latest.status === "released" && !latest.passed);
  const uploading = Object.values(uploads).some(Boolean);

  const setAnswer = (qid: string, patch: Partial<Draft>) => {
    setAnswers((prev) => ({ ...prev, [qid]: { ...prev[qid], ...patch } }));
  };

  async function onFile(qid: string, file: File | null) {
    if (!file) {
      setAnswer(qid, { fileId: undefined, fileName: undefined });
      return;
    }
    setUploadErr((p) => ({ ...p, [qid]: null }));
    setUploads((p) => ({ ...p, [qid]: true }));
    try {
      const postUrl = await generateUploadUrl({});
      const res = await fetch(postUrl, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!res.ok) throw new Error("upload failed");
      const body = (await res.json()) as { storageId?: string };
      if (!body.storageId) throw new Error("upload failed");
      setAnswer(qid, { fileId: body.storageId as Id<"_storage">, fileName: file.name });
    } catch (e) {
      setUploadErr((p) => ({ ...p, [qid]: friendlyError(e, "We couldn't upload that file. Please try again.") }));
    } finally {
      setUploads((p) => ({ ...p, [qid]: false }));
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const payload = questions.map((q) => {
        const a = answers[q._id] ?? {};
        if (q.type === "multiple_choice") return { questionId: q._id, optionId: a.optionId };
        if (q.type === "link") return { questionId: q._id, url: a.url ?? "" };
        if (q.type === "screenshot" || q.type === "document") return { questionId: q._id, fileId: a.fileId, fileName: a.fileName };
        return { questionId: q._id, text: a.text ?? "" };
      });
      await submitAttempt({ lessonId, answers: payload });
      setAnswers({});
    } catch (e2) {
      setErr(friendlyError(e2, "We couldn't submit your answers. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-base">Lesson check</h3>
        <p className="mt-1 text-sm text-ink-2">
          Answer every question and submit. Most answers are graded right away; some are reviewed by a teacher. You need {passPct}% to pass.
        </p>
      </div>

      {latest?.status === "grading" && (
        <Alert kind="info">
          <span className="inline-flex items-center gap-2"><Spinner className="h-4 w-4" /> Grading your answers…</span>
        </Alert>
      )}
      {latest?.status === "pending_review" && (
        <Alert kind="info">
          {latest.reviewRequested
            ? "Your review request was sent. A teacher will look at your answers and release the result here."
            : "A teacher is reviewing your answers. Your result will appear here once it is released."}
        </Alert>
      )}
      {latest?.status === "released" && latest.passed !== null && (
        <ResultView attempt={latest} passPct={passPct} />
      )}
      {latest?.status === "released" && <ReviewBox attempt={latest} />}

      {attempts.length > 1 && (
        <div className="text-xs text-muted">
          <p className="font-semibold uppercase tracking-wide">Earlier attempts</p>
          <ul className="mt-1 space-y-1">
            {attempts.slice(1, 4).map((a) => (
              <li key={a._id}>
                Attempt {a.number} · {new Date(a.submittedAt).toLocaleDateString()} ·{" "}
                {a.status === "released" ? `${a.pct}% (${a.passed ? "passed" : "not passed"})` : a.status === "grading" ? "grading" : "in review"}
              </li>
            ))}
          </ul>
        </div>
      )}

      {inFlight && <p className="text-sm text-ink-2">You can submit another attempt once this one has been released.</p>}

      {showForm && (
        <form onSubmit={submit} className="space-y-4">
          {latest?.status === "released" && !latest.passed && <h3 className="text-base">Try again</h3>}
          {questions.map((q, i) => (
            <fieldset key={q._id} className="space-y-3 rounded-md border border-line bg-surface p-4">
              <legend className="sr-only">Question {i + 1}</legend>
              <div className="flex items-start justify-between gap-3">
                <p className="font-semibold">
                  <span className="mr-2 font-mono text-xs text-muted">Q{i + 1}</span>
                  <span>{q.prompt}</span>
                </p>
                <span className="shrink-0 font-mono text-xs text-muted" title={`${TYPE_LABEL[q.type]} · ${q.points} points`}>{q.points} pts</span>
              </div>
              <p className="font-mono text-[.68rem] uppercase tracking-[.16em] text-muted">{TYPE_LABEL[q.type]}</p>
              <AnswerInput
                q={q} index={i} value={answers[q._id] ?? {}}
                onChange={(patch) => setAnswer(q._id, patch)}
                onFile={(file) => void onFile(q._id, file)}
                uploading={!!uploads[q._id]}
                uploadErr={uploadErr[q._id] ?? null}
              />
            </fieldset>
          ))}
          {err && <Alert>{err}</Alert>}
          <div className="flex items-center gap-3">
            <button type="submit" className="btn btn-primary" disabled={busy || uploading}>
              {busy && <Spinner className="h-4 w-4" />}
              {busy ? "Submitting…" : "Submit answers"}
            </button>
            {uploading && <span className="text-xs text-muted">Waiting for uploads…</span>}
          </div>
        </form>
      )}
    </div>
  );
}
