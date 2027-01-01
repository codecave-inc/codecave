import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { auth } from "./auth";
import { webhookHash } from "./billingPlans";

const http = httpRouter();

// Wires up Convex Auth's own HTTP routes (sign-in, sign-out, etc.)
auth.addHttpRoutes(http);

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Flutterwave webhook. We only use the verified `tx_ref` as a trigger:
 * the transaction is then re-checked against Flutterwave's verify API
 * before any Pro access is granted, so a spoofed payload cannot fulfil
 * a payment even if the hash were ever leaked.
 */
http.route({
  path: "/billing/flutterwave",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const expected = webhookHash();
    if (!expected) {
      console.error("Flutterwave webhook received but FLUTTERWAVE_WEBHOOK_HASH is not set.");
      return new Response("Webhook not configured", { status: 503 });
    }
    const got = req.headers.get("verif-hash") ?? "";
    if (!safeEqual(got, expected)) return new Response("Invalid signature", { status: 401 });

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return new Response("Bad payload", { status: 400 });
    const payload = body as Record<string, unknown>;
    const data = payload.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? (payload.data as Record<string, unknown>) : null;
    const txRef = data && typeof data.tx_ref === "string" ? data.tx_ref : null;
    if (payload.event === "charge.completed" && txRef) {
      await ctx.scheduler.runAfter(0, internal.billing.verifyByWebhook, { txRef });
    }
    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }),
});

export default http;
