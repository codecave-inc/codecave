import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { errorText } from "../lib/errorText";

const CURRENCIES = ["NGN", "USD", "GHS", "KES", "ZAR", "UGX", "TZS"] as const;
const field: React.CSSProperties = { width: "100%", font: "inherit", padding: ".5rem .65rem", border: "1px solid var(--line)", borderRadius: ".5rem" };
const box: React.CSSProperties = { background: "var(--surface)", border: "1px solid var(--line)", borderRadius: "var(--radius)", padding: "1rem 1.25rem", marginBottom: ".75rem" };

type Form = {
  enabled: boolean;
  currency: string;
  monthlyAmount: string;
  monthlyDays: string;
  yearlyAmount: string;
  yearlyDays: string;
  returnUrl: string;
};

export default function Billing() {
  const data = useQuery(api.billingAdmin.getBillingSettings, {});
  const payments = useQuery(api.billingAdmin.listPayments, {});
  const subscriptions = useQuery(api.billingAdmin.listSubscriptions, {});
  const save = useMutation(api.billingAdmin.saveSettings);
  const revoke = useMutation(api.billingAdmin.revokeSubscription);
  const [f, setF] = useState<Form | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (data && !f) {
      const s = data.settings;
      setF({
        enabled: s.enabled,
        currency: s.currency,
        monthlyAmount: String(s.monthlyAmount),
        monthlyDays: String(s.monthlyDays),
        yearlyAmount: String(s.yearlyAmount),
        yearlyDays: String(s.yearlyDays),
        returnUrl: s.returnUrl,
      });
    }
  }, [data, f]);

  if (data === undefined || payments === undefined || subscriptions === undefined || !f) {
    return <p className="muted">Loading…</p>;
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => (x ? { ...x, [k]: v } : x));

  async function onSave() {
    if (!f) return;
    setBusy(true); setMsg(null);
    try {
      await save({
        enabled: f.enabled,
        currency: f.currency as (typeof CURRENCIES)[number],
        monthlyAmount: Number(f.monthlyAmount),
        monthlyDays: Number(f.monthlyDays),
        yearlyAmount: Number(f.yearlyAmount),
        yearlyDays: Number(f.yearlyDays),
        returnUrl: f.returnUrl,
      });
      setMsg({ ok: true, text: "Saved. Plans and checkout now use these settings." });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
    setBusy(false);
  }

  const row = (label: string, el: React.ReactNode, hint?: string) => (
    <div className="settings-row">
      <label>{label}</label>
      {el}
      {hint && <p className="muted">{hint}</p>}
    </div>
  );

  return (
    <div>
      <h1>Billing (Pro)</h1>
      <p className="muted">
        Owner only. Flutterwave keys are never shown or stored here: set them in Convex → Settings → Environment Variables.
      </p>

      {msg && <p role="status" style={{ color: msg.ok ? "#15803d" : "#b91c1c" }}>{msg.text}</p>}

      <div style={box}>
        <h2 style={{ fontSize: "1rem", marginBottom: ".5rem" }}>Flutterwave setup</h2>
        <p className="muted" style={{ margin: 0 }}>
          Key status: <b>{data.keys.secret ? `set (${data.mode} mode)` : "missing"}</b> · Webhook secret hash: <b>{data.keys.webhookHash ? "set" : "missing"}</b>
        </p>
        {!data.keys.secret && (
          <p className="muted">Add <code>FLUTTERWAVE_SECRET_KEY</code> (test key starts <code>FLWSECK_TEST</code>) to the Convex environment.</p>
        )}
        {!data.keys.webhookHash && (
          <p className="muted">Add <code>FLUTTERWAVE_WEBHOOK_HASH</code> (the secret hash you choose in Flutterwave) to the Convex environment.</p>
        )}
        <p className="muted" style={{ margin: ".5rem 0 0" }}>
          Webhook URL for Flutterwave: {data.webhookUrl ? <code>{data.webhookUrl}</code> : "set CONVEX_SITE_URL first"}
        </p>
        <p className="muted" style={{ margin: ".25rem 0 0" }}>
          Return URL learners come back to: <code>{data.effectiveReturnUrl ?? "(not configured — set LMS_URL/SITE_URL or the field below)"}</code>
        </p>
      </div>

      <div className="settings-list">
        {row("Pro subscriptions are open", (
          <label style={{ fontWeight: 400 }}>
            <input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Allow learners to start a Flutterwave checkout
          </label>
        ))}
        {row("Currency", (
          <div className="settings-row__input">
            <select value={f.currency} onChange={(e) => set("currency", e.target.value)}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        ))}
        {row("Monthly price (major units)", <input value={f.monthlyAmount} onChange={(e) => set("monthlyAmount", e.target.value)} />, "For example 5000 for ₦5,000. Up to 2 decimal places.")}
        {row("Monthly duration (days)", <input value={f.monthlyDays} onChange={(e) => set("monthlyDays", e.target.value)} />)}
        {row("Yearly price (major units)", <input value={f.yearlyAmount} onChange={(e) => set("yearlyAmount", e.target.value)} />)}
        {row("Yearly duration (days)", <input value={f.yearlyDays} onChange={(e) => set("yearlyDays", e.target.value)} />)}
        {row("Return URL (optional)", <input value={f.returnUrl} placeholder="https://lms.example.com/billing/return" onChange={(e) => set("returnUrl", e.target.value)} />, "Leave blank to use LMS_URL or SITE_URL + /billing/return. Must point to the learner app's /billing/return page.")}
      </div>

      <div style={{ display: "flex", gap: ".6rem", margin: "1rem 0" }}>
        <button className="btn btn-primary" disabled={busy} onClick={onSave}>Save billing settings</button>
      </div>

      <h2 style={{ fontSize: "1.1rem", marginTop: "1.5rem" }}>Subscriptions</h2>
      {subscriptions.length === 0 ? <p className="muted">No subscriptions yet.</p> : (
        <table>
          <thead><tr><th>Learner</th><th>Plan</th><th>Status</th><th>Current period ends</th><th /></tr></thead>
          <tbody>
            {subscriptions.map((s: any) => (
              <tr key={s._id}>
                <td>{s.userName}<br /><span className="muted">{s.userEmail}</span></td>
                <td>{s.planId}</td>
                <td>{s.status}</td>
                <td>{new Date(s.currentPeriodEnd).toLocaleString()}</td>
                <td>
                  {s.status === "active" && (
                    <button className="link-btn link-btn--danger" onClick={async () => {
                      setErr(null);
                      const reason = prompt("Reason for revoking this subscription (shown in the audit log)?");
                      if (!reason) return;
                      try { await revoke({ subscriptionId: s._id, reason }); } catch (e) { setErr(errorText(e)); }
                    }}>Revoke</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {err && <p className="form-error">{err}</p>}

      <h2 style={{ fontSize: "1.1rem", marginTop: "1.5rem" }}>Recent payments</h2>
      {payments.length === 0 ? <p className="muted">No payments yet.</p> : (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>Date</th><th>Learner</th><th>Plan</th><th>Amount</th><th>Status</th><th>Reference</th><th>Flutterwave ID</th></tr></thead>
            <tbody>
              {payments.map((p: any) => (
                <tr key={p._id}>
                  <td>{new Date(p.createdAt).toLocaleString()}</td>
                  <td>{p.userName}<br /><span className="muted">{p.userEmail}</span></td>
                  <td>{p.planLabel}</td>
                  <td>{p.currency} {p.amount.toLocaleString()}</td>
                  <td>{p.status}{p.failureReason ? <><br /><span className="muted">{p.failureReason}</span></> : null}</td>
                  <td><code>{p.txRef}</code></td>
                  <td>{p.providerTransactionId ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
