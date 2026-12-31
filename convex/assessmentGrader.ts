import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { streamChat } from "./aiGateway";
import { keyConfigured, loadAiSettings } from "./aiSettings";
import { GRADER_SYSTEM, buildGraderUserPrompt, gradeDecision, parseGradeJson, summarizeAttempt } from "./assessmentValidation";

/**
 * Background grading of written answers. Runs after submitAttempt saves
 * the attempt. Multiple-choice answers are already graded synchronously;
 * here each pending answer is sent to the grading model (modelGrading,
 * falling back to modelChat). Anything uncertain, flagged, or configured
 * for human review goes to the admin grading queue instead of blocking
 * the learner.
 */

type GradePatch = {
  answerId: Id<"assessmentAnswers">;
  status: "graded" | "needs_review";
  score?: number;
  feedback?: string;
  gradedBy?: string;
  confidence?: number;
  flags: string[];
};

export const loadAttempt = internalQuery({
  args: { attemptId: v.id("assessmentAttempts") },
  handler: async (ctx, { attemptId }) => {
    const attempt = await ctx.db.get(attemptId);
    if (!attempt || attempt.status !== "grading") return null;
    const answers = (
      await ctx.db.query("assessmentAnswers").withIndex("by_attemptId", (q) => q.eq("attemptId", attemptId)).take(50)
    ).filter((a) => a.status === "pending");
    if (answers.length === 0) return { attemptId, answers: [], provider: "", model: "", maxTokens: 600, ready: false };
    const s = await loadAiSettings(ctx);
    const model = s.modelGrading || s.modelChat;
    return {
      attemptId,
      answers,
      provider: s.provider,
      model,
      maxTokens: Math.max(500, Math.min(1200, s.maxOutputTokens)),
      ready: keyConfigured(s.provider) && !!model,
    };
  },
});

export const applyGrades = internalMutation({
  args: {
    attemptId: v.id("assessmentAttempts"),
    grades: v.array(
      v.object({
        answerId: v.id("assessmentAnswers"),
        status: v.union(v.literal("graded"), v.literal("needs_review")),
        score: v.optional(v.number()),
        feedback: v.optional(v.string()),
        gradedBy: v.optional(v.string()),
        confidence: v.optional(v.number()),
        flags: v.array(v.string()),
      })
    ),
  },
  handler: async (ctx, { attemptId, grades }) => {
    const attempt = await ctx.db.get(attemptId);
    if (!attempt || attempt.status !== "grading") return;
    for (const g of grades) {
      const ans = await ctx.db.get(g.answerId);
      if (!ans || ans.attemptId !== attemptId || ans.status !== "pending") continue;
      await ctx.db.patch(ans._id, {
        status: g.status,
        ...(g.score !== undefined ? { score: g.score } : {}),
        ...(g.feedback !== undefined ? { feedback: g.feedback } : {}),
        ...(g.gradedBy !== undefined ? { gradedBy: g.gradedBy } : {}),
        ...(g.confidence !== undefined ? { confidence: g.confidence } : {}),
        flags: [...ans.flags, ...g.flags],
      });
    }
    let answers = await ctx.db.query("assessmentAnswers").withIndex("by_attemptId", (q) => q.eq("attemptId", attemptId)).take(50);
    for (const ans of answers) {
      if (ans.status === "pending") {
        await ctx.db.patch(ans._id, { status: "needs_review", flags: [...ans.flags, "AI grading didn't finish"] });
      }
    }
    answers = await ctx.db.query("assessmentAnswers").withIndex("by_attemptId", (q) => q.eq("attemptId", attemptId)).take(50);
    const summary = summarizeAttempt(answers);
    const now = Date.now();
    if (answers.some((a) => a.status === "needs_review")) {
      await ctx.db.patch(attemptId, { status: "pending_review", ...summary, updatedAt: now });
    } else {
      await ctx.db.patch(attemptId, {
        status: "released",
        ...summary,
        releasedAt: now,
        reviewRequested: false,
        updatedAt: now,
      });
    }
  },
});

export const gradeAttempt = internalAction({
  args: { attemptId: v.id("assessmentAttempts") },
  handler: async (ctx, { attemptId }) => {
    const job = await ctx.runQuery(internal.assessmentGrader.loadAttempt, { attemptId });
    if (!job) return;
    const pending = job.answers;
    if (pending.length === 0) return;
    const grades: GradePatch[] = [];

    if (!job.ready) {
      for (const ans of pending) {
        grades.push({ answerId: ans._id, status: "needs_review", flags: ["AI grading is not set up"] });
      }
      await ctx.runMutation(internal.assessmentGrader.applyGrades, { attemptId, grades });
      return;
    }

    for (const ans of pending) {
      const answerText = (ans.type === "link" ? ans.url ?? "" : ans.text ?? "").trim();
      if (!answerText) {
        grades.push({ answerId: ans._id, status: "needs_review", flags: ["Empty answer"] });
        continue;
      }
      try {
        const r = await streamChat({
          provider: job.provider as Parameters<typeof streamChat>[0]["provider"],
          model: job.model,
          system: GRADER_SYSTEM,
          messages: [
            {
              role: "user",
              content: buildGraderUserPrompt({
                type: ans.type,
                prompt: ans.prompt,
                points: ans.points,
                rubric: ans.rubric,
                modelAnswer: ans.modelAnswer,
                answerText,
              }),
            },
          ],
          maxTokens: job.maxTokens,
          onDelta: () => undefined,
        });
        const parsed = parseGradeJson(r.text, ans.points);
        if (!parsed) {
          grades.push({ answerId: ans._id, status: "needs_review", flags: ["AI grading could not be read"] });
          continue;
        }
        const d = gradeDecision(ans.reviewMode, parsed);
        grades.push({
          answerId: ans._id,
          status: d.status,
          score: d.score,
          feedback: d.feedback,
          gradedBy: "AI",
          confidence: d.confidence,
          flags: d.flags,
        });
      } catch (e) {
        console.error(`Assessment grading failed for answer ${ans._id}:`, e instanceof Error ? e.message : e);
        grades.push({ answerId: ans._id, status: "needs_review", flags: ["AI grading failed — needs a person"] });
      }
    }
    await ctx.runMutation(internal.assessmentGrader.applyGrades, { attemptId, grades });
  },
});
