import { Link, useParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { Alert, Spinner } from "../components/ui";
import { NotFoundBody } from "./Placeholders";

export function MyCertificates() {
  const rows = useQuery(api.certificates.myCertificates, {});
  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <p className="font-mono text-xs uppercase tracking-[.2em] text-primary">CodeCave Academy</p>
      <h1 className="mt-2 text-3xl sm:text-4xl">My certificates</h1>
      <p className="mt-3 max-w-2xl text-ink-2">Certificates you've earned by passing the lesson checks in a course.</p>

      {rows === undefined ? (
        <div className="mt-8 text-primary"><Spinner /></div>
      ) : rows.length === 0 ? (
        <div className="mt-8 rounded-md border border-line bg-surface p-6 text-sm text-ink-2">
          You haven't earned a certificate yet. Open a course and pass its lesson checks to get one.{" "}
          <Link to="/" className="link">Browse courses</Link>
        </div>
      ) : (
        <ul className="mt-8 space-y-4">
          {rows.map((c) => (
            <li key={c._id} className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-line bg-surface px-5 py-4 shadow-sm">
              <div>
                <p className="font-semibold">{c.courseTitle}</p>
                <p className="mt-0.5 font-mono text-xs text-muted">
                  {c.code} · issued {new Date(c.issuedAt).toLocaleDateString()}
                </p>
                {c.status === "revoked" && (
                  <p className="mt-1 text-sm text-danger">Revoked{c.revokedReason ? `: ${c.revokedReason}` : ""}</p>
                )}
              </div>
              <Link to={`/certificates/${c.code}`} className="btn btn-outline !py-2 text-sm">View →</Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export function CertificateView() {
  const { code = "" } = useParams();
  const cert = useQuery(api.certificates.getByCode, { code });

  if (cert === undefined) {
    return <main className="mx-auto max-w-3xl px-5 py-10"><div className="grid min-h-[40vh] place-items-center text-primary"><Spinner className="h-8 w-8" /></div></main>;
  }
  if (cert === null) return <NotFoundBody />;

  const active = cert.status === "active";
  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <Link to="/certificates" className="link text-sm">← My certificates</Link>
      <article className="mt-6 rounded-lg border-2 border-primary/40 bg-surface p-8 text-center shadow-md">
        <p className="font-mono text-xs uppercase tracking-[.25em] text-primary">CodeCave Academy</p>
        <h1 className="mt-4 text-3xl">Certificate of completion</h1>
        <p className="mt-6 text-sm text-muted">This certifies that</p>
        <p className="mt-2 font-display text-3xl font-semibold">{cert.displayName}</p>
        <p className="mt-6 text-sm text-muted">has successfully completed</p>
        <p className="mt-2 text-xl font-semibold">{cert.courseTitle}</p>
        <div className="mx-auto mt-8 grid max-w-md gap-2 border-t border-line pt-5 font-mono text-xs text-ink-2 sm:grid-cols-2">
          <p>Issued: {new Date(cert.issuedAt).toLocaleDateString()}</p>
          <p>Certificate ID: {cert.code}</p>
        </div>
      </article>
      {active ? (
        <div className="mt-4"><Alert kind="success">This certificate is active and verified.</Alert></div>
      ) : (
        <div className="mt-4">
          <Alert>This certificate has been revoked{cert.revokedReason ? `: ${cert.revokedReason}` : "."}</Alert>
        </div>
      )}
    </main>
  );
}
