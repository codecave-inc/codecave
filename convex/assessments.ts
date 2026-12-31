import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { currentUser, lessonAccess } from "./entitlements";
import { rateLimiter } from "./rateLimits";
import { cleanOptionalText, cleanText, fail } from "./validation";
import { MAX_UPLOAD_BYTES, PASS_PCT, cleanSubmissionUrl, summarizeAttempt } from "./assessmentValidation";
import type { AssessmentType, ReviewMode } from "./assessmentValidation";

/**
 * Learner-facing lesson checks. Questions only become visible once staff
 * approve them, and answers always resolve the learner from the session.
 * Model answers and feedback are only returned after the attempt has been
 * released, and model answers only when the learner passed.
 */

export const lessonAssessment = query({
  args: { lessonId: v.id("lessons") },
  handler: async (ctx, { lessonId }) => {
    const userId = await currentUser(ctx);
    const lesson = await ctx.db.get(lessonId);
    if (!userId || !lesson) return null;
    const access = await lessonAccess(ctx, userId, lesson);
    if (!access.ok) return null;

    const approved = await ctx.db
      .query("assessmentQuestions")
      .withIndex("by_lessonId_and_status", (q) => q.eq("lessonId", lessonId).eq("status", "approved"))
      .take(50);
    const questions = approved
      .sort((a, b) => a.order - b.order)
      .map((q) => ({ _id: q._id, type: q.type, prompt: q.prompt, options: q.options, points: q.points, order: q.order }));

    const attempts = await ctx.db
      .query("assessmentAttempts")
      .withIndex("by_userId_and_lessonId", (q) => q.eq("userId", userId).eq("lessonId", lessonId))
      .take(50);
    attempts.sort((a, b) => b.submittedAt - a.submittedAt || b.number - a.number);

    const shaped = [];
    for (const at of attempts) {
      const common = { _id: at._id, number: at.number, status: at.status, submittedAt: at.submittedAt, reviewRequested: at.reviewRequested };
      if (at.status !== "released") {
        shaped.push({ ...common, releasedAt: null, score: null, maxScore: null, pct: null, passed: null, results: [] });
        continue;
      }
      const rows = await ctx.db.query("assessmentAnswers").withIndex("by_attemptId", (q) => q.eq("attemptId", at._id)).take(50);
      const results = [];
      for (const ans of rows) {
        const fileUrl = ans.fileId ? await ctx.storage.getUrl(ans.fileId) : null;
        const selected = ans.optionId ? ans.options.find((o) => o.id === ans.optionId)?.text ?? null : null;
        results.push({
          questionId: ans.questionId,
          type: ans.type,
          prompt: ans.prompt,
          options: ans.options,
          points: ans.points,
          yourAnswer: {
            optionId: ans.optionId ?? null,
            selectedOption: selected,
            text: ans.text ?? null,
            url: ans.url ?? null,
            fileName: ans.fileName ?? null,
            fileUrl,
          },
          score: ans.score ?? null,
          feedback: ans.feedback ?? null,
          gradedBy: ans.gradedBy ?? null,
          modelAnswer: at.passed ? ans.modelAnswer : null,
        });
      }
      shaped.push({ ...common, releasedAt: at.releasedAt ?? null, score: at.score, maxScore: at.maxScore, pct: at.pct, passed: at.passed, results });
    }

    return { questions, attempts: shaped, passPct: PASS_PCT };
  },
});

/** Direct browser upload for screenshot/document answers. */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await currentUser(ctx);
    if (!userId) fail("Please sign in.");
    return await ctx.storage.generateUploadUrl();
  },
});

export const submitAttempt = mutation({
  args: {
    lessonId: v.id("lessons"),
    answers: v.array(
      v.object({
        questionId: v.id("assessmentQuestions"),
        optionId: v.optional(v.string()),
        text: v.optional(v.string()),
        url: v.optional(v.string()),
        fileId: v.optional(v.id("_storage")),
        fileName: v.optional(v.string()),
      })
    ),
  },
  handler: async (ctx, a) => {
    const userId = await currentUser(ctx);
    const lesson = await ctx.db.get(a.lessonId);
    if (!userId || !lesson) fail("Please sign in.");
    const access = await lessonAccess(ctx, userId, lesson);
    if (!access.ok) fail("This lesson isn't available.");

    const questions = (
      await ctx.db
        .query("assessmentQuestions")
        .withIndex("by_lessonId_and_status", (q) => q.eq("lessonId", a.lessonId).eq("status", "approved"))
        .take(50)
    ).sort((x, y) => x.order - y.order);
    if (questions.length === 0) fail("This lesson doesn't have a check yet.");

    const lim = await rateLimiter.limit(ctx, "assessmentSubmitPerUser", { key: userId });
    if (!lim.ok) throw new ConvexError("You're submitting very quickly. Please wait a little while and try again.");

    const previous = await ctx.db
      .query("assessmentAttempts")
      .withIndex("by_userId_and_lessonId", (q) => q.eq("userId", userId).eq("lessonId", a.lessonId))
      .take(50);
    if (previous.some((at) => at.status === "grading")) fail("Your previous attempt is still being graded. Please wait for it to finish.");
    if (previous.some((at) => at.status === "pending_review")) fail("Your previous attempt is waiting for a teacher to review it. Please wait for the result.");

    const byQuestion = new Map<string, (typeof a.answers)[number]>();
    for (const ans of a.answers) {
      if (byQuestion.has(ans.questionId)) fail("Each question can only be answered once.");
      byQuestion.set(ans.questionId, ans);
    }
    if (a.answers.length !== questions.length || questions.some((q) => !byQuestion.has(q._id))) {
      fail("Please answer every question before submitting.");
    }

    const snapshots = [];
    for (const q of questions) {
      const ans = byQuestion.get(q._id)!;
      let optionId: string | undefined, text: string | undefined, url: string | undefined, fileId: typeof ans.fileId, fileName: string | undefined;
      if (q.type === "multiple_choice") {
        if (!q.options.some((o) => o.id === ans.optionId)) fail("Choose an option for every multiple-choice question.");
        optionId = ans.optionId;
      } else if (q.type === "short_answer" || q.type === "list" || q.type === "paragraph") {
        const max = q.type === "short_answer" ? 2000 : q.type === "list" ? 4000 : 8000;
        text = cleanText(ans.text ?? "", "Answer", max);
      } else if (q.type === "link") {
        url = cleanSubmissionUrl(ans.url ?? "");
      } else {
        if (!ans.fileId) fail("Upload a file for every upload question.");
        const meta = await ctx.db.system.get("_storage", ans.fileId);
        if (!meta) fail("That upload didn't finish. Please upload the file again.");
        if (meta.size > MAX_UPLOAD_BYTES) fail("That file is too large (maximum 15 MB).");
        fileId = ans.fileId;
        fileName = cleanOptionalText(ans.fileName, "File name", 200) ?? "Uploaded file";
      }

      let status: "pending" | "graded" | "needs_review";
      let score: number | undefined;
      let feedback: string | undefined;
      let gradedBy: string | undefined;
      let confidence: number | undefined;
      const flags: string[] = [];
      if (q.type === "multiple_choice") {
        const correct = optionId === q.correctOptionId;
        status = "graded";
        score = correct ? q.points : 0;
        feedback = correct ? "Correct." : "Not quite — review the lesson and try again.";
        gradedBy = "Auto";
        confidence = 1;
      } else if (q.reviewMode === "admin_only") {
        status = "needs_review";
      } else if (q.type === "screenshot" || q.type === "document") {
        status = "needs_review";
        flags.push("Uploaded file needs a person to review it");
      } else {
        status = "pending";
      }

      snapshots.push({
        questionId: q._id,
        type: q.type as AssessmentType,
        prompt: q.prompt,
        options: q.options,
        points: q.points,
        rubric: q.rubric,
        modelAnswer: q.modelAnswer,
        reviewMode: q.reviewMode as ReviewMode,
        ...(optionId !== undefined ? { optionId } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(url !== undefined ? { url } : {}),
        ...(fileId !== undefined ? { fileId } : {}),
        ...(fileName !== undefined ? { fileName } : {}),
        status,
        ...(score !== undefined ? { score } : {}),
        ...(feedback !== undefined ? { feedback } : {}),
        ...(gradedBy !== undefined ? { gradedBy } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
        flags,
      });
    }

    const now = Date.now();
    const anyPending = snapshots.some((s) => s.status === "pending");
    const anyNeedsReview = snapshots.some((s) => s.status === "needs_review");
    const summary = summarizeAttempt(snapshots);
    const allGraded = !anyPending && !anyNeedsReview;
    const status = anyPending ? ("grading" as const) : anyNeedsReview ? ("pending_review" as const) : ("released" as const);

    const attemptId = await ctx.db.insert("assessmentAttempts", {
      userId,
      lessonId: a.lessonId,
      courseId: lesson.courseId,
      number: previous.length + 1,
      status,
      ...summary,
      reviewRequested: false,
      submittedAt: now,
      updatedAt: now,
      ...(allGraded ? { releasedAt: now } : {}),
    });
    for (const s of snapshots) {
      await ctx.db.insert("assessmentAnswers", { attemptId, userId, lessonId: a.lessonId, ...s });
    }
    if (anyPending) await ctx.scheduler.runAfter(0, internal.assessmentGrader.gradeAttempt, { attemptId });
    return { attemptId };
  },
});

export const requestReview = mutation({
  args: { attemptId: v.id("assessmentAttempts"), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await currentUser(ctx);
    if (!userId) fail("Please sign in.");
    const at = await ctx.db.get(a.attemptId);
    if (!at || at.userId !== userId) fail("That attempt doesn't exist.");
    if (at.status === "grading") fail("Your attempt is still being graded. Please wait for the result.");
    const note = cleanOptionalText(a.note, "Review note", 600);
    await ctx.db.patch(at._id, {
      status: "pending_review",
      reviewRequested: true,
      reviewNote: note,
      updatedAt: Date.now(),
    });
    return null;
  },
});
