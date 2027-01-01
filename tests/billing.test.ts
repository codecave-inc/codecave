/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  CURRENCIES,
  DEFAULT_BILLING_SETTINGS,
  flutterwaveMode,
  returnUrlFor,
  validateBillingSettings,
} from "../convex/billingPlans";
import type { BillingSettings } from "../convex/billingPlans";
import { newTest } from "./testSetup";

type T = ReturnType<typeof newTest>;
type Client = ReturnType<T["withIdentity"]>;

const FLW = "https://api.flutterwave.com/v3";
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2027-01-01T10:00:00Z").getTime();

const ENV_KEYS = ["FLUTTERWAVE_SECRET_KEY", "FLUTTERWAVE_WEBHOOK_HASH", "SITE_URL", "LMS_URL", "CONVEX_SITE_URL"] as const;
const SAVED_ENV = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

const TEST_KEY = "FLWSECK_TEST-abc123";
const TEST_HASH = "whsec-test-hash";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  process.env.FLUTTERWAVE_SECRET_KEY = TEST_KEY;
  process.env.FLUTTERWAVE_WEBHOOK_HASH = TEST_HASH;
  process.env.SITE_URL = "https://lms.codecave.test";
  delete process.env.LMS_URL;
  process.env.CONVEX_SITE_URL = "https://example.convex.site";
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (SAVED_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED_ENV[k];
  }
});

async function who(t: T, email: string, role?: "owner" | "editor" | "instructor" | "moderator", name = "Ada Obi") {
  const id = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email, name, emailVerificationTime: Date.now() });
    if (role) await ctx.db.insert("adminProfiles", { userId, role, addedAt: Date.now() });
    else await ctx.db.insert("profiles", { userId, createdAt: Date.now(), signupCompletedAt: Date.now() });
    return userId;
  });
  return t.withIdentity({ subject: id });
}

const BASE_SETTINGS: BillingSettings = {
  enabled: true,
  currency: "NGN",
  monthlyAmount: 5000,
  monthlyDays: 5,
  yearlyAmount: 45000,
  yearlyDays: 10,
  returnUrl: "",
};

async function configure(owner: Awaited<ReturnType<typeof who>>, over: Partial<BillingSettings> = {}) {
  await owner.mutation(api.billingAdmin.saveSettings, { ...BASE_SETTINGS, ...over });
}

function okResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type FetchCall = { url: string; method: string; headers: Record<string, string>; body: any };
let calls: FetchCall[] = [];

function installFetch(opts: {
  initiate?: (body: any) => Response | Promise<Response>;
  verify?: (txRef: string) => Response | Promise<Response>;
} = {}) {
  calls = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const call: FetchCall = { url, method: init?.method ?? "GET", headers, body };
    calls.push(call);
    if (url === `${FLW}/payments` && call.method === "POST") {
      if (!opts.initiate) throw new Error("Unexpected Flutterwave initiate call");
      return await opts.initiate(body);
    }
    if (url.startsWith(`${FLW}/transactions/verify_by_reference`)) {
      if (!opts.verify) throw new Error("Unexpected Flutterwave verify call");
      return await opts.verify(new URL(url).searchParams.get("tx_ref") ?? "");
    }
    throw new Error(`Unexpected fetch: ${call.method} ${url}`);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const initiateOk = () =>
  okResponse({ status: "success", data: { link: "https://checkout.flutterwave.com/v3/hosted/pay/test-link" } });

function verifyOk(
  txRef: string,
  { amount = 5000, currency = "NGN", status = "successful", id = 987654 }: { amount?: number; currency?: string; status?: string; id?: number } = {},
) {
  return okResponse({ status: "success", data: { id, tx_ref: txRef, status, amount, currency } });
}

async function startCheckout(learner: Client, planId: "monthly" | "yearly" = "monthly") {
  installFetch({ initiate: initiateOk });
  return await learner.action(api.billing.createCheckout, { planId });
}

async function settle(t: T) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

function webhook(t: T, body: unknown, hash: string | null = TEST_HASH) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (hash !== null) headers["verif-hash"] = hash;
  return t.fetch("/billing/flutterwave", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const lessonBody = (over: Record<string, unknown> = {}) => ({
  title: "Lesson", status: "published" as const, isFreePreview: false, summary: "s", durationMin: 10, objectives: ["o"], keyConcepts: [],
  notesMd: "secret-notes-body", promptCards: [], taskMd: "", pitfalls: [], chapters: [], tools: [], studentOutput: "", evidenceMd: "",
  assetsNote: "", resources: [], recordingFlow: [], youtubeVideoId: "dQw4w9WgXcQ", ...over,
});

async function seedCourse(t: T) {
  const owner = await who(t, "owner@x.co", "owner", "Wisdom Arimie");
  const { courseId } = await owner.mutation(api.courseAdmin.importWebDevOutline, {});
  const tree = (await owner.query(api.courseAdmin.getCourseTree, { courseId }))!;
  const c = tree.course;
  await owner.mutation(api.courseAdmin.updateCourse, { courseId, slug: c.slug, title: c.title, status: "published", description: c.description, recommendedOrder: 1, setupGuide: c.setupGuide });
  const by = (n: number) => tree.lessons.find((l) => l.number === n)!._id;
  await owner.mutation(api.courseAdmin.updateLesson, { lessonId: by(1), content: lessonBody({ isFreePreview: true }) });
  await owner.mutation(api.courseAdmin.updateLesson, { lessonId: by(2), content: lessonBody({ title: "Pro lesson" }) });
  return { owner, free: by(1), pro: by(2) };
}

// ---------------------------------------------------------------- pure helpers

describe("billing settings helpers", () => {
  test("validation accepts good settings and rejects bad prices, durations and return URLs", () => {
    expect(validateBillingSettings(DEFAULT_BILLING_SETTINGS)).toBeNull();
    expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, currency: "USD", monthlyAmount: 9.99, yearlyAmount: 99.5 })).toBeNull();
    expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, currency: "GBP" as any })).toMatch(/Unknown currency/);
    for (const bad of [0, -1, 1.234, 10_000_001, NaN, Infinity]) {
      expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, monthlyAmount: bad })).toMatch(/Monthly price/);
      expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, yearlyAmount: bad })).toMatch(/Yearly price/);
    }
    for (const bad of [0, -5, 1.5, 731, NaN]) {
      expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, monthlyDays: bad })).toMatch(/Monthly duration/);
      expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, yearlyDays: bad })).toMatch(/Yearly duration/);
    }
    expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, returnUrl: "javascript:alert(1)" })).toMatch(/Return URL/);
    expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, returnUrl: "not a link" })).toMatch(/Return URL/);
    expect(validateBillingSettings({ ...DEFAULT_BILLING_SETTINGS, returnUrl: "https://lms.example.com/thanks" })).toBeNull();
    expect(CURRENCIES).toContain("NGN");
  });

  test("return URL preference: explicit setting, then LMS_URL, then SITE_URL, else none", () => {
    const s = { ...DEFAULT_BILLING_SETTINGS, returnUrl: "https://custom.test/return" };
    expect(returnUrlFor(s)).toBe("https://custom.test/return");

    process.env.LMS_URL = "https://lms.example.com/";
    expect(returnUrlFor(DEFAULT_BILLING_SETTINGS)).toBe("https://lms.example.com/billing/return");
    delete process.env.LMS_URL;
    expect(returnUrlFor(DEFAULT_BILLING_SETTINGS)).toBe("https://lms.codecave.test/billing/return");

    delete process.env.SITE_URL;
    expect(returnUrlFor(DEFAULT_BILLING_SETTINGS)).toBeUndefined();
    expect(returnUrlFor({ ...DEFAULT_BILLING_SETTINGS, returnUrl: "ftp://bad.test/x" })).toBeUndefined();
  });

  test("Flutterwave key mode distinguishes test keys from live keys and missing keys", () => {
    process.env.FLUTTERWAVE_SECRET_KEY = "FLWSECK_TEST-123";
    expect(flutterwaveMode()).toBe("test");
    process.env.FLUTTERWAVE_SECRET_KEY = "FLWSECK-live-123";
    expect(flutterwaveMode()).toBe("live");
    delete process.env.FLUTTERWAVE_SECRET_KEY;
    expect(flutterwaveMode()).toBe("not_configured");
  });
});

// ------------------------------------------------------------- admin settings

describe("billing administration", () => {
  test("owner sees settings and key status without the secret ever being returned", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    const res = await owner.query(api.billingAdmin.getBillingSettings, {});
    expect(res.settings).toEqual(DEFAULT_BILLING_SETTINGS);
    expect(res.keys).toEqual({ secret: true, webhookHash: true });
    expect(res.mode).toBe("test");
    expect(res.effectiveReturnUrl).toBe("https://lms.codecave.test/billing/return");
    expect(res.webhookUrl).toBe("https://example.convex.site/billing/flutterwave");
    expect(JSON.stringify(res)).not.toContain(TEST_KEY);
    expect(JSON.stringify(res)).not.toContain(TEST_HASH);
  });

  test("owner can save settings; validation errors are refused and saves are audited", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner, { currency: "USD", monthlyAmount: 9.99, monthlyDays: 31, yearlyAmount: 99, yearlyDays: 366, returnUrl: "  https://lms.example.com/after-pay  " });

    const saved = await owner.query(api.billingAdmin.getBillingSettings, {});
    expect(saved.settings).toEqual({
      enabled: true, currency: "USD", monthlyAmount: 9.99, monthlyDays: 31,
      yearlyAmount: 99, yearlyDays: 366, returnUrl: "https://lms.example.com/after-pay",
    });
    expect(saved.effectiveReturnUrl).toBe("https://lms.example.com/after-pay");

    await expect(configure(owner, { monthlyAmount: 0 })).rejects.toThrow(/Monthly price/);
    await expect(configure(owner, { yearlyDays: 1.5 })).rejects.toThrow(/Yearly duration/);
    await expect(configure(owner, { returnUrl: "javascript:alert(1)" })).rejects.toThrow(/Return URL/);
    await expect(owner.mutation(api.billingAdmin.saveSettings, { ...BASE_SETTINGS, currency: "GBP" as any })).rejects.toThrow();

    const rows = await t.run(async (ctx) => ctx.db.query("auditLog").collect());
    expect(rows.filter((r) => r.action === "billing.settings_saved")).toHaveLength(1);
  });

  test("editors cannot read or change billing, and the generic settings tool blocks private.billing.*", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    const editor = await who(t, "editor@x.co", "editor");
    await expect(editor.query(api.billingAdmin.getBillingSettings, {})).rejects.toThrow(/role doesn't allow/);
    await expect(editor.mutation(api.billingAdmin.saveSettings, BASE_SETTINGS)).rejects.toThrow(/role doesn't allow/);
    await expect(editor.query(api.billingAdmin.listPayments, {})).rejects.toThrow(/role doesn't allow/);
    await expect(editor.query(api.billingAdmin.listSubscriptions, {})).rejects.toThrow(/role doesn't allow/);

    await expect(owner.mutation(api.adminContent.saveSetting, { key: "private.billing.enabled", value: "true" })).rejects.toThrow(/Billing screen/);
    const settings = await owner.query(api.billingAdmin.getBillingSettings, {});
    expect(settings.settings.enabled).toBe(false);
  });
});

// -------------------------------------------------------------------- checkout

describe("checkout", () => {
  test("checkout stays closed until enabled with a key and return URL", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    const learner = await who(t, "ada@x.co");

    expect((await learner.query(api.billing.myBilling, {}))!.purchasesOpen).toBe(false);
    await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/aren't open yet/);

    await configure(owner);
    delete process.env.FLUTTERWAVE_SECRET_KEY;
    expect((await learner.query(api.billing.myBilling, {}))!.purchasesOpen).toBe(false);
    await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/aren't fully set up/);
    process.env.FLUTTERWAVE_SECRET_KEY = TEST_KEY;

    // No return URL configured anywhere.
    delete process.env.SITE_URL;
    expect((await learner.query(api.billing.myBilling, {}))!.purchasesOpen).toBe(false);
    await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/aren't fully set up/);
    process.env.SITE_URL = "https://lms.codecave.test";

    const billing = (await learner.query(api.billing.myBilling, {}))!;
    expect(billing.purchasesOpen).toBe(true);
    expect(billing.plans.map((p) => [p.id, p.label, p.amount, p.currency, p.days])).toEqual([
      ["monthly", "Pro Monthly", 5000, "NGN", 5],
      ["yearly", "Pro Yearly", 45000, "NGN", 10],
    ]);
    expect(billing.subscription).toBeNull();
    expect(billing.payments).toEqual([]);
    const dbPayments = await t.run(async (ctx) => ctx.db.query("payments").collect());
    expect(dbPayments).toHaveLength(0);
  });

  test("signed-out visitors cannot start checkout", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    await expect(t.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/Please sign in/);
    expect((await t.query(api.billing.myBilling, {}))).toBeNull();
  });

  test("checkout creates a pending payment and asks Flutterwave for a hosted link with the right payload", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    const learner = await who(t, "ada@x.co", undefined, "Ada Obi");
    await configure(owner);

    const fn = installFetch({ initiate: initiateOk });
    const result = await learner.action(api.billing.createCheckout, { planId: "monthly" });
    expect(result.url).toBe("https://checkout.flutterwave.com/v3/hosted/pay/test-link");
    expect(result.txRef).toMatch(/^CC-/);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.url).toBe(`${FLW}/payments`);
    expect(call.method).toBe("POST");
    expect(call.headers.Authorization).toBe(`Bearer ${TEST_KEY}`);
    expect(call.body).toMatchObject({
      tx_ref: result.txRef,
      amount: 5000,
      currency: "NGN",
      redirect_url: "https://lms.codecave.test/billing/return",
      customer: { email: "ada@x.co", name: "Ada Obi" },
      customizations: { title: "CodeCave Academy", description: "Pro Monthly" },
      meta: { planId: "monthly", txRef: result.txRef },
    });
    expect(fn).toHaveBeenCalledTimes(1);

    const [payment] = await t.run(async (ctx) => ctx.db.query("payments").collect());
    expect(payment).toMatchObject({
      planId: "monthly", planLabel: "Pro Monthly", amount: 5000, currency: "NGN", days: 5,
      txRef: result.txRef, status: "pending", checkoutUrl: result.url, createdAt: T0, updatedAt: T0,
    });

    const billing = (await learner.query(api.billing.myBilling, {}))!;
    expect(billing.payments).toHaveLength(1);
    expect(billing.payments[0]).toMatchObject({
      txRef: result.txRef, status: "pending", checkoutUrl: result.url, paidAt: null,
    });
  });

  test("a rejected or unreachable Flutterwave call marks the payment failed without leaking checkout URLs", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    const learner = await who(t, "ada@x.co");
    await configure(owner);

    installFetch({ initiate: () => okResponse({ status: "error", message: "Invalid currency" }, 400) });
    await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/couldn't start the payment/);

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    await expect(learner.action(api.billing.createCheckout, { planId: "yearly" })).rejects.toThrow(/couldn't start the payment/);

    // A 200 response without an https link is also not accepted.
    installFetch({ initiate: () => okResponse({ status: "success", data: { link: "javascript:alert(1)" } }) });
    await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/couldn't start the payment/);

    const payments = await t.run(async (ctx) => ctx.db.query("payments").collect());
    expect(payments).toHaveLength(3);
    for (const p of payments) {
      expect(p.status).toBe("failed");
      expect(p.checkoutUrl).toBeUndefined();
      expect(p.failureReason).toBeTruthy();
    }
    expect(payments.map((p) => p.failureReason)).toEqual(expect.arrayContaining([
      "Flutterwave rejected checkout (400).",
      "Could not reach Flutterwave.",
    ]));

    const billing = (await learner.query(api.billing.myBilling, {}))!;
    expect(billing.payments.every((p) => p.status === "failed" && p.checkoutUrl === null)).toBe(true);
  });

  test("starting checkouts too quickly is rate-limited per learner", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    const learner = await who(t, "ada@x.co");
    await configure(owner);
    installFetch({ initiate: initiateOk });

    for (let i = 0; i < 5; i++) {
      await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).resolves.toHaveProperty("url");
    }
    await expect(learner.action(api.billing.createCheckout, { planId: "monthly" })).rejects.toThrow(/very quickly/);
    expect(await t.run(async (ctx) => ctx.db.query("payments").collect())).toHaveLength(5);
  });
});

// ------------------------------------------------------------- verify and Pro

describe("payment verification and Pro access", () => {
  test("a verified payment activates Pro, unlocks Pro lessons, and is idempotent", async () => {
    const t = newTest();
    const { owner, pro } = await seedCourse(t);
    await configure(owner);
    const learner = await who(t, "ada@x.co");

    const { txRef } = await startCheckout(learner);

    // Before paying: Pro lesson is locked.
    expect((await learner.query(api.learn.lesson, { lessonId: pro }))!.access).toEqual({ ok: false, reason: "pro_required" });
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: false, proUntil: null });

    installFetch({ verify: (ref) => verifyOk(ref, { amount: 5000, currency: "NGN", id: 111 }) });
    const result = await learner.action(api.billing.verifyPayment, { txRef });
    expect(result).toEqual({ status: "successful", endsAt: T0 + 5 * DAY });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${FLW}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].headers.Authorization).toBe(`Bearer ${TEST_KEY}`);

    const payment = await t.run(async (ctx) => ctx.db.query("payments").first());
    expect(payment).toMatchObject({
      txRef, status: "successful", providerTransactionId: "111", providerStatus: "successful",
      paidAmount: 5000, paidCurrency: "NGN", paidAt: T0, fulfilledAt: T0, subscriptionEndsAt: T0 + 5 * DAY,
    });

    const sub = await t.run(async (ctx) => ctx.db.query("subscriptions").first());
    expect(sub).toMatchObject({
      userId: payment!.userId, planId: "monthly", status: "active", currentPeriodEnd: T0 + 5 * DAY,
      startedAt: T0, lastPaymentId: payment!._id, updatedAt: T0,
    });

    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: true, proUntil: T0 + 5 * DAY });
    const billing = (await learner.query(api.billing.myBilling, {}))!;
    expect(billing.subscription).toEqual({
      status: "active", planId: "monthly", active: true, currentPeriodEnd: T0 + 5 * DAY, startedAt: T0,
    });
    const lesson = (await learner.query(api.learn.lesson, { lessonId: pro }))!;
    expect(lesson.access.ok).toBe(true);
    expect(lesson.content?.notesMd).toBe("secret-notes-body");

    // Calling verify again must not double-extend or call Flutterwave again.
    installFetch({ verify: () => { throw new Error("should not be called"); } });
    await expect(learner.action(api.billing.verifyPayment, { txRef })).resolves.toEqual({
      status: "successful", endsAt: T0 + 5 * DAY,
    });
    expect(calls).toHaveLength(0);
    const subs = await t.run(async (ctx) => ctx.db.query("subscriptions").collect());
    expect(subs).toHaveLength(1);
    expect(subs[0].currentPeriodEnd).toBe(T0 + 5 * DAY);
    const audit = await t.run(async (ctx) => ctx.db.query("auditLog").collect());
    expect(audit.filter((a) => a.action === "billing.payment_fulfilled")).toHaveLength(1);
  });

  test("renewing while active extends from the current end; stale expiry timers do nothing", async () => {
    const t = newTest();
    const { owner, pro } = await seedCourse(t);
    await configure(owner);
    const learner = await who(t, "ada@x.co");

    const first = await startCheckout(learner, "monthly");
    installFetch({ verify: (ref) => verifyOk(ref, { amount: 5000, currency: "NGN", id: 111 }) });
    await learner.action(api.billing.verifyPayment, { txRef: first.txRef });
    const firstEnd = T0 + 5 * DAY;

    // Two days later, buy a year.
    vi.setSystemTime(T0 + 2 * DAY);
    installFetch({ initiate: initiateOk, verify: (ref) => verifyOk(ref, { amount: 45000, currency: "NGN", id: 222 }) });
    const second = await learner.action(api.billing.createCheckout, { planId: "yearly" });
    const renewed = await learner.action(api.billing.verifyPayment, { txRef: second.txRef });
    const secondEnd = firstEnd + 10 * DAY;
    expect(renewed).toEqual({ status: "successful", endsAt: secondEnd });

    const sub = await t.run(async (ctx) => ctx.db.query("subscriptions").first());
    expect(sub).toMatchObject({
      status: "active", planId: "yearly", startedAt: T0, currentPeriodEnd: secondEnd,
    });
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: true, proUntil: secondEnd });

    // The older expiry timer (firstEnd) must not end the renewed subscription.
    await t.mutation(internal.billing.expireSubscription, { subscriptionId: sub!._id, expectedEnd: firstEnd });
    expect((await t.run(async (ctx) => ctx.db.get(sub!._id)))!.status).toBe("active");

    // The timer matching the current end does expire it.
    vi.setSystemTime(secondEnd);
    await t.mutation(internal.billing.expireSubscription, { subscriptionId: sub!._id, expectedEnd: secondEnd });
    expect((await t.run(async (ctx) => ctx.db.get(sub!._id)))!.status).toBe("expired");
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: false, proUntil: null });
    expect((await learner.query(api.learn.lesson, { lessonId: pro }))!.access).toEqual({ ok: false, reason: "pro_required" });
    // The already-paid checkout remains a successful record.
    const secondPayment = await t.run(async (ctx) => ctx.db.query("payments").withIndex("by_txRef", (q) => q.eq("txRef", second.txRef)).first());
    expect(secondPayment!.status).toBe("successful");
  });

  test("underpaid, wrong-currency or unconfirmed transactions never grant Pro", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    const learner = await who(t, "ada@x.co");

    const under = await startCheckout(learner, "monthly");
    installFetch({ verify: (ref) => verifyOk(ref, { amount: 4999, currency: "NGN" }) });
    await expect(learner.action(api.billing.verifyPayment, { txRef: under.txRef })).resolves.toEqual({ status: "pending" });

    const wrongCurrency = await startCheckout(learner, "monthly");
    installFetch({ verify: (ref) => verifyOk(ref, { amount: 5000, currency: "USD" }) });
    await expect(learner.action(api.billing.verifyPayment, { txRef: wrongCurrency.txRef })).resolves.toEqual({ status: "pending" });

    // Flutterwave still says pending, or returns garbage / an error: keep waiting.
    const stillPending = await startCheckout(learner, "monthly");
    installFetch({ verify: (ref) => verifyOk(ref, { amount: 5000, status: "pending" }) });
    await expect(learner.action(api.billing.verifyPayment, { txRef: stillPending.txRef })).resolves.toEqual({ status: "pending" });
    installFetch({ verify: () => okResponse({ status: "error" }, 500) });
    await expect(learner.action(api.billing.verifyPayment, { txRef: stillPending.txRef })).resolves.toEqual({ status: "pending" });

    // Missing key: can't verify, stay pending without calling Flutterwave.
    delete process.env.FLUTTERWAVE_SECRET_KEY;
    installFetch({ verify: () => { throw new Error("should not be called"); } });
    await expect(learner.action(api.billing.verifyPayment, { txRef: stillPending.txRef })).resolves.toEqual({ status: "pending" });
    expect(calls).toHaveLength(0);
    process.env.FLUTTERWAVE_SECRET_KEY = TEST_KEY;

    const subscriptions = await t.run(async (ctx) => ctx.db.query("subscriptions").collect());
    expect(subscriptions).toHaveLength(0);
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: false });
    const payments = await t.run(async (ctx) => ctx.db.query("payments").collect());
    expect(payments.every((p) => p.status === "pending")).toBe(true);
  });

  test("a failed Flutterwave transaction is recorded and never fulfils later", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    const learner = await who(t, "ada@x.co");

    const { txRef } = await startCheckout(learner);
    installFetch({ verify: (ref) => verifyOk(ref, { status: "failed" }) });
    await expect(learner.action(api.billing.verifyPayment, { txRef })).resolves.toEqual({ status: "failed" });

    const payment = await t.run(async (ctx) => ctx.db.query("payments").first());
    expect(payment).toMatchObject({ status: "failed", failureReason: "Flutterwave reported the payment as failed." });
    expect(await t.run(async (ctx) => ctx.db.query("subscriptions").collect())).toHaveLength(0);

    // Even if someone re-checks or a webhook arrives later, a failed payment stays failed.
    installFetch({ verify: () => { throw new Error("should not be called"); } });
    await expect(learner.action(api.billing.verifyPayment, { txRef })).resolves.toEqual({ status: "failed" });
    expect(calls).toHaveLength(0);
  });

  test("learners can only verify their own payment references", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    const ada = await who(t, "ada@x.co");
    const bola = await who(t, "bola@x.co");

    const { txRef } = await startCheckout(ada);
    installFetch({ verify: () => { throw new Error("should not be called"); } });
    await expect(bola.action(api.billing.verifyPayment, { txRef })).rejects.toThrow(/couldn't find that payment/);
    await expect(ada.action(api.billing.verifyPayment, { txRef: "CC-NOPE" })).rejects.toThrow(/couldn't find that payment/);
    expect(calls).toHaveLength(0);

    // Bola's billing page does not show Ada's payment.
    expect((await bola.query(api.billing.myBilling, {}))!.payments).toEqual([]);
    expect((await ada.query(api.billing.myBilling, {}))!.payments).toHaveLength(1);
  });
});

// -------------------------------------------------------------------- webhooks

describe("Flutterwave webhook", () => {
  test("rejects missing configuration, wrong signatures, and malformed payloads", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    const learner = await who(t, "ada@x.co");
    const { txRef } = await startCheckout(learner);
    installFetch({ verify: () => { throw new Error("should not be called"); } });

    delete process.env.FLUTTERWAVE_WEBHOOK_HASH;
    expect((await webhook(t, { event: "charge.completed", data: { tx_ref: txRef, status: "successful" } })).status).toBe(503);
    process.env.FLUTTERWAVE_WEBHOOK_HASH = TEST_HASH;

    expect((await webhook(t, { event: "charge.completed", data: { tx_ref: txRef, status: "successful" } }, null)).status).toBe(401);
    expect((await webhook(t, { event: "charge.completed", data: { tx_ref: txRef, status: "successful" } }, "wrong-hash")).status).toBe(401);
    expect((await webhook(t, "{not json")).status).toBe(400);
    expect((await webhook(t, [1, 2, 3])).status).toBe(400);

    // Unrelated events and payloads without a reference are acknowledged but ignored.
    expect((await webhook(t, { event: "transfer.completed", data: { tx_ref: txRef } })).status).toBe(200);
    expect((await webhook(t, { event: "charge.completed", data: { status: "successful" } })).status).toBe(200);
    await settle(t);
    expect(calls).toHaveLength(0);

    const payment = await t.run(async (ctx) => ctx.db.query("payments").first());
    expect(payment!.status).toBe("pending");
    expect(await t.run(async (ctx) => ctx.db.query("subscriptions").collect())).toHaveLength(0);
  });

  test("a signed webhook re-verifies with Flutterwave and activates Pro", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    const learner = await who(t, "ada@x.co");
    const { txRef } = await startCheckout(learner);

    installFetch({ verify: (ref) => verifyOk(ref, { amount: 5000, currency: "NGN", id: 777 }) });
    const res = await webhook(t, {
      event: "charge.completed",
      data: { id: 777, tx_ref: txRef, status: "successful", amount: 5000, currency: "NGN" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    await settle(t);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("verify_by_reference?tx_ref=");

    const payment = await t.run(async (ctx) => ctx.db.query("payments").first());
    expect(payment).toMatchObject({
      status: "successful", providerTransactionId: "777", paidAmount: 5000, paidCurrency: "NGN",
      subscriptionEndsAt: T0 + 5 * DAY,
    });
    const sub = await t.run(async (ctx) => ctx.db.query("subscriptions").first());
    expect(sub).toMatchObject({ status: "active", planId: "monthly", currentPeriodEnd: T0 + 5 * DAY });
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: true, proUntil: T0 + 5 * DAY });
  });

  test("a webhook payload that claims success does not fulfil when Flutterwave's verify API disagrees", async () => {
    const t = newTest();
    const owner = await who(t, "owner@x.co", "owner");
    await configure(owner);
    const learner = await who(t, "ada@x.co");
    const { txRef } = await startCheckout(learner);

    installFetch({ verify: (ref) => verifyOk(ref, { amount: 100, currency: "NGN", id: 888 }) });
    const res = await webhook(t, {
      event: "charge.completed",
      data: { id: 888, tx_ref: txRef, status: "successful", amount: 5000, currency: "NGN" },
    });
    expect(res.status).toBe(200);
    await settle(t);
    expect(calls).toHaveLength(1);

    expect((await t.run(async (ctx) => ctx.db.query("payments").first()))!.status).toBe("pending");
    expect(await t.run(async (ctx) => ctx.db.query("subscriptions").collect())).toHaveLength(0);
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: false });

    // Unknown tx_refs are ignored without calling Flutterwave.
    installFetch({ verify: () => { throw new Error("should not be called"); } });
    expect((await webhook(t, { event: "charge.completed", data: { tx_ref: "CC-UNKNOWN", status: "successful" } })).status).toBe(200);
    await settle(t);
    expect(calls).toHaveLength(0);
  });
});

// ------------------------------------------------------ revocation & overrides

describe("revocation and open-access override", () => {
  test("owner sees payments/subscriptions and can revoke; revocation removes Pro immediately", async () => {
    const t = newTest();
    const { owner, pro } = await seedCourse(t);
    await configure(owner);
    const learner = await who(t, "ada@x.co", undefined, "Ada Obi");
    const editor = await who(t, "editor@x.co", "editor");

    const { txRef } = await startCheckout(learner);
    installFetch({ verify: (ref) => verifyOk(ref, { amount: 5000, currency: "NGN", id: 555 }) });
    await learner.action(api.billing.verifyPayment, { txRef });

    const payments = await owner.query(api.billingAdmin.listPayments, {});
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      userName: "Ada Obi", userEmail: "ada@x.co", planId: "monthly", planLabel: "Pro Monthly",
      amount: 5000, currency: "NGN", status: "successful", txRef, providerTransactionId: "555", providerStatus: "successful",
    });
    const subs = await owner.query(api.billingAdmin.listSubscriptions, {});
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      userName: "Ada Obi", userEmail: "ada@x.co", planId: "monthly", status: "active",
      currentPeriodEnd: T0 + 5 * DAY, startedAt: T0,
    });
    const subId = subs[0]._id;

    expect(await editor.query(api.profiles.me, {})).toMatchObject({ staffRole: "editor" });
    await expect(editor.query(api.billingAdmin.listPayments, {})).rejects.toThrow(/role doesn't allow/);
    await expect(editor.query(api.billingAdmin.listSubscriptions, {})).rejects.toThrow(/role doesn't allow/);
    await expect(editor.mutation(api.billingAdmin.revokeSubscription, { subscriptionId: subId, reason: "Chargeback" })).rejects.toThrow(/role doesn't allow/);
    expect((await t.run(async (ctx) => ctx.db.query("subscriptions").first()))!.status).toBe("active");

    await expect(owner.mutation(api.billingAdmin.revokeSubscription, { subscriptionId: subId, reason: "   " })).rejects.toThrow(/Revocation reason is required/);
    await owner.mutation(api.billingAdmin.revokeSubscription, { subscriptionId: subId, reason: "Chargeback" });

    const sub = await t.run(async (ctx) => ctx.db.query("subscriptions").first());
    expect(sub!.status).toBe("revoked");
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: false, proUntil: null });
    expect((await learner.query(api.learn.lesson, { lessonId: pro }))!.access).toEqual({ ok: false, reason: "pro_required" });
    expect((await owner.query(api.billingAdmin.listSubscriptions, {}))[0].status).toBe("revoked");

    // A late expiry timer must not overwrite "revoked" with "expired".
    await t.mutation(internal.billing.expireSubscription, { subscriptionId: subId, expectedEnd: T0 + 5 * DAY });
    expect((await t.run(async (ctx) => ctx.db.get(subId)))!.status).toBe("revoked");

    // Revoking again is a no-op; the audit log records the revocation.
    await expect(owner.mutation(api.billingAdmin.revokeSubscription, { subscriptionId: subId, reason: "Again" })).resolves.toBeNull();
    const log = await t.run(async (ctx) => ctx.db.query("auditLog").collect());
    const revocations = log.filter((l) => l.action === "billing.subscription_revoked");
    expect(revocations).toHaveLength(1);
    expect(revocations[0]).toMatchObject({ detail: "Chargeback", target: subId });

    // A missing subscription is refused.
    await t.run(async (ctx) => { await ctx.db.delete(subId); });
    await expect(owner.mutation(api.billingAdmin.revokeSubscription, { subscriptionId: subId, reason: "Gone" })).rejects.toThrow(/no longer exists/);
  });

  test("openAccess still unlocks Pro lessons without a subscription", async () => {
    const t = newTest();
    const { owner, pro } = await seedCourse(t);
    await configure(owner);
    const learner = await who(t, "ada@x.co");

    expect((await learner.query(api.learn.lesson, { lessonId: pro }))!.access).toEqual({ ok: false, reason: "pro_required" });
    await owner.mutation(api.adminContent.saveSetting, { key: "private.openAccess", value: "true" });
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: true, proUntil: null });
    expect((await learner.query(api.learn.lesson, { lessonId: pro }))!.access.ok).toBe(true);
    expect((await learner.query(api.billing.myBilling, {}))!.subscription).toBeNull();

    await owner.mutation(api.adminContent.saveSetting, { key: "private.openAccess", value: "false" });
    expect(await learner.query(api.profiles.me, {})).toMatchObject({ isPro: false });
    expect((await learner.query(api.learn.lesson, { lessonId: pro }))!.access).toEqual({ ok: false, reason: "pro_required" });
  });
});
