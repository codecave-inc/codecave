import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { friendlyError } from "../lib/errors";
import { Alert, Spinner } from "./ui";

/** Course page card: progress towards the certificate, and the claim form once eligible. */
export function CertificateCard({ courseId }: { courseId: Id<"courses"> }) {
  const status = useQuery(api.certificates.courseStatus, { courseId });
  const me = useQuery(api.profiles.me, {});
  const claim = useMutation(api.certificates.claim);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (status === undefined) return null;
  if (status === null) return null;
  const cert = status.certificate;
  if (!status.certificatesEnabled && !cert) return null;
  if (!cert && status.requirements.length === 0) return null;

  if (cert) {
    return (
      <section className="mt-6 rounded-md border border-line bg-surface px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-xs uppercase tracking-[.2em] text-primary">Certificate</p>
            {cert.status === "active" ? (
              <p className="mt-1 font-semibold">You've earned a certificate for this course.</p>
            ) : (
              <p className="mt-1 font-semibold text-danger">Your certificate has been revoked{cert.revokedReason ? `: ${cert.revokedReason}` : "."}</p>
            )}
            <p className="mt-0.5 font-mono text-xs text-muted">Code {cert.code}</p>
          </div>
          <Link to={`/certificates/${cert.code}`} className="btn btn-outline !py-2 text-sm">View certificate →</Link>
        </div>
      </section>
    );
  }

  const passed = status.requirements.filter((r) => r.passed).length;
  const total = status.requirements.length;
  const displayName = name ?? me?.name ?? "";

  async function onClaim(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await claim({ courseId, displayName: displayName.trim() || undefined });
    } catch (e2) {
      setErr(friendlyError(e2, "We couldn't issue your certificate just now. Please try again."));
    }
    setBusy(false);
  }

  return (
    <section className="mt-6 space-y-4 rounded-md border border-line bg-surface px-5 py-4 shadow-sm">
      <div>
        <p className="font-mono text-xs uppercase tracking-[.2em] text-primary">Certificate</p>
        <h2 className="mt-1 text-lg">Earn a certificate</h2>
        <p className="mt-1 text-sm text-ink-2">
          Pass the lesson check on every assessed lesson to unlock your CodeCave Academy certificate.
        </p>
      </div>
      <ul className="space-y-1 text-sm">
        {status.requirements.map((r) => (
          <li key={r.lessonId} className={r.passed ? "text-success" : "text-ink-2"}>
            <span aria-hidden="true" className="mr-1.5">{r.passed ? "✓" : "○"}</span>
            Lesson {r.number}: {r.lessonTitle}
            {r.passed ? " — passed" : r.bestPct > 0 ? ` — best ${r.bestPct}%` : ""}
          </li>
        ))}
      </ul>
      {status.ready ? (
        <form onSubmit={onClaim} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="cert-name" className="block text-sm font-semibold">Name on your certificate</label>
            <input id="cert-name" className="input max-w-md" value={displayName} maxLength={100}
              onChange={(e) => setName(e.target.value)} placeholder="Your full name" />
          </div>
          {err && <Alert>{err}</Alert>}
          <button type="submit" className="btn btn-primary" disabled={busy || displayName.trim().length < 2}>
            {busy && <Spinner className="h-4 w-4" />}
            {busy ? "Issuing…" : "Claim certificate"}
          </button>
        </form>
      ) : (
        <p className="font-mono text-xs text-muted">{passed} of {total} lesson checks passed</p>
      )}
    </section>
  );
}
