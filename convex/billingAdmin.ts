import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { OWNER_ONLY, logAudit, requireRole } from "./permissions";
import { cleanText } from "./validation";
import {
  currencyValidator,
  keyConfigured,
  loadBillingSettings,
  returnUrlFor,
  saveBillingSettings,
  validateBillingSettings,
  webhookHash,
  flutterwaveMode,
} from "./billingPlans";
import type { BillingSettings } from "./billingPlans";

/** Owner-only Billing screen: settings, payments and subscriptions. Keys are never returned. */

export const getBillingSettings = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, OWNER_ONLY);
    const settings = await loadBillingSettings(ctx);
    const site = (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
    return {
      settings,
      keys: { secret: keyConfigured(), webhookHash: !!webhookHash() },
      mode: flutterwaveMode(),
      effectiveReturnUrl: returnUrlFor(settings) ?? null,
      webhookUrl: site ? `${site}/billing/flutterwave` : null,
    };
  },
});

export const saveSettings = mutation({
  args: {
    enabled: v.boolean(),
    currency: currencyValidator,
    monthlyAmount: v.number(),
    monthlyDays: v.number(),
    yearlyAmount: v.number(),
    yearlyDays: v.number(),
    returnUrl: v.string(),
  },
  handler: async (ctx, a) => {
    const { userId } = await requireRole(ctx, OWNER_ONLY);
    const next: BillingSettings = { ...a, returnUrl: a.returnUrl.trim() };
    const problem = validateBillingSettings(next);
    if (problem) throw new ConvexError(problem);
    await saveBillingSettings(ctx, next);
    await logAudit(ctx, {
      actorId: userId,
      action: "billing.settings_saved",
      detail: `enabled=${next.enabled} ${next.currency} monthly=${next.monthlyAmount}/${next.monthlyDays}d yearly=${next.yearlyAmount}/${next.yearlyDays}d`,
    });
    return null;
  },
});

export const listPayments = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, OWNER_ONLY);
    const rows = await ctx.db.query("payments").withIndex("by_createdAt").order("desc").take(200);
    const users = new Map<string, { email: string; name: string }>();
    const out = [];
    for (const p of rows) {
      if (!users.has(p.userId)) {
        const u = await ctx.db.get(p.userId);
        users.set(p.userId, { email: u?.email ?? "", name: u?.name ?? "" });
      }
      const u = users.get(p.userId)!;
      out.push({
        _id: p._id,
        userName: u.name || u.email || "Student",
        userEmail: u.email,
        planId: p.planId,
        planLabel: p.planLabel,
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        txRef: p.txRef,
        providerTransactionId: p.providerTransactionId ?? null,
        providerStatus: p.providerStatus ?? null,
        failureReason: p.failureReason ?? null,
        createdAt: p.createdAt,
        paidAt: p.paidAt ?? null,
      });
    }
    return out;
  },
});

export const listSubscriptions = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, OWNER_ONLY);
    const rows = await ctx.db.query("subscriptions").take(500);
    const users = new Map<string, { email: string; name: string }>();
    const out = [];
    for (const s of rows) {
      if (!users.has(s.userId)) {
        const u = await ctx.db.get(s.userId);
        users.set(s.userId, { email: u?.email ?? "", name: u?.name ?? "" });
      }
      const u = users.get(s.userId)!;
      out.push({
        _id: s._id,
        userId: s.userId,
        userName: u.name || u.email || "Student",
        userEmail: u.email,
        planId: s.planId,
        status: s.status,
        currentPeriodEnd: s.currentPeriodEnd,
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
      });
    }
    return out.sort((a, b) => b.currentPeriodEnd - a.currentPeriodEnd);
  },
});

export const revokeSubscription = mutation({
  args: { subscriptionId: v.id("subscriptions"), reason: v.string() },
  handler: async (ctx, { subscriptionId, reason }) => {
    const { userId } = await requireRole(ctx, OWNER_ONLY);
    const sub = await ctx.db.get(subscriptionId);
    if (!sub) throw new ConvexError("That subscription no longer exists.");
    if (sub.status === "revoked") return null;
    const note = cleanText(reason, "Revocation reason", 300);
    await ctx.db.patch(subscriptionId, { status: "revoked", updatedAt: Date.now() });
    await logAudit(ctx, { actorId: userId, action: "billing.subscription_revoked", target: subscriptionId, detail: note });
    return null;
  },
});
