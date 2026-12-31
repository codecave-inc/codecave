import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { CONTENT_ROLES, logAudit, requireRole } from "./permissions";
import { streamChat } from "./aiGateway";
import { keyConfigured, loadAiSettings } from "./aiSettings";
import { cleanOptionalText, fail } from "./validation";
import {
  ASSESSMENT_TYPES,
  QUESTION_WRITER_SYSTEM,
  REVIEW_MODES,
  buildQuestionWriterPrompt,
  cleanQuestionInput,
  inferReviewMode,
  parseGeneratedQuestions,
  questionTypeValidator,
  reviewModeValidator,
  summarizeAttempt,
} from "./assessmentValidation";
import type { AssessmentType, CleanQuestion, ReviewMode } from "./assessmentValidation";

/** Admin-side assessment questions, grading queue and question generation. */

function questionFields(q: CleanQuestion) {
  return {
    type: q.type,
    prompt: q.prompt,
    options: q.options,
    rubric: q.rubric,
    modelAnswer: q.modelAnswer,
    points: q.points,
    reviewMode: q.reviewMode,
    correctOptionId: q.correctOptionId,
  };
}

/** Called from actions (which cannot call requireRole directly because they have no db). */
export const gate = internalQuery({
  args: {},
  handler: async (ctx) => {
    const { userId } = await requireRole(ctx, CONTENT_ROLES);
    const user = await ctx.db.get(userId);
    return { userId, label: user?.name?.trim() || user?.email || "Admin" };
  },
});

export const listQuestions = query({
  args: { lessonId: v.id("lessons") },
  handler: async (ctx, { lessonId }) => {
    await requireRole(ctx, CONTENT_ROLES);
    const rows = await ctx.db.query("assessmentQuestions").withIndex("by_lessonId_and_order", (q) => q.eq("lessonId", lessonId)).take(100);
    return rows.sort((a, b) => a.order - b.order);
  },
});

export const saveQuestion = mutation({
  args: {
    questionId: v.optional(v.id("assessmentQuestions")),
    lessonId: v.id("lessons"),
    type: questionTypeValidator,
    prompt: v.string(),
    options: v.optional(v.array(v.string())),
    correctIndex: v.optional(v.number()),
    rubric: v.string(),
    modelAnswer: v.string(),
    points: v.number(),
    reviewMode: reviewModeValidator,
  },
  handler: async (ctx, a) => {
    await requireRole(ctx, CONTENT_ROLES);
    const lesson = await ctx.db.get(a.lessonId);
    if (!lesson) fail("That lesson no longer exists.");
    const clean = cleanQuestionInput(a);
    const now = Date.now();
    if (a.questionId) {
      const existing = await ctx.db.get(a.questionId);
      if (!existing || existing.lessonId !== a.lessonId) fail("That question doesn't exist in this lesson.");
      await ctx.db.patch(a.questionId, { ...questionFields(clean), updatedAt: now });
      return a.questionId;
    }
    const siblings = await ctx.db.query("assessmentQuestions").withIndex("by_lessonId_and_order", (q) => q.eq("lessonId", a.lessonId)).take(100);
    const order = siblings.reduce((m, s) => Math.max(m, s.order), 0) + 1;
    return await ctx.db.insert("assessmentQuestions", {
      lessonId: a.lessonId,
      courseId: lesson.courseId,
      order,
      ...questionFields(clean),
      status: "draft",
      generatedByAi: false,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const setApproval = mutation({
  args: { questionId: v.id("assessmentQuestions"), approved: v.boolean() },
  handler: async (ctx, { questionId, approved }) => {
    await requireRole(ctx, CONTENT_ROLES);
    const q = await ctx.db.get(questionId);
    if (!q) fail("That question no longer exists.");
    await ctx.db.patch(questionId, { status: approved ? "approved" : "draft", updatedAt: Date.now() });
    return null;
  },
});

export const deleteQuestion = mutation({
  args: { questionId: v.id("assessmentQuestions") },
  handler: async (ctx, { questionId }) => {
    const { userId } = await requireRole(ctx, CONTENT_ROLES);
    const q = await ctx.db.get(questionId);
    if (!q) fail("That question no longer exists.");
    await ctx.db.delete(questionId);
    await logAudit(ctx, { actorId: userId, action: "assessment.question_deleted", target: questionId, detail: q.lessonId });
    return null;
  },
});

export const generationContext = internalQuery({
  args: { lessonId: v.id("lessons") },
  handler: async (ctx, { lessonId }) => {
    await requireRole(ctx, CONTENT_ROLES);
    const lesson = await ctx.db.get(lessonId);
    if (!lesson) fail("That lesson no longer exists.");
    const course = await ctx.db.get(lesson.courseId);
    const mod = lesson.moduleId ? await ctx.db.get(lesson.moduleId) : null;
    const chunks = await ctx.db.query("transcriptChunks").withIndex("by_lessonId", (q) => q.eq("lessonId", lessonId)).take(1500);
    if (chunks.length === 0) fail("Upload the lesson transcript first — the AI writes questions from what the lesson actually teaches.");
    const transcript = chunks.sort((a, b) => a.order - b.order).map((c) => c.text).join("\n").slice(0, 14000);
    const s = await loadAiSettings(ctx);
    const model = s.modelGrading || s.modelChat;
    return {
      provider: s.provider,
      model,
      ready: keyConfigured(s.provider) && !!model,
      lesson: {
        courseTitle: course?.title ?? "",
        moduleTitle: mod?.title ?? null,
        lessonTitle: lesson.title,
        lessonNumber: lesson.number,
        summary: lesson.summary,
        objectives: lesson.objectives,
        keyConcepts: lesson.keyConcepts,
        taskMd: lesson.taskMd,
        studentOutput: lesson.studentOutput,
        evidenceMd: lesson.evidenceMd,
        transcript,
      },
    };
  },
});

export const addGenerated = internalMutation({
  args: { lessonId: v.id("lessons"), actorId: v.id("users"), items: v.array(v.any()) },
  handler: async (ctx, { lessonId, actorId, items }) => {
    const lesson = await ctx.db.get(lessonId);
    if (!lesson) fail("That lesson no longer exists.");
    const siblings = await ctx.db.query("assessmentQuestions").withIndex("by_lessonId_and_order", (q) => q.eq("lessonId", lessonId)).take(100);
    let order = siblings.reduce((m, s) => Math.max(m, s.order), 0) + 1;
    const now = Date.now();
    let added = 0;
    for (const raw of items) {
      const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const type = typeof item.type === "string" ? item.type : "";
      if (!(ASSESSMENT_TYPES as readonly string[]).includes(type)) continue;
      const options = Array.isArray(item.options)
        ? item.options.map((o: unknown) => (typeof o === "string" ? o : typeof (o as { text?: unknown })?.text === "string" ? (o as { text: string }).text : ""))
        : undefined;
      const correctIndex = typeof item.correctIndex === "number" ? item.correctIndex : undefined;
      const pointsRaw = Number(item.points);
      const points = Number.isFinite(pointsRaw) ? Math.round(Math.max(5, Math.min(100, pointsRaw))) : 20;
      const reviewMode =
        typeof item.reviewMode === "string" && (REVIEW_MODES as readonly string[]).includes(item.reviewMode)
          ? (item.reviewMode as ReviewMode)
          : inferReviewMode(type as AssessmentType);
      try {
        const clean = cleanQuestionInput({
          type,
          prompt: typeof item.prompt === "string" ? item.prompt : "",
          options,
          correctIndex,
          rubric: typeof item.rubric === "string" ? item.rubric : "",
          modelAnswer: typeof item.modelAnswer === "string" ? item.modelAnswer : "",
          points,
          reviewMode,
        });
        await ctx.db.insert("assessmentQuestions", {
          lessonId,
          courseId: lesson.courseId,
          order: order++,
          ...questionFields(clean),
          status: "draft",
          generatedByAi: true,
          createdAt: now,
          updatedAt: now,
        });
        added++;
      } catch {
        // Skip a malformed question; the rest are still saved as drafts.
      }
    }
    if (added > 0) await logAudit(ctx, { actorId, action: "assessment.generated", target: lessonId, detail: `${added} draft questions` });
    return added;
  },
});

export const generate = action({
  args: { lessonId: v.id("lessons"), count: v.number() },
  handler: async (ctx, { lessonId, count }) => {
    const staff = await ctx.runQuery(internal.assessmentAdmin.gate, {});
    if (!Number.isInteger(count) || count < 1 || count > 8) fail("Choose 1 to 8 questions to generate.");
    const info = await ctx.runQuery(internal.assessmentAdmin.generationContext, { lessonId });
    if (!info.ready) throw new ConvexError("Set up the AI provider (and a grading or chat model) in AI Settings first.");
    let raw: string;
    try {
      const r = await streamChat({
        provider: info.provider as Parameters<typeof streamChat>[0]["provider"],
        model: info.model,
        system: QUESTION_WRITER_SYSTEM,
        messages: [{ role: "user", content: buildQuestionWriterPrompt(info.lesson, count) }],
        maxTokens: 2000,
        onDelta: () => undefined,
      });
      raw = r.text;
    } catch (e) {
      console.error("Assessment generation failed:", e instanceof Error ? e.message : e);
      throw new ConvexError("The AI couldn't write questions just now. Please try again in a moment.");
    }
    const parsed = parseGeneratedQuestions(raw);
    if (parsed.length === 0) throw new ConvexError("The AI didn't return usable questions. Please try again.");
    const added: number = await ctx.runMutation(internal.assessmentAdmin.addGenerated, {
      lessonId,
      actorId: staff.userId,
      items: parsed.slice(0, count),
    });
    return { added };
  },
});

export const queue = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, CONTENT_ROLES);
    const attempts = await ctx.db.query("assessmentAttempts").withIndex("by_status", (q) => q.eq("status", "pending_review")).order("desc").take(50);
    const out = [];
    for (const at of attempts) {
      const user = await ctx.db.get(at.userId);
      const lesson = await ctx.db.get(at.lessonId);
      const answers = await ctx.db.query("assessmentAnswers").withIndex("by_attemptId", (q) => q.eq("attemptId", at._id)).take(50);
      const items = [];
      for (const ans of answers) {
        const fileUrl = ans.fileId ? await ctx.storage.getUrl(ans.fileId) : null;
        items.push({
          answerId: ans._id,
          type: ans.type,
          prompt: ans.prompt,
          rubric: ans.rubric,
          text: ans.text ?? null,
          optionId: ans.optionId ?? null,
          options: ans.options,
          url: ans.url ?? null,
          fileUrl,
          fileName: ans.fileName ?? null,
          status: ans.status,
          gradedBy: ans.gradedBy ?? null,
          confidence: ans.confidence ?? null,
          flags: ans.flags,
          score: ans.score ?? null,
          feedback: ans.feedback ?? null,
          max: ans.points,
        });
      }
      out.push({
        attemptId: at._id,
        student: user?.name?.trim() || user?.email || "Student",
        lessonTitle: lesson?.title ?? "Lesson",
        number: at.number,
        reviewRequested: at.reviewRequested,
        reviewNote: at.reviewNote ?? null,
        items,
      });
    }
    return out;
  },
});

export const gradeAnswer = mutation({
  args: { answerId: v.id("assessmentAnswers"), score: v.number(), feedback: v.string() },
  handler: async (ctx, a) => {
    const { userId } = await requireRole(ctx, CONTENT_ROLES);
    const answer = await ctx.db.get(a.answerId);
    if (!answer) fail("That answer no longer exists.");
    const attempt = await ctx.db.get(answer.attemptId);
    if (!attempt) fail("That attempt no longer exists.");
    if (attempt.status === "released") fail("This attempt has already been released. The learner can ask for a review to reopen it.");
    if (attempt.status === "grading") fail("Wait for the AI grading to finish before grading by hand.");
    if (!Number.isFinite(a.score) || a.score < 0 || a.score > answer.points) fail(`Score must be between 0 and ${answer.points}.`);
    const score = Math.round(a.score * 100) / 100;
    const feedback = cleanOptionalText(a.feedback, "Feedback", 2000);
    const staff = await ctx.db.get(userId);
    const label = staff?.name?.trim() || staff?.email || "Admin";
    await ctx.db.patch(answer._id, { score, feedback, status: "graded", gradedBy: label });
    await ctx.db.patch(attempt._id, { updatedAt: Date.now() });
    return null;
  },
});

export const resolveAttempt = mutation({
  args: { attemptId: v.id("assessmentAttempts") },
  handler: async (ctx, { attemptId }) => {
    const { userId } = await requireRole(ctx, CONTENT_ROLES);
    const at = await ctx.db.get(attemptId);
    if (!at) fail("That attempt no longer exists.");
    if (at.status === "grading") fail("Wait for the AI grading to finish first.");
    if (at.status !== "pending_review") fail("This attempt isn't waiting for review.");
    const answers = await ctx.db.query("assessmentAnswers").withIndex("by_attemptId", (q) => q.eq("attemptId", attemptId)).take(50);
    if (answers.length === 0) fail("This attempt has no answers.");
    if (answers.some((x) => x.status !== "graded")) fail("Grade every answer before releasing the result.");
    const summary = summarizeAttempt(answers);
    const now = Date.now();
    await ctx.db.patch(attemptId, {
      status: "released",
      ...summary,
      releasedAt: now,
      reviewRequested: false,
      updatedAt: now,
    });
    await logAudit(ctx, {
      actorId: userId,
      action: "assessment.released",
      target: attemptId,
      detail: `${summary.passed ? "passed" : "not passed"} ${summary.pct}%`,
    });
    return null;
  },
});
