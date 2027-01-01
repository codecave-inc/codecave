import { v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";

/**
 * Pro subscription settings. Non-secret values live in siteSettings under
 * `private.billing.*`, edited on the owner-only Billing screen. Flutterwave
 * keys stay in Convex environment variables:
 *   FLUTTERWAVE_SECRET_KEY     your secret key (FLWSECK_TEST-... in test mode)
 *   FLUTTERWAVE_WEBHOOK_HASH   the "secret hash" you set on the Flutterwave webhook
 * The return URL falls back to LMS_URL or SITE_URL + "/billing/return".
 */

export const PLAN_IDS = ["monthly", "yearly"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const CURRENCIES = ["NGN", "USD", "GHS", "KES", "ZAR", "UGX", "TZS"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const planIdValidator = v.union(...PLAN_IDS.map((p) => v.literal(p)));
export const currencyValidator = v.union(...CURRENCIES.map((c) => v.literal(c)));

export type BillingSettings = {
  enabled: boolean; // whether learners can start a checkout
  currency: Currency;
  monthlyAmount: number; // major units, e.g. 5000 NGN
  monthlyDays: number;
  yearlyAmount: number;
  yearlyDays: number;
  returnUrl: string; // "" = use LMS_URL/SITE_URL + /billing/return
};

export const DEFAULT_BILLING_SETTINGS: BillingSettings = {
  enabled: false,
  currency: "NGN",
  monthlyAmount: 5000,
  monthlyDays: 30,
  yearlyAmount: 45000,
  yearlyDays: 365,
  returnUrl: "",
};

const KEY = (name: keyof BillingSettings) => `private.billing.${name}`;
export const BILLING_KEYS = (Object.keys(DEFAULT_BILLING_SETTINGS) as (keyof BillingSettings)[]).map(KEY);

function num(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export async function loadBillingSettings(ctx: QueryCtx | MutationCtx): Promise<BillingSettings> {
  const rows = await ctx.db.query("siteSettings").collect();
  const m = new Map(rows.filter((r) => r.key.startsWith("private.billing.")).map((r) => [r.key, r.value]));
  const d = DEFAULT_BILLING_SETTINGS;
  const currency = m.get(KEY("currency")) as Currency | undefined;
  return {
    enabled: m.get(KEY("enabled")) === "true",
    currency: currency && (CURRENCIES as readonly string[]).includes(currency) ? currency : d.currency,
    monthlyAmount: num(m.get(KEY("monthlyAmount")), d.monthlyAmount),
    monthlyDays: Math.floor(num(m.get(KEY("monthlyDays")), d.monthlyDays)),
    yearlyAmount: num(m.get(KEY("yearlyAmount")), d.yearlyAmount),
    yearlyDays: Math.floor(num(m.get(KEY("yearlyDays")), d.yearlyDays)),
    returnUrl: m.get(KEY("returnUrl")) ?? d.returnUrl,
  };
}

function validAmount(n: number): boolean {
  if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) return false;
  return Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
}

function validReturnUrl(raw: string): boolean {
  const t = raw.trim();
  if (!t) return true;
  if (t.length > 500) return false;
  try {
    const u = new URL(t);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** Returns an error sentence, or null if the settings are fine. */
export function validateBillingSettings(s: BillingSettings): string | null {
  if (!(CURRENCIES as readonly string[]).includes(s.currency)) return "Unknown currency.";
  if (!validAmount(s.monthlyAmount)) return "Monthly price must be a positive amount with at most 2 decimal places (up to 10,000,000).";
  if (!validAmount(s.yearlyAmount)) return "Yearly price must be a positive amount with at most 2 decimal places (up to 10,000,000).";
  for (const [label, days] of [["Monthly", s.monthlyDays], ["Yearly", s.yearlyDays]] as const) {
    if (!Number.isInteger(days) || days < 1 || days > 730) return `${label} duration must be a whole number of days from 1 to 730.`;
  }
  if (!validReturnUrl(s.returnUrl)) return "Return URL must be a full http(s) link (or leave it blank).";
  return null;
}

export async function saveBillingSettings(ctx: MutationCtx, s: BillingSettings) {
  for (const name of Object.keys(DEFAULT_BILLING_SETTINGS) as (keyof BillingSettings)[]) {
    const value = String(s[name]);
    const row = await ctx.db.query("siteSettings").withIndex("by_key", (q) => q.eq("key", KEY(name))).first();
    if (row) { if (row.value !== value) await ctx.db.patch(row._id, { value }); }
    else await ctx.db.insert("siteSettings", { key: KEY(name), value });
  }
}

export function planFor(s: BillingSettings, planId: PlanId) {
  if (planId === "yearly") {
    return {
      id: "yearly" as const,
      label: "Pro Yearly",
      description: `A full year of every Pro lesson and more Kody messages (${s.yearlyDays} days).`,
      amount: s.yearlyAmount,
      currency: s.currency,
      days: s.yearlyDays,
    };
  }
  return {
    id: "monthly" as const,
    label: "Pro Monthly",
    description: `Every Pro lesson and more Kody messages for ${s.monthlyDays} days.`,
    amount: s.monthlyAmount,
    currency: s.currency,
    days: s.monthlyDays,
  };
}

/** The URL Flutterwave sends the learner back to, or undefined if none is configured. */
export function returnUrlFor(s: BillingSettings): string | undefined {
  let raw = s.returnUrl.trim();
  if (!raw) {
    const origin = (process.env.LMS_URL || process.env.SITE_URL || "").trim().replace(/\/+$/, "");
    if (!origin) return undefined;
    raw = `${origin}/billing/return`;
  }
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return raw.slice(0, 500);
  } catch {
    return undefined;
  }
}

export function secretKey(): string | undefined {
  const k = process.env.FLUTTERWAVE_SECRET_KEY;
  return k && k.trim() ? k.trim() : undefined;
}

export function webhookHash(): string | undefined {
  const k = process.env.FLUTTERWAVE_WEBHOOK_HASH;
  return k && k.trim() ? k.trim() : undefined;
}

export function keyConfigured(): boolean {
  return !!secretKey();
}

export function flutterwaveMode(): "not_configured" | "test" | "live" {
  const k = secretKey();
  if (!k) return "not_configured";
  return k.startsWith("FLWSECK_TEST") ? "test" : "live";
}
