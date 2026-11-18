import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { errorText } from "../lib/errorText";

type Tab = "questions" | "queue" | "certificates";
const TYPES = ["multiple_choice", "short_answer", "list", "paragraph", "link", "screenshot", "document"] as const;
const box: React.CSSProperties = { background: "var(--surface)", border: "1px solid var(--line)", borderRadius: "var(--radius)", padding: "1rem 1.25rem", marginBottom: ".75rem" };
const field: React.CSSProperties = { width: "100%", font: "inherit", padding: ".5rem .65rem", border: "1px solid var(--line)", borderRadius: ".5rem" };

export default function Assessments({ canManageSite }: { canManageSite: boolean }) {
  const [tab, setTab] = useState<Tab>("questions");
  const pending = useQuery(api.assessmentAdmin.queue, {});
  return (
    <div>
      <h1>Assessments</h1>
      <p className="muted">Draft questions with AI, approve them, review flagged answers and manage certificates.</p>
      <div className="tab-row">
        <button className={`tab ${tab === "questions" ? "is-active" : ""}`} onClick={() => setTab("questions")}>Questions</button>
        <button className={`tab ${tab === "queue" ? "is-active" : ""}`} onClick={() => setTab("queue")}>Grading queue{pending && pending.length > 0 ? ` (${pending.length})` : ""}</button>
        {canManageSite && <button className={`tab ${tab === "certificates" ? "is-active" : ""}`} onClick={() => setTab("certificates")}>Certificates</button>}
      </div>
      {tab === "questions" && <Questions />}
      {tab === "queue" && <Queue />}
      {tab === "certificates" && canManageSite && <Certificates />}
    </div>
  );
}

// ------------------------------------------------------------------ questions

function Questions() {
  const courses = useQuery(api.courseAdmin.listCourses, {});
  const [courseId, setCourseId] = useState<Id<"courses"> | "">("");
  const [lessonId, setLessonId] = useState<Id<"lessons"> | "">("");
  const tree = useQuery(api.courseAdmin.getCourseTree, courseId ? { courseId } : "skip");
  const list = useQuery(api.assessmentAdmin.listQuestions, lessonId ? { lessonId } : "skip");
  const generate = useAction(api.assessmentAdmin.generate);
  const [count, setCount] = useState("4");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  async function onGenerate() {
    if (!lessonId) return;
    setBusy(true); setMsg({ ok: true, text: "Writing questions… this can take up to a minute." });
    try { const r = await generate({ lessonId, count: Number(count) }); setMsg({ ok: true, text: `${r.added} draft question(s) added below. Review, edit and approve them.` }); }
    catch (e) { setMsg({ ok: false, text: errorText(e) }); }
    setBusy(false);
  }

  return (
    <div>
      <div style={{ display: "flex", gap: ".6rem", flexWrap: "wrap", marginBottom: "1rem" }}>
        <select style={{ ...field, width: "auto" }} value={courseId} onChange={(e) => { setCourseId(e.target.value as Id<"courses">); setLessonId(""); }}>
          <option value="">Choose a course…</option>
          {courses?.map((c) => <option key={c._id} value={c._id}>{c.title}</option>)}
        </select>
        <select style={{ ...field, width: "auto" }} value={lessonId} disabled={!tree} onChange={(e) => setLessonId(e.target.value as Id<"lessons">)}>
          <option value="">Choose a lesson…</option>
          {tree?.lessons.map((l) => <option key={l._id} value={l._id}>{l.number}. {l.title}</option>)}
        </select>
      </div>
      {lessonId && (
        <>
          <div style={{ display: "flex", gap: ".6rem", alignItems: "center", flexWrap: "wrap", marginBottom: "1rem" }}>
            <button className="btn btn-primary" disabled={busy} onClick={onGenerate}>Generate with AI</button>
            <label className="muted">How many <select value={count} onChange={(e) => setCount(e.target.value)}>{[3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></label>
            <button className="btn" onClick={() => setAdding(true)} disabled={adding}>Add a question myself</button>
          </div>
          <p className="muted">AI uses the lesson's transcript, so upload that first. Students only see questions you have <b>approved</b>. Students never see the grading guide or model answer until they pass.</p>
          {msg && <p role="status" style={{ color: msg.ok ? "#15803d" : "#b91c1c" }}>{msg.text}</p>}
          {adding && <QuestionForm lessonId={lessonId} onDone={() => setAdding(false)} />}
          {list?.map((q) => <QuestionForm key={q._id} lessonId={lessonId} q={q} />)}
          {list?.length === 0 && !adding && <p className="muted">No questions yet.</p>}
        </>
      )}
    </div>
  );
}

function QuestionForm({ lessonId, q, onDone }: { lessonId: Id<"lessons">; q?: any; onDone?: () => void }) {
  const save = useMutation(api.assessmentAdmin.saveQuestion);
  const approve = useMutation(api.assessmentAdmin.setApproval);
  const del = useMutation(api.assessmentAdmin.deleteQuestion);
  const [f, setF] = useState({
    type: (q?.type ?? "short_answer") as (typeof TYPES)[number], prompt: q?.prompt ?? "", options: (q?.options ?? []).map((o: any) => o.text).join("\n"),
    correctIndex: String(Math.max(0, (q?.options ?? []).findIndex((o: any) => o.id === q?.correctOptionId))), rubric: q?.rubric ?? "", modelAnswer: q?.modelAnswer ?? "",
    points: String(q?.points ?? 20), reviewMode: (q?.reviewMode ?? "ai") as "ai" | "ai_then_admin" | "admin_only",
  });
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const set = (k: keyof typeof f, v: string) => { setF((x) => ({ ...x, [k]: v })); setOk(false); };
  const approved = q?.status === "approved";

  async function onSave() {
    setErr(null);
    try {
      await save({
        questionId: q?._id, lessonId, type: f.type, prompt: f.prompt,
        options: f.type === "multiple_choice" ? f.options.split("\n") : undefined, correctIndex: f.type === "multiple_choice" ? Number(f.correctIndex) : undefined,
        rubric: f.rubric, modelAnswer: f.modelAnswer, points: Number(f.points), reviewMode: f.reviewMode,
      });
      setOk(true); onDone?.();
    } catch (e) { setErr(errorText(e)); }
  }

  return (
    <div style={{ ...box, borderLeft: `4px solid ${approved ? "#15803d" : "#d97706"}` }}>
      <p className="muted" style={{ margin: "0 0 .5rem" }}>{q ? `${approved ? "Approved" : "Draft (students can't see it)"}${q.generatedByAi ? " · written by AI" : ""}` : "New question"}</p>
      <div style={{ display: "grid", gap: ".5rem" }}>
        <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap" }}>
          <select style={{ ...field, width: "auto" }} value={f.type} onChange={(e) => set("type", e.target.value)}>{TYPES.map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}</select>
          <label className="muted">Points <input style={{ ...field, width: "5rem" }} value={f.points} onChange={(e) => set("points", e.target.value)} /></label>
          <select style={{ ...field, width: "auto" }} value={f.reviewMode} onChange={(e) => set("reviewMode", e.target.value)}>
            <option value="ai">AI grades instantly</option><option value="ai_then_admin">AI first, then a person checks</option><option value="admin_only">A person grades</option>
          </select>
        </div>
        <label className="muted">Question<textarea style={field} rows={2} value={f.prompt} onChange={(e) => set("prompt", e.target.value)} /></label>
        {f.type === "multiple_choice" && (
          <>
            <label className="muted">Options (one per line, 3 to 5)<textarea style={field} rows={4} value={f.options} onChange={(e) => set("options", e.target.value)} /></label>
            <label className="muted">Correct option (number)<input style={{ ...field, width: "6rem" }} value={Number(f.correctIndex) + 1} onChange={(e) => set("correctIndex", String(Math.max(0, Number(e.target.value) - 1)))} /></label>
          </>
        )}
        <label className="muted">Grading guide (private: what a good answer must contain)<textarea style={field} rows={3} value={f.rubric} onChange={(e) => set("rubric", e.target.value)} /></label>
        <label className="muted">Model answer (shown to students only after they pass)<textarea style={field} rows={2} value={f.modelAnswer} onChange={(e) => set("modelAnswer", e.target.value)} /></label>
      </div>
      {err && <p className="form-error">{err}</p>}
      <div className="row-actions" style={{ marginTop: ".6rem" }}>
        <button className="btn btn-primary" onClick={onSave}>{ok ? "Saved ✓" : "Save"}</button>
        {q && <button className="btn" onClick={async () => { setErr(null); try { await approve({ questionId: q._id, approved: !approved }); } catch (e) { setErr(errorText(e)); } }}>{approved ? "Unapprove" : "Approve for students"}</button>}
        {q && <button className="link-btn link-btn--danger" onClick={async () => { if (confirm("Delete this question?")) await del({ questionId: q._id }); }}>Delete</button>}
        {!q && <button className="link-btn" onClick={onDone}>Cancel</button>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ queue

function Queue() {
  const items = useQuery(api.assessmentAdmin.queue, {});
  if (items === undefined) return <p className="muted">Loading…</p>;
  if (items.length === 0) return <p className="muted">Nothing is waiting for review.</p>;
  return <div>{items.map((a) => <AttemptCard key={a.attemptId} a={a} />)}</div>;
}

function AttemptCard({ a }: { a: any }) {
  const grade = useMutation(api.assessmentAdmin.gradeAnswer);
  const resolve = useMutation(api.assessmentAdmin.resolveAttempt);
  const [err, setErr] = useState<string | null>(null);
  const [vals, setVals] = useState<Record<string, { score: string; feedback: string }>>({});
  const v = (it: any) => vals[it.answerId] ?? { score: String(it.score ?? ""), feedback: it.feedback ?? "" };
  return (
    <div style={box}>
      <p><b>{a.student}</b> · {a.lessonTitle} · attempt {a.number}{a.reviewRequested && <span style={{ color: "#b45309" }}> · student asked for a review{a.reviewNote ? `: "${a.reviewNote}"` : ""}</span>}</p>
      {a.items.map((it: any, i: number) => (
        <div key={it.answerId} style={{ borderTop: "1px solid var(--line)", paddingTop: ".6rem", marginTop: ".6rem" }}>
          <p style={{ margin: 0 }}><b>Q{i + 1} ({it.type.replace("_", " ")}):</b> {it.prompt}</p>
          <p className="muted" style={{ margin: ".2rem 0" }}>Guide: {it.rubric}</p>
          <p style={{ margin: ".2rem 0" }}>
            <b>Answer:</b> {it.text ?? (it.optionId && it.options ? it.options.find((o: any) => o.id === it.optionId)?.text : null) ?? ""}
            {it.url && <a href={it.url} target="_blank" rel="noopener noreferrer"> {it.url}</a>}
            {it.fileUrl && <a href={it.fileUrl} target="_blank" rel="noopener noreferrer"> {it.fileName ?? "file"}</a>}
          </p>
          <p className="muted" style={{ margin: ".2rem 0" }}>
            {it.status === "needs_review" ? <b style={{ color: "#b45309" }}>Needs your grade. </b> : "Graded. "}
            {it.gradedBy ? `By ${it.gradedBy}. ` : ""}{it.confidence !== null ? `Confidence ${Math.round(it.confidence * 100)}%. ` : ""}{it.flags.length ? `Flags: ${it.flags.join(", ")}.` : ""}
          </p>
          <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap", alignItems: "flex-start" }}>
            <label className="muted">Score / {it.max}<input style={{ ...field, width: "5rem" }} value={v(it).score} onChange={(e) => setVals((x) => ({ ...x, [it.answerId]: { ...v(it), score: e.target.value } }))} /></label>
            <label className="muted" style={{ flex: 1, minWidth: "14rem" }}>Feedback to the student<textarea style={field} rows={2} value={v(it).feedback} onChange={(e) => setVals((x) => ({ ...x, [it.answerId]: { ...v(it), feedback: e.target.value } }))} /></label>
            <button className="btn" style={{ marginTop: "1.3rem" }} onClick={async () => { setErr(null); try { await grade({ answerId: it.answerId, score: Number(v(it).score), feedback: v(it).feedback }); } catch (e) { setErr(errorText(e)); } }}>Save grade</button>
          </div>
        </div>
      ))}
      {err && <p className="form-error">{err}</p>}
      <div style={{ marginTop: ".8rem" }}>
        <button className="btn btn-primary" onClick={async () => { setErr(null); try { await resolve({ attemptId: a.attemptId }); } catch (e) { setErr(errorText(e)); } }}>Finish review and release result</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ certificates

function Certificates() {
  const rows = useQuery(api.certificates.listAll, {});
  const revoke = useMutation(api.certificates.setRevoked);
  const [err, setErr] = useState<string | null>(null);
  if (rows === undefined) return <p className="muted">Loading…</p>;
  return (
    <div>
      {err && <p className="form-error">{err}</p>}
      {rows.length === 0 ? <p className="muted">No certificates issued yet.</p> : (
        <table>
          <thead><tr><th>Name</th><th>Course</th><th>Issued</th><th>ID</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c._id}>
                <td>{c.displayName}</td><td>{c.courseTitle}</td><td>{new Date(c.issuedAt).toLocaleDateString()}</td><td><code>{c.code}</code></td>
                <td>{c.status}{c.revokedReason ? ` (${c.revokedReason})` : ""}</td>
                <td>
                  <button className="link-btn" onClick={async () => {
                    setErr(null);
                    try {
                      if (c.status === "active") { const reason = prompt("Reason for revoking (shown in the audit log)?"); if (reason) await revoke({ certificateId: c._id, revoked: true, reason }); }
                      else await revoke({ certificateId: c._id, revoked: false, reason: "" });
                    } catch (e) { setErr(errorText(e)); }
                  }}>{c.status === "active" ? "Revoke" : "Restore"}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
