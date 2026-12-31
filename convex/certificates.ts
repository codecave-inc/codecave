import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { currentUser } from "./entitlements";
import { SITE_ROLES, logAudit, requireRole } from "./permissions";
import { cleanOptionalText, cleanText, fail } from "./validation";
import { loadAiSettings } from "./aiSettings";

/**
 * Course certificates. A learner earns one by passing the lesson check
 * on every published lesson that has approved questions. Claiming is
 * gated by the owner's "certificatesEnabled" setting; staff with a site
 * role can list and revoke certificates. The code can be verified by
 * anyone with the link (no personal data beyond the printed name).
 */

async function requirementsFor(ctx: QueryCtx | MutationCtx, userId: Id<"users">, courseId: Id<"courses">) {
  const lessons = (
    await ctx.db.query("lessons").withIndex("by_courseId", (q) => q.eq("courseId", courseId)).take(500)
  )
    .filter((l) => l.status === "published")
    .sort((a, b) => a.order - b.order);
  const out = [];
  for (const l of lessons) {
    const approved = await ctx.db
      .query("assessmentQuestions")
      .withIndex("by_lessonId_and_status", (q) => q.eq("lessonId", l._id).eq("status", "approved"))
      .take(1);
    if (approved.length === 0) continue;
    const attempts = await ctx.db
      .query("assessmentAttempts")
      .withIndex("by_userId_and_lessonId", (q) => q.eq("userId", userId).eq("lessonId", l._id))
      .take(50);
    const released = attempts.filter((a) => a.status === "released");
    const bestPct = released.reduce((m, a) => Math.max(m, a.pct), 0);
    out.push({
      lessonId: l._id,
      lessonTitle: l.title,
      number: l.number,
      passed: released.some((a) => a.passed),
      bestPct,
    });
  }
  return out;
}

export const courseStatus = query({
  args: { courseId: v.id("courses") },
  handler: async (ctx, { courseId }) => {
    const userId = await currentUser(ctx);
    if (!userId) return null;
    const course = await ctx.db.get(courseId);
    if (!course || course.status !== "published") return null;
    const settings = await loadAiSettings(ctx);
    const requirements = await requirementsFor(ctx, userId, courseId);
    const cert = await ctx.db
      .query("certificates")
      .withIndex("by_userId_and_courseId", (q) => q.eq("userId", userId).eq("courseId", courseId))
      .first();
    return {
      certificatesEnabled: settings.certificatesEnabled,
      requirements,
      ready: requirements.length > 0 && requirements.every((r) => r.passed),
      certificate: cert
        ? {
            _id: cert._id,
            code: cert.code,
            status: cert.status,
            issuedAt: cert.issuedAt,
            revokedReason: cert.revokedReason ?? null,
          }
        : null,
    };
  },
});

export const claim = mutation({
  args: { courseId: v.id("courses"), displayName: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await currentUser(ctx);
    if (!userId) fail("Please sign in.");
    const course = await ctx.db.get(a.courseId);
    if (!course || course.status !== "published") fail("This course isn't available.");
    const settings = await loadAiSettings(ctx);
    if (!settings.certificatesEnabled) fail("Certificates aren't open yet. Keep learning — we'll let you know when they are.");

    const existing = await ctx.db
      .query("certificates")
      .withIndex("by_userId_and_courseId", (q) => q.eq("userId", userId).eq("courseId", a.courseId))
      .first();
    if (existing) {
      if (existing.status === "revoked") fail("This certificate has been revoked. Please contact support if you think that's a mistake.");
      return { code: existing.code, alreadyIssued: true as const };
    }

    const requirements = await requirementsFor(ctx, userId, a.courseId);
    if (requirements.length === 0) fail("This course doesn't have assessments yet, so certificates aren't available.");
    if (requirements.some((r) => !r.passed)) fail("Pass the check on every assessed lesson first.");

    let name = cleanOptionalText(a.displayName, "Name on certificate", 100);
    if (!name) {
      const user = await ctx.db.get(userId);
      const fromProfile = user?.name?.trim();
      if (fromProfile) name = cleanText(fromProfile, "Name on certificate", 100);
    }
    if (!name || name.length < 2) fail("Add the name you want printed on your certificate.");

    const code = await newCode(ctx);
    const id = await ctx.db.insert("certificates", {
      userId,
      courseId: a.courseId,
      displayName: name,
      courseTitle: course.title,
      issuedAt: Date.now(),
      code,
      status: "active",
    });
    await logAudit(ctx, { actorId: userId, action: "certificate.claimed", target: id, detail: course.slug });
    return { code, alreadyIssued: false as const };
  },
});

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

async function newCode(ctx: MutationCtx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    let s = "";
    for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
    const code = `CC-${s.slice(0, 4)}-${s.slice(4)}`;
    const clash = await ctx.db.query("certificates").withIndex("by_code", (q) => q.eq("code", code)).first();
    if (!clash) return code;
  }
  return fail("Couldn't create a certificate code just now. Please try again.");
}

export const myCertificates = query({
  args: {},
  handler: async (ctx) => {
    const userId = await currentUser(ctx);
    if (!userId) return [];
    const rows = await ctx.db.query("certificates").withIndex("by_userId", (q) => q.eq("userId", userId)).take(100);
    return rows
      .sort((a, b) => b.issuedAt - a.issuedAt)
      .map((c) => ({
        _id: c._id,
        code: c.code,
        courseTitle: c.courseTitle,
        issuedAt: c.issuedAt,
        status: c.status,
        revokedReason: c.revokedReason ?? null,
      }));
  },
});

/** Public verification lookup by certificate code. */
export const getByCode = query({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const normalized = code.trim().toUpperCase().slice(0, 40);
    if (!normalized) return null;
    const c = await ctx.db.query("certificates").withIndex("by_code", (q) => q.eq("code", normalized)).first();
    if (!c) return null;
    return {
      code: c.code,
      displayName: c.displayName,
      courseTitle: c.courseTitle,
      issuedAt: c.issuedAt,
      status: c.status,
      revokedReason: c.status === "revoked" ? c.revokedReason ?? null : null,
    };
  },
});

// ---------------------------------------------------------- admin (site roles)

export const listAll = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, SITE_ROLES);
    const rows = await ctx.db.query("certificates").take(500);
    return rows
      .sort((a, b) => b.issuedAt - a.issuedAt)
      .map((c) => ({
        _id: c._id,
        displayName: c.displayName,
        courseTitle: c.courseTitle,
        issuedAt: c.issuedAt,
        code: c.code,
        status: c.status,
        revokedReason: c.revokedReason ?? null,
      }));
  },
});

export const setRevoked = mutation({
  args: { certificateId: v.id("certificates"), revoked: v.boolean(), reason: v.string() },
  handler: async (ctx, a) => {
    const { userId } = await requireRole(ctx, SITE_ROLES);
    const cert = await ctx.db.get(a.certificateId);
    if (!cert) fail("That certificate no longer exists.");
    if (a.revoked) {
      if (cert.status === "revoked") return null;
      const reason = cleanText(a.reason, "Revocation reason", 300);
      await ctx.db.patch(a.certificateId, { status: "revoked", revokedReason: reason, revokedAt: Date.now() });
      await logAudit(ctx, { actorId: userId, action: "certificate.revoked", target: a.certificateId, detail: reason });
    } else {
      if (cert.status === "active") return null;
      await ctx.db.patch(a.certificateId, { status: "active", revokedReason: undefined, revokedAt: undefined });
      await logAudit(ctx, { actorId: userId, action: "certificate.restored", target: a.certificateId });
    }
    return null;
  },
});
