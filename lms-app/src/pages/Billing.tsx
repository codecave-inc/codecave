import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAction, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { friendlyError } from "../lib/errors";
import { Alert, Spinner } from "../components/ui";

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

export function Billing() {
  const data = useQuery(api.billing.myBilling, {});
  const me = useQuery(api.profiles.me, {});
  const checkout = useAction(api.billing.createCheckout);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function start(planId: "monthly" | "yearly") {
    setErr(null);
    setBusyPlan(planId);
    try {
      const r = await checkout({ planId });
      window.location.assign(r.url);
    } catch (e) {
      setErr(friendlyError(e, "We couldn't start checkout just now. Please try again."));
      setBusyPlan(null);
    }
  }

  if (data === undefined || me === undefined) {
    return <main className="mx-auto max-w-4xl px-5 py-10"><div className="grid min-h-[40vh] place-items-center text-primary"><Spinner className="h-8 w-8" /></div></main>;
  }
  if (data === null) {
    return <main className="mx-auto max-w-4xl px-5 py-10"><Alert>Please sign in to manage your Pro membership.</Alert></main>;
  }

  const sub = data.subscription;
  const active = !!sub && sub.active;
  const openAccessOnly = !!me?.isPro && !active;
  const activePlan = data.plans.find((p) => p.id === sub?.planId);

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <p className="font-mono text-xs uppercase tracking-[.2em] text-primary">CodeCave Academy</p>
      <h1 className="mt-2 text-3xl sm:text-4xl">Pro membership</h1>
      <p className="mt-3 max-w-2xl text-ink-2">
        Go Pro to unlock every professional lesson and get more Kody messages each day.
      </p>

      {active && sub ? (
        <section className="mt-6 rounded-md border border-success/40 bg-success/10 p-5">
          <p className="font-mono text-xs uppercase tracking-[.2em] text-success">Pro is active</p>
          <p className="mt-1 text-lg font-semibold">
            {activePlan?.label ?? (sub.planId === "yearly" ? "Pro Yearly" : "Pro Monthly")}
          </p>
          <p className="mt-1 text-sm text-ink-2">Your Pro access is active until {formatDate(sub.currentPeriodEnd)}.</p>
          <p className="mt-2 text-xs text-muted">Renewing before then adds the new days to the end of your current period.</p>
        </section>
      ) : openAccessOnly ? (
        <section className="mt-6 rounded-md border border-primary/30 bg-primary/10 p-5">
          <p className="font-semibold">Pro lessons are currently open to everyone.</p>
          <p className="mt-1 text-sm text-ink-2">You don't need a subscription right now. You can still support us by subscribing below.</p>
        </section>
      ) : sub && sub.status === "revoked" ? (
        <section className="mt-6 rounded-md border border-danger/40 bg-danger/10 p-5">
          <p className="font-semibold text-danger">Your Pro subscription was revoked.</p>
          <p className="mt-1 text-sm text-ink-2">If you think this is a mistake, please contact support.</p>
        </section>
      ) : sub && sub.status === "expired" ? (
        <section className="mt-6 rounded-md border border-line bg-surface p-5">
          <p className="font-semibold">Your Pro subscription has ended.</p>
          <p className="mt-1 text-sm text-ink-2">It ended on {formatDate(sub.currentPeriodEnd)}. Renew below to unlock Pro lessons again.</p>
        </section>
      ) : null}

      {!data.purchasesOpen && (
        <div className="mt-6">
          <Alert kind="info">
            {data.enabled
              ? "Payments are being set up. Please check back soon."
              : "Pro subscriptions aren't open yet. Please check back soon."}
          </Alert>
        </div>
      )}
      {err && <div className="mt-6"><Alert>{err}</Alert></div>}

      <section className="mt-8 grid gap-5 sm:grid-cols-2">
        {data.plans.map((p) => {
          const isCurrent = active && sub?.planId === p.id;
          return (
            <div key={p.id} className={`flex flex-col rounded-md border bg-surface p-6 shadow-sm ${isCurrent ? "border-primary" : "border-line"}`}>
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-xl">{p.label}</h2>
                {isCurrent && <span className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">Current</span>}
              </div>
              <p className="mt-4 font-display text-3xl font-semibold">
                {money(p.amount, p.currency)}
              </p>
              <p className="mt-1 font-mono text-xs text-muted">{p.days} days of Pro</p>
              <p className="mt-3 flex-1 text-sm text-ink-2">{p.description}</p>
              <button
                type="button"
                className="btn btn-primary mt-5 w-full"
                disabled={!data.purchasesOpen || busyPlan !== null}
                onClick={() => void start(p.id)}
              >
                {busyPlan === p.id && <Spinner className="h-4 w-4" />}
                {busyPlan === p.id ? "Opening checkout…" : isCurrent ? `Add ${p.days} more days` : "Subscribe with Flutterwave"}
              </button>
            </div>
          );
        })}
      </section>

      <section className="mt-8 rounded-md border border-line bg-surface p-5">
        <h2 className="text-lg">What Pro includes</h2>
        <ul className="mt-3 space-y-1 text-sm text-ink-2">
          <li>• Every Pro lesson in all professional courses</li>
          <li>• More Kody messages every day</li>
          <li>• Your progress, notes and certificates stay on your account</li>
        </ul>
        <p className="mt-3 text-xs text-muted">Payments are processed securely by Flutterwave. Prices are shown in {data.currency}.</p>
      </section>

      {data.payments.length > 0 && (
        <section className="mt-8">
          <h2 className="text-lg">Recent payments</h2>
          <div className="mt-3 overflow-x-auto rounded-md border border-line bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="bg-bg-alt font-mono text-xs uppercase tracking-wide text-muted">
                <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Plan</th><th className="px-3 py-2">Amount</th><th className="px-3 py-2">Status</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody>
                {data.payments.map((p) => (
                  <tr key={p._id} className="border-t border-line">
                    <td className="px-3 py-2">{new Date(p.createdAt).toLocaleDateString()}</td>
                    <td className="px-3 py-2">{p.planLabel}</td>
                    <td className="px-3 py-2">{money(p.amount, p.currency)}</td>
                    <td className="px-3 py-2 capitalize">{p.status}</td>
                    <td className="px-3 py-2 text-right">
                      {p.status === "pending" && p.checkoutUrl && (
                        <a className="link" href={p.checkoutUrl}>Complete payment →</a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}

export function BillingReturn() {
  const [params] = useSearchParams();
  const txRef = params.get("tx_ref") ?? "";
  const verify = useAction(api.billing.verifyPayment);
  const [state, setState] = useState<{
    phase: "checking" | "successful" | "pending" | "failed" | "error";
    message?: string;
    endsAt?: number;
  }>({ phase: txRef ? "checking" : "error", message: txRef ? undefined : "This page is missing a payment reference." });
  const started = useRef(false);

  async function check() {
    if (!txRef) return;
    setState({ phase: "checking" });
    try {
      const r = await verify({ txRef });
      setState({ phase: r.status, endsAt: r.endsAt });
    } catch (e) {
      setState({ phase: "error", message: friendlyError(e, "We couldn't confirm that payment just now. Please check again.") });
    }
  }

  useEffect(() => {
    if (!txRef || started.current) return;
    started.current = true;
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txRef]);

  return (
    <main className="mx-auto max-w-xl px-5 py-14">
      <p className="font-mono text-xs uppercase tracking-[.2em] text-primary">CodeCave Academy</p>
      <h1 className="mt-2 text-3xl">Confirming your payment</h1>

      <div className="mt-6">
        {state.phase === "checking" && (
          <div className="flex items-center gap-3 rounded-md border border-line bg-surface p-5 text-ink-2">
            <Spinner className="h-5 w-5" /> Confirming your payment with Flutterwave…
          </div>
        )}
        {state.phase === "successful" && (
          <Alert kind="success">
            Payment confirmed — Pro is active{state.endsAt ? ` until ${formatDate(state.endsAt)}` : ""}. Thank you!
          </Alert>
        )}
        {state.phase === "pending" && (
          <Alert kind="info">
            We haven't received Flutterwave's confirmation yet. If you completed the payment, wait a moment and check again.
          </Alert>
        )}
        {state.phase === "failed" && (
          <Alert>That payment wasn't completed, so you haven't been charged. You can try again from the Pro page.</Alert>
        )}
        {state.phase === "error" && <Alert>{state.message ?? "We couldn't confirm that payment."}</Alert>}
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        {state.phase === "pending" && (
          <button type="button" className="btn btn-primary" onClick={() => void check()}>Check again</button>
        )}
        <Link to="/billing" className="btn btn-outline">Back to Pro</Link>
        <Link to="/" className="btn btn-outline">Home</Link>
      </div>
    </main>
  );
}
