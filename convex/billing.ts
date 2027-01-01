import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalAction, internalMutation, internalQuery, query } from "./_generated/server";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { currentUser } from "./entitlements";
import { rateLimiter } from "./rateLimits";
import { logAudit } from "./permissions";
import { fail } from "./validation";
import { keyConfigured, loadBillingSettings, planFor, planIdValidator, returnUrlFor, secretKey } from "./billingPlans";

/**
 * Pro subscriptions paid through Flutterwave Standard Checkout.
 *
 *  createCheckout (action)   snapshots the plan into a pending payment, asks
 *                            Flutterwave for a hosted checkout link.
 *  verifyPayment (action)    the return page calls this; it always re-checks
 *                            the transaction with Flutterwave before granting Pro.
 *  /billing/flutterwave      HTTP webhook (convex/http.ts) verifies the secret
 *                            hash and schedules verifyByWebhook, which does the
 *                            same server-side check. Both paths are idempotent.
 */

const FLW_API = "https://api.flutterwave.com/v3";
const DAY_MS = 24 * 60 * 60 * 1000;
const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type ProviderTx = { id: string; txRef: string; status: string; amount: number; currency: string };

async function flutterwaveVerifyByReference(txRef: string, key: string): Promise<ProviderTx | null> {
  let res: Response;
  try {
    res = await fetch(`${FLW_API}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`, {
      headers: { Authorization: `Bearer ${key}`, accept: "application/json" },
    });
  } catch (e) {
    console.error("Flutterwave verify failed:", e instanceof Error ? e.message : e);
    return null;
  }
  let body: any;
  try {
    body = await res.json();
  } catch {
    return null;
  }
  if (!res.ok || !body || body.status !== "success" || !body.data) return null;
  const d = body.data;
  if (typeof d.tx_ref !== "string" || d.tx_ref !== txRef) return null;
  return {
    id: String(d.id ?? ""),
    txRef: d.tx_ref,
    status: typeof d.status === "string" ? d.status.toLowerCase() : "",
    amount: Number(d.amount),
    currency: typeof d.currency === "string" ? d.currency.toUpperCase() : "",
  };
}

async function verifyWithProvider(ctx: ActionCtx, payment: Doc<"payments">): Promise<{ status: "successful" | "pending" | "failed"; endsAt?: number }> {
  if (payment.status === "successful") return { status: "successful", endsAt: payment.subscriptionEndsAt };
  if (payment.status === "failed") return { status: "failed" };
  const key = secretKey();
  if (!key) return { status: "pending" };
  const tx = await flutterwaveVerifyByReference(payment.txRef, key);
  if (!tx) return { status: "pending" };
  if (tx.status === "successful") {
    const result: { ok: boolean; already?: boolean; subscriptionEndsAt?: number } = await ctx.runMutation(internal.billing.fulfillPayment, {
      txRef: payment.txRef,
      providerTransactionId: tx.id,
      providerAmount: tx.amount,
      providerCurrency: tx.currency,
      providerStatus: tx.status,
    });
    if (result.ok) return { status: "successful", ...(result.subscriptionEndsAt !== undefined ? { endsAt: result.subscriptionEndsAt } : {}) };
    console.error(`Flutterwave verification did not match payment ${payment.txRef}`);
    return { status: "pending" };
  }
  if (tx.status === "failed") {
    await ctx.runMutation(internal.billing.markPaymentFailed, { txRef: payment.txRef, reason: "Flutterwave reported the payment as failed." });
    return { status: "failed" };
  }
  return { status: "pending" };
}

async function uniqueTxRef(ctx: MutationCtx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const bytes = new Uint8Array(5);
    crypto.getRandomValues(bytes);
    let s = "";
    for (const b of bytes) s += REF_ALPHABET[b % REF_ALPHABET.length];
    const txRef = `CC-${Date.now().toString(36).toUpperCase()}-${s}`;
    const clash = await ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", txRef)).first();
    if (!clash) return txRef;
  }
  return fail("Couldn't create a payment reference. Please try again.");
}

// ------------------------------------------------------------------ learner

export const myBilling = query({
  args: {},
  handler: async (ctx) => {
    const userId = await currentUser(ctx);
    if (!userId) return null;
    const settings = await loadBillingSettings(ctx);
    const sub = await ctx.db.query("subscriptions").withIndex("by_userId", (q) => q.eq("userId", userId)).first();
    const rows = await ctx.db
      .query("payments")
      .withIndex("by_userId_and_createdAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(10);
    return {
      purchasesOpen: settings.enabled && keyConfigured() && !!returnUrlFor(settings),
      enabled: settings.enabled,
      currency: settings.currency,
      plans: [planFor(settings, "monthly"), planFor(settings, "yearly")],
      subscription: sub
        ? {
            status: sub.status,
            planId: sub.planId,
            active: sub.status === "active",
            currentPeriodEnd: sub.currentPeriodEnd,
            startedAt: sub.startedAt,
          }
        : null,
      payments: rows.map((p) => ({
        _id: p._id,
        planId: p.planId,
        planLabel: p.planLabel,
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        createdAt: p.createdAt,
        paidAt: p.paidAt ?? null,
        txRef: p.txRef,
        checkoutUrl: p.status === "pending" ? p.checkoutUrl ?? null : null,
      })),
    };
  },
});

export const beginCheckout = internalMutation({
  args: { planId: planIdValidator },
  handler: async (ctx, { planId }) => {
    const userId = await currentUser(ctx);
    if (!userId) fail("Please sign in.");
    const user = await ctx.db.get(userId);
    if (!user || !user.email) fail("Please add an email address to your account first.");
    const settings = await loadBillingSettings(ctx);
    if (!settings.enabled) fail("Pro subscriptions aren't open yet. Please check back soon.");
    const returnUrl = returnUrlFor(settings);
    if (!returnUrl || !keyConfigured()) fail("Payments aren't fully set up yet. Please try again soon.");
    const plan = planFor(settings, planId);
    const lim = await rateLimiter.limit(ctx, "billingCheckoutPerUser", { key: userId });
    if (!lim.ok) throw new ConvexError("You're starting checkouts very quickly. Please wait a minute and try again.");
    const txRef = await uniqueTxRef(ctx);
    const now = Date.now();
    const paymentId = await ctx.db.insert("payments", {
      userId,
      planId,
      planLabel: plan.label,
      amount: plan.amount,
      currency: plan.currency,
      days: plan.days,
      txRef,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    return {
      paymentId,
      txRef,
      amount: plan.amount,
      currency: plan.currency,
      label: plan.label,
      returnUrl,
      email: user.email,
      name: user.name?.trim() || user.email,
    };
  },
});

export const attachCheckoutLink = internalMutation({
  args: { txRef: v.string(), checkoutUrl: v.string() },
  handler: async (ctx, { txRef, checkoutUrl }) => {
    const payment = await ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", txRef)).first();
    if (payment && payment.status === "pending") {
      await ctx.db.patch(payment._id, { checkoutUrl, updatedAt: Date.now() });
    }
    return null;
  },
});

export const markPaymentFailed = internalMutation({
  args: { txRef: v.string(), reason: v.string() },
  handler: async (ctx, { txRef, reason }) => {
    const payment = await ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", txRef)).first();
    if (payment && payment.status === "pending") {
      await ctx.db.patch(payment._id, { status: "failed", failureReason: reason.slice(0, 300), updatedAt: Date.now() });
    }
    return null;
  },
});

export const getOwnPayment = internalQuery({
  args: { txRef: v.string() },
  handler: async (ctx, { txRef }) => {
    const userId = await currentUser(ctx);
    if (!userId) return null;
    const payment = await ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", txRef)).first();
    if (!payment || payment.userId !== userId) return null;
    return payment;
  },
});

export const getPaymentByRef = internalQuery({
  args: { txRef: v.string() },
  handler: async (ctx, { txRef }) => {
    return await ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", txRef)).first();
  },
});

export const createCheckout = action({
  args: { planId: planIdValidator },
  handler: async (ctx, { planId }) => {
    const start: {
      paymentId: string;
      txRef: string;
      amount: number;
      currency: string;
      label: string;
      returnUrl: string;
      email: string;
      name: string;
    } = await ctx.runMutation(internal.billing.beginCheckout, { planId });
    const key = secretKey();
    if (!key) throw new ConvexError("Payments aren't fully configured yet. Please try again soon.");
    let link: string | undefined;
    let failure = "Could not start the payment.";
    try {
      const res = await fetch(`${FLW_API}/payments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          tx_ref: start.txRef,
          amount: start.amount,
          currency: start.currency,
          redirect_url: start.returnUrl,
          customer: { email: start.email, name: start.name },
          customizations: { title: "CodeCave Academy", description: start.label },
          meta: { planId, txRef: start.txRef },
        }),
      });
      const body: any = await res.json().catch(() => null);
      if (res.ok && body?.status === "success" && typeof body?.data?.link === "string" && body.data.link.startsWith("https://")) {
        link = body.data.link;
      } else {
        failure = `Flutterwave rejected checkout (${res.status}).`;
        console.error("Flutterwave initiate failed:", res.status, JSON.stringify(body).slice(0, 300));
      }
    } catch (e) {
      failure = "Could not reach Flutterwave.";
      console.error("Flutterwave initiate error:", e instanceof Error ? e.message : e);
    }
    if (!link) {
      await ctx.runMutation(internal.billing.markPaymentFailed, { txRef: start.txRef, reason: failure });
      throw new ConvexError("We couldn't start the payment just now. Please try again in a moment.");
    }
    await ctx.runMutation(internal.billing.attachCheckoutLink, { txRef: start.txRef, checkoutUrl: link });
    return { url: link, txRef: start.txRef };
  },
});

export const verifyPayment = action({
  args: { txRef: v.string() },
  handler: async (ctx, { txRef }): Promise<{ status: "successful" | "pending" | "failed"; endsAt?: number }> => {
    const payment: Doc<"payments"> | null = await ctx.runQuery(internal.billing.getOwnPayment, { txRef });
    if (!payment) throw new ConvexError("We couldn't find that payment.");
    return await verifyWithProvider(ctx, payment);
  },
});

/** Internal: triggered by the Flutterwave webhook after the hash is checked. */
export const verifyByWebhook = internalAction({
  args: { txRef: v.string() },
  handler: async (ctx, { txRef }) => {
    const payment: Doc<"payments"> | null = await ctx.runQuery(internal.billing.getPaymentByRef, { txRef });
    if (!payment) return;
    await verifyWithProvider(ctx, payment);
  },
});

export const fulfillPayment = internalMutation({
  args: {
    txRef: v.string(),
    providerTransactionId: v.string(),
    providerAmount: v.number(),
    providerCurrency: v.string(),
    providerStatus: v.string(),
  },
  handler: async (ctx, a) => {
    const payment = await ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", a.txRef)).first();
    if (!payment) return { ok: false as const, reason: "not_found" };
    if (payment.status === "successful") return { ok: true as const, already: true, subscriptionEndsAt: payment.subscriptionEndsAt };
    if (payment.status === "failed") return { ok: false as const, reason: "failed" };
    if (a.providerStatus.toLowerCase() !== "successful") return { ok: false as const, reason: "not_successful" };
    if (!Number.isFinite(a.providerAmount) || a.providerAmount + 1e-6 < payment.amount) return { ok: false as const, reason: "amount" };
    if ((a.providerCurrency || "").toUpperCase() !== payment.currency.toUpperCase()) return { ok: false as const, reason: "currency" };

    const now = Date.now();
    const existing = await ctx.db.query("subscriptions").withIndex("by_userId", (q) => q.eq("userId", payment.userId)).first();
    const stillActive = existing && existing.status === "active" && existing.currentPeriodEnd > now;
    const end = (stillActive ? existing.currentPeriodEnd : now) + payment.days * DAY_MS;

    await ctx.db.patch(payment._id, {
      status: "successful",
      updatedAt: now,
      paidAt: now,
      fulfilledAt: now,
      providerTransactionId: a.providerTransactionId,
      providerStatus: "successful",
      paidAmount: a.providerAmount,
      paidCurrency: payment.currency.toUpperCase(),
      subscriptionEndsAt: end,
      failureReason: undefined,
    });

    let subscriptionId;
    if (existing) {
      await ctx.db.patch(existing._id, {
        planId: payment.planId,
        status: "active",
        currentPeriodEnd: end,
        startedAt: existing.status === "active" ? existing.startedAt : now,
        lastPaymentId: payment._id,
        updatedAt: now,
      });
      subscriptionId = existing._id;
    } else {
      subscriptionId = await ctx.db.insert("subscriptions", {
        userId: payment.userId,
        planId: payment.planId,
        status: "active",
        currentPeriodEnd: end,
        startedAt: now,
        lastPaymentId: payment._id,
        updatedAt: now,
      });
    }
    await ctx.scheduler.runAt(end, internal.billing.expireSubscription, { subscriptionId, expectedEnd: end });
    await logAudit(ctx, {
      actorId: payment.userId,
      action: "billing.payment_fulfilled",
      target: payment._id,
      detail: `${payment.planId} ${payment.currency} ${payment.amount} until ${new Date(end).toISOString()}`,
    });
    return { ok: true as const, already: false, subscriptionEndsAt: end };
  },
});

export const expireSubscription = internalMutation({
  args: { subscriptionId: v.id("subscriptions"), expectedEnd: v.number() },
  handler: async (ctx, { subscriptionId, expectedEnd }) => {
    const sub = await ctx.db.get(subscriptionId);
    if (!sub) return;
    if (sub.currentPeriodEnd !== expectedEnd) return; // renewed since this timer was set
    if (sub.status !== "active") return;
    await ctx.db.patch(subscriptionId, { status: "expired", updatedAt: Date.now() });
  },
});
