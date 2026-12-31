/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest } from "./testSetup";
import { parseGradeJson, summarizeAttempt } from "../convex/assessmentValidation";

type T = ReturnType<typeof newTest>;

async function who(t: T, email: string, opts: { role?: "owner" | "editor" | "instructor" | "moderator"; name?: string } = {}) {
  const id = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email, name: opts.name ?? "Ada Obi", emailVerificationTime: Date.now() });
    if (opts.role) await ctx.db.insert("adminProfiles", { userId, role: opts.role, addedAt: Date.now() });
    else await ctx.db.insert("profiles", { userId, createdAt: Date.now(), signupCompletedAt: Date.now() });
    return userId;
  });
  return t.withIdentity({ subject: id });
}

const body = (over: Record<string, unknown> = {}) => ({
  title: "L", status: "published" as const, isFreePreview: true, summary: "Lesson summary", durationMin: 10, objectives: ["o"], keyConcepts: [],
  notesMd: "notes", promptCards: [], taskMd: "task", pitfalls: [], chapters: [], tools: [], studentOutput: "output", evidenceMd: "evidence",
  assetsNote: "", resources: [], recordingFlow: [], youtubeVideoId: "dQw4w9WgXcQ", ...over,
});

/** A published course with lessons 1 and 2 published (free preview), lesson 3 left as a draft. */
async function seed(t: T) {
  const owner = await who(t, "owner@x.co", { role: "owner", name: "Wisdom Arimie" });
  const { courseId } = await owner.mutation(api.courseAdmin.importWebDevOutline, {});
  const tree = (await owner.query(api.courseAdmin.getCourseTree, { courseId }))!;
  const c = tree.course;
  await owner.mutation(api.courseAdmin.updateCourse, {
    courseId, slug: c.slug, title: c.title, status: "published", description: c.description, recommendedOrder: 1, setupGuide: c.setupGuide,
  });
  const by = (n: number) => tree.lessons.find((l) => l.number === n)!._id;
  await owner.mutation(api.courseAdmin.updateLesson, { lessonId: by(1), content: body({ isFreePreview: true }) });
  await owner.mutation(api.courseAdmin.updateLesson, { lessonId: by(2), content: body({ title: "Lesson two", isFreePreview: true }) });
  return { owner, courseId, l1: by(1), l2: by(2), draft: by(3) };
}

async function addQ(owner: Awaited<ReturnType<typeof who>>, lessonId: any, over: Record<string, unknown> = {}) {
  return await owner.mutation(api.assessmentAdmin.saveQuestion, {
    lessonId, type: "short_answer", prompt: "Explain the main idea.", rubric: "SECRET-RUBRIC must mention context and goal",
    modelAnswer: "SECRET-MODEL a clear prompt with context, goal and scope", points: 10, reviewMode: "ai", ...over,
  } as any);
}

async function approve(owner: Awaited<ReturnType<typeof who>>, questionId: any) {
  await owner.mutation(api.assessmentAdmin.setApproval, { questionId, approved: true });
}

async function saveSettings(owner: Awaited<ReturnType<typeof who>>, over: Record<string, unknown> = {}) {
  await owner.mutation(api.aiAdmin.saveSettings, {
    enabled: true, provider: "deepseek", modelChat: "deepseek-chat", modelFallback: "", modelGrading: "",
    dailyFree: 10, dailyPro: 100, monthlyTokenCap: 0, priceInPerM: 0, priceOutPerM: 0, maxOutputTokens: 700, ...over,
  });
}

const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const openai = (parts: string[], usage = { prompt_tokens: 500, completion_tokens: 100 }) =>
  sse([...parts.map((p) => ({ choices: [{ delta: { content: p } }] })), { choices: [], usage }, "[DONE]"]);
const streamResponse = (text: string, status = 200) => new Response(status === 200 ? text : "boom", { status, headers: { "content-type": "text/event-stream" } });
const aiGrade = (score: number, over: Record<string, unknown> = {}) =>
  JSON.stringify({ score, feedback: "Good job.", confidence: 0.9, flags: [], ...over });

type Call = { url: string; headers: Record<string, string>; body: any };
let calls: Call[] = [];
function fakeProvider(handler: (call: Call, n: number) => Response) {
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    const call = { url, headers: init.headers, body: JSON.parse(init.body) };
    calls.push(call);
    return handler(call, calls.length);
  });
}

async function settle(t: T) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-05T10:00:00Z"));
  process.env.DEEPSEEK_API_KEY = "ds-secret-key";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.DEEPSEEK_API_KEY;
});

describe("assessment math and parsing", () => {
  test("summarizeAttempt totals points and applies the 70% pass mark", () => {
    expect(summarizeAttempt([{ points: 10, status: "graded", score: 7 }, { points: 10, status: "graded", score: 7 }]))
      .toEqual({ score: 14, maxScore: 20, pct: 70, passed: true });
    expect(summarizeAttempt([{ points: 10, status: "graded", score: 6 }, { points: 10, status: "graded", score: 7 }]).passed).toBe(false);
    expect(summarizeAttempt([{ points: 10, status: "needs_review" }])).toMatchObject({ score: 0, maxScore: 10, pct: 0, passed: false });
  });
  test("parseGradeJson reads fenced JSON, clamps scores and rejects junk", () => {
    expect(parseGradeJson('```json\n{"score": 12, "feedback":"ok","confidence":0.8,"flags":[]}\n```', 10)).toMatchObject({ score: 10, confidence: 0.8, flags: [] });
    expect(parseGradeJson('Here you go: {"score": 4, "feedback":"fine"}', 10)).toMatchObject({ score: 4, confidence: 0.5 });
    expect(parseGradeJson('{"score": "nope"}', 10)).toBeNull();
    expect(parseGradeJson("not json at all", 10)).toBeNull();
  });
});

describe("assessment questions (staff)", () => {
  test("staff create, validate, approve and delete questions; students and moderators are refused", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const instructor = await who(t, "ins@x.co", { role: "instructor" });
    const student = await who(t, "ada@x.co");
    const moderator = await who(t, "mod@x.co", { role: "moderator" });

    const qid = await instructor.mutation(api.assessmentAdmin.saveQuestion, {
      lessonId: l1, type: "multiple_choice", prompt: "What is 2 + 2?", options: ["3", "4", "5"], correctIndex: 1,
      rubric: "Must be four", modelAnswer: "4", points: 10, reviewMode: "ai",
    });
    await expect(student.query(api.assessmentAdmin.listQuestions, { lessonId: l1 })).rejects.toThrow(/admin access/);
    await expect(student.mutation(api.assessmentAdmin.setApproval, { questionId: qid, approved: true })).rejects.toThrow(/admin access/);
    await expect(moderator.mutation(api.assessmentAdmin.deleteQuestion, { questionId: qid })).rejects.toThrow(/role doesn't allow/);

    await expect(instructor.mutation(api.assessmentAdmin.saveQuestion, {
      lessonId: l1, type: "multiple_choice", prompt: "Bad", options: ["a", "b"], correctIndex: 0, rubric: "", modelAnswer: "", points: 10, reviewMode: "ai",
    })).rejects.toThrow(/3 to 5/);
    await expect(instructor.mutation(api.assessmentAdmin.saveQuestion, {
      lessonId: l1, type: "multiple_choice", prompt: "Bad", options: ["a", "b", "c"], correctIndex: 5, rubric: "", modelAnswer: "", points: 10, reviewMode: "ai",
    })).rejects.toThrow(/which option/);
    await expect(instructor.mutation(api.assessmentAdmin.saveQuestion, {
      lessonId: l1, type: "short_answer", prompt: "x", rubric: "", modelAnswer: "", points: 0, reviewMode: "ai",
    })).rejects.toThrow(/Points/);

    // Drafts are invisible to learners.
    let view = (await student.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.questions).toEqual([]);

    await instructor.mutation(api.assessmentAdmin.setApproval, { questionId: qid, approved: true });
    const list = await instructor.query(api.assessmentAdmin.listQuestions, { lessonId: l1 });
    expect(list[0]).toMatchObject({ status: "approved", correctOptionId: "b", generatedByAi: false });
    expect(list[0].options.map((o: any) => o.id)).toEqual(["a", "b", "c"]);

    view = (await student.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.questions).toHaveLength(1);
    expect(view.questions[0]).toMatchObject({ type: "multiple_choice", prompt: "What is 2 + 2?", points: 10 });
    const wire = JSON.stringify(view);
    expect(wire).not.toContain("Must be four");
    expect(wire).not.toContain("correctOptionId");
    expect(wire).not.toContain("rubric");
    expect(wire).not.toContain("modelAnswer");

    await instructor.mutation(api.assessmentAdmin.deleteQuestion, { questionId: qid });
    expect(await instructor.query(api.assessmentAdmin.listQuestions, { lessonId: l1 })).toHaveLength(0);
    void owner;
  });
});

describe("submitting and grading attempts", () => {
  test("multiple-choice attempts are auto-graded; model answers unlock only after passing", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const q = await addQ(owner, l1, { type: "multiple_choice", prompt: "Pick B", options: ["A", "B", "C"], correctIndex: 1, points: 10, modelAnswer: "SECRET-MODEL" });
    await approve(owner, q);
    const ada = await who(t, "ada@x.co");

    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, optionId: "a" }] });
    let view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "released", score: 0, maxScore: 10, pct: 0, passed: false, number: 1 });
    expect(view.attempts[0].results[0]).toMatchObject({ score: 0, modelAnswer: null });
    expect(view.attempts[0].results[0].feedback).toMatch(/Not quite/);
    expect(JSON.stringify(view)).not.toContain("SECRET-MODEL");

    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, optionId: "b" }] });
    view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "released", score: 10, pct: 100, passed: true, number: 2 });
    expect(view.attempts[0].results[0]).toMatchObject({ score: 10, modelAnswer: "SECRET-MODEL", gradedBy: "Auto" });
    expect(view.attempts).toHaveLength(2);
  });

  test("written answers are graded by AI; rubric and answer stay private until release", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const q = await addQ(owner, l1, { type: "paragraph", prompt: "Describe your prompt.", rubric: "SECRET-RUBRIC", modelAnswer: "SECRET-MODEL", points: 20, reviewMode: "ai" });
    await approve(owner, q);
    const ada = await who(t, "ada@x.co");
    fakeProvider(() => streamResponse(openai([aiGrade(18, { feedback: "Clear and specific.", confidence: 0.92 })])));

    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, text: "My prompt has context, goal and scope." }] });
    let view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0].status).toBe("grading");
    expect(JSON.stringify(view.attempts[0])).not.toContain("Clear and specific");
    // A second submission while grading is refused.
    await expect(ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, text: "Again" }] })).rejects.toThrow(/still being graded/);

    await settle(t);
    view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "released", score: 18, maxScore: 20, pct: 90, passed: true });
    expect(view.attempts[0].results[0]).toMatchObject({ feedback: "Clear and specific.", score: 18, modelAnswer: "SECRET-MODEL", gradedBy: "AI" });
    expect(JSON.stringify(view)).not.toContain("SECRET-RUBRIC");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.deepseek.com/chat/completions");
    const sent = JSON.stringify(calls[0].body.messages);
    expect(sent).toContain("SECRET-RUBRIC");
    expect(sent).toContain("SECRET-MODEL");
    expect(sent).toContain("My prompt has context, goal and scope.");
    expect(sent).toContain("Reply with ONLY the JSON object");
  });

  test("low-confidence or flagged answers go to the grading queue; staff grade and release", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const q = await addQ(owner, l1, { type: "paragraph", prompt: "Explain scope.", rubric: "rubric-scope", modelAnswer: "model-scope", points: 10, reviewMode: "ai" });
    await approve(owner, q);
    const ada = await who(t, "ada@x.co", { name: "Ada Obi" });
    fakeProvider(() => streamResponse(openai([aiGrade(6, { feedback: "Somewhat right.", confidence: 0.4, flags: ["unclear"] })])));

    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, text: "Scope is the edge." }] });
    await settle(t);
    let view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "pending_review", releasedAt: null });
    expect(JSON.stringify(view)).not.toContain("Somewhat right");

    await expect(ada.query(api.assessmentAdmin.queue, {})).rejects.toThrow(/admin access/);
    await expect(ada.mutation(api.assessmentAdmin.resolveAttempt, { attemptId: view.attempts[0]._id })).rejects.toThrow(/admin access/);

    const instructor = await who(t, "ins@x.co", { role: "instructor", name: "Chidi Teacher" });
    const queue = await instructor.query(api.assessmentAdmin.queue, {});
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ student: "Ada Obi", lessonTitle: "L", number: 1, reviewRequested: false });
    expect(queue[0].items[0]).toMatchObject({
      status: "needs_review", gradedBy: "AI", confidence: 0.4, flags: ["unclear"], score: 6, max: 10, rubric: "rubric-scope",
    });
    const answerId = queue[0].items[0].answerId;
    await expect(instructor.mutation(api.assessmentAdmin.resolveAttempt, { attemptId: queue[0].attemptId })).rejects.toThrow(/Grade every answer/);
    await expect(instructor.mutation(api.assessmentAdmin.gradeAnswer, { answerId, score: 11, feedback: "x" })).rejects.toThrow(/between 0 and 10/);
    await instructor.mutation(api.assessmentAdmin.gradeAnswer, { answerId, score: 8, feedback: "Good start; name the constraints too." });
    await instructor.mutation(api.assessmentAdmin.resolveAttempt, { attemptId: queue[0].attemptId });
    expect(await instructor.query(api.assessmentAdmin.queue, {})).toHaveLength(0);

    view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "released", score: 8, pct: 80, passed: true });
    expect(view.attempts[0].results[0]).toMatchObject({ score: 8, feedback: "Good start; name the constraints too.", gradedBy: "Chidi Teacher", modelAnswer: "model-scope" });
    const log = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(log.some((l) => l.action === "assessment.released")).toBe(true);
    void owner;
  });

  test("admin-only and AI-then-admin questions wait for a person; uploads are flagged for review", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const qAdmin = await addQ(owner, l1, { type: "short_answer", prompt: "Admin graded", points: 10, reviewMode: "admin_only" });
    const qThen = await addQ(owner, l1, { type: "short_answer", prompt: "AI then admin", points: 10, reviewMode: "ai_then_admin" });
    await approve(owner, qAdmin);
    await approve(owner, qThen);
    const ada = await who(t, "ada@x.co");
    fakeProvider(() => streamResponse(openai([aiGrade(9, { feedback: "AI thinks good.", confidence: 0.95 })])));

    await expect(ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: qAdmin, text: "x" }] })).rejects.toThrow(/every question/);
    await ada.mutation(api.assessments.submitAttempt, {
      lessonId: l1,
      answers: [{ questionId: qAdmin, text: "First answer" }, { questionId: qThen, text: "Second answer" }],
    });
    await settle(t);
    expect(calls).toHaveLength(1); // admin_only never reaches the model
    const queue = await owner.query(api.assessmentAdmin.queue, {});
    expect(queue).toHaveLength(1);
    const items = Object.fromEntries(queue[0].items.map((it: any) => [it.prompt, it]));
    expect(items["Admin graded"]).toMatchObject({ status: "needs_review", gradedBy: null });
    expect(items["AI then admin"]).toMatchObject({ status: "needs_review", gradedBy: "AI", score: 9, feedback: "AI thinks good." });

    // Screenshot uploads always need a person, even when the question says "ai".
    await owner.mutation(api.assessmentAdmin.setApproval, { questionId: qAdmin, approved: false });
    await owner.mutation(api.assessmentAdmin.setApproval, { questionId: qThen, approved: false });
    const qShot = await addQ(owner, l1, { type: "screenshot", prompt: "Upload a screenshot", points: 10, reviewMode: "ai" });
    await approve(owner, qShot);
    const bayo = await who(t, "bayo@x.co");
    await expect(t.mutation(api.assessments.generateUploadUrl, {})).rejects.toThrow(/sign in/i);
    const uploadUrl = await bayo.mutation(api.assessments.generateUploadUrl, {});
    expect(typeof uploadUrl).toBe("string");
    await expect(bayo.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: qShot }] })).rejects.toThrow(/Upload a file/);
    const fileId = await t.run(async (ctx) => await ctx.storage.store(new Blob(["fake-png"], { type: "image/png" })));
    await bayo.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: qShot, fileId, fileName: "editor.png" }] });
    const queue2 = await owner.query(api.assessmentAdmin.queue, {});
    const uploadItem = queue2.find((a: any) => a.student === "Bayo Obi" || a.student.startsWith("Bayo"))?.items[0] ?? queue2.flatMap((a: any) => a.items).find((it: any) => it.type === "screenshot");
    expect(uploadItem).toMatchObject({ fileName: "editor.png", status: "needs_review", flags: ["Uploaded file needs a person to review it"] });
    expect(uploadItem.fileUrl).toBeTruthy();
  });

  test("link answers are validated and go to the queue when staff-only", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const q = await addQ(owner, l1, { type: "link", prompt: "Paste your deployed link", points: 5, reviewMode: "admin_only" });
    await approve(owner, q);
    const ada = await who(t, "ada@x.co");
    await expect(ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, url: "javascript:alert(1)" }] })).rejects.toThrow(/web links|https/);
    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, url: "https://example.com/my-work" }] });
    const view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "pending_review" });
    const queue = await owner.query(api.assessmentAdmin.queue, {});
    expect(queue[0].items[0]).toMatchObject({ type: "link", url: "https://example.com/my-work", status: "needs_review" });
  });

  test("AI grading failures or a missing key send the attempt to the queue instead of failing the learner", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const q = await addQ(owner, l1, { type: "short_answer", prompt: "Explain", points: 10, reviewMode: "ai" });
    await approve(owner, q);
    const ada = await who(t, "ada@x.co");
    fakeProvider(() => streamResponse("", 500));
    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, text: "Something" }] });
    await settle(t);
    let view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0].status).toBe("pending_review");
    const queue = await owner.query(api.assessmentAdmin.queue, {});
    expect(queue[0].items[0]).toMatchObject({ status: "needs_review", flags: ["AI grading failed — needs a person"] });

    delete process.env.DEEPSEEK_API_KEY;
    const bayo = await who(t, "bayo@x.co");
    await bayo.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, text: "Answer" }] });
    await settle(t);
    const v2 = (await bayo.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(v2.attempts[0].status).toBe("pending_review");
    const queue2 = await owner.query(api.assessmentAdmin.queue, {});
    expect(queue2.flatMap((a: any) => a.items).some((it: any) => it.flags.includes("AI grading is not set up"))).toBe(true);
    process.env.DEEPSEEK_API_KEY = "ds-secret-key";
  });

  test("a learner can ask for a review of a released attempt; it returns to the queue and can be re-released", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    const q = await addQ(owner, l1, { type: "multiple_choice", prompt: "Pick", options: ["A", "B", "C"], correctIndex: 0, points: 10, reviewMode: "ai" });
    await approve(owner, q);
    const ada = await who(t, "ada@x.co");
    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, optionId: "b" }] });
    let view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "released", passed: false });
    const attemptId = view.attempts[0]._id;

    await ada.mutation(api.assessments.requestReview, { attemptId, note: "I think B is right too" });
    view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "pending_review", reviewRequested: true });

    const queue = await owner.query(api.assessmentAdmin.queue, {});
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ attemptId, reviewRequested: true, reviewNote: "I think B is right too" });
    await owner.mutation(api.assessmentAdmin.gradeAnswer, { answerId: queue[0].items[0].answerId, score: 10, feedback: "Accepted on review." });
    await owner.mutation(api.assessmentAdmin.resolveAttempt, { attemptId });
    view = (await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!;
    expect(view.attempts[0]).toMatchObject({ status: "released", passed: true, score: 10 });
    expect(view.attempts[0].results[0]).toMatchObject({ score: 10, feedback: "Accepted on review." });
    expect(await owner.query(api.assessmentAdmin.queue, {})).toHaveLength(0);
  });
});

describe("AI question generation", () => {
  test("generates draft questions from the transcript, validates them, and keeps them hidden until approved", async () => {
    const t = newTest();
    const { owner, l1 } = await seed(t);
    await expect(owner.action(api.assessmentAdmin.generate, { lessonId: l1, count: 3 })).rejects.toThrow(/transcript/i);
    await owner.mutation(api.courseAdmin.setTranscript, { lessonId: l1, text: "WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nA good prompt names context, goal and scope.\n" });

    const generated = [
      { type: "multiple_choice", prompt: "What does a good prompt name?", options: ["Only a goal", "Context, goal and scope", "Nothing"], correctIndex: 1, rubric: "Pick option 2", modelAnswer: "Context, goal and scope", points: 10, reviewMode: "ai" },
      { type: "paragraph", prompt: "Rewrite a vague prompt.", rubric: "Should add context and scope", modelAnswer: "A specific rewritten prompt", points: 20, reviewMode: "ai_then_admin" },
      { type: "bogus", prompt: "Invalid type should be skipped" },
    ];
    fakeProvider(() => streamResponse(openai(["```json\n", JSON.stringify(generated), "\n```"])));
    const r = await owner.action(api.assessmentAdmin.generate, { lessonId: l1, count: 3 });
    expect(r).toEqual({ added: 2 });
    const list = await owner.query(api.assessmentAdmin.listQuestions, { lessonId: l1 });
    expect(list).toHaveLength(2);
    expect(list.every((q: any) => q.status === "draft" && q.generatedByAi)).toBe(true);
    expect(list[0]).toMatchObject({ type: "multiple_choice", correctOptionId: "b", reviewMode: "ai" });
    expect(list[1]).toMatchObject({ type: "paragraph", reviewMode: "ai_then_admin" });
    const promptText = JSON.stringify(calls[0].body.messages);
    expect(promptText).toContain("A good prompt names context, goal and scope.");
    expect(promptText).toContain("exactly 3");

    const ada = await who(t, "ada@x.co");
    await expect(ada.action(api.assessmentAdmin.generate, { lessonId: l1, count: 3 })).rejects.toThrow(/admin access/);
    expect((await ada.query(api.assessments.lessonAssessment, { lessonId: l1 }))!.questions).toEqual([]);

    const instructor = await who(t, "ins@x.co", { role: "instructor" });
    fakeProvider(() => streamResponse(openai([JSON.stringify(generated.slice(0, 1))])));
    expect(await instructor.action(api.assessmentAdmin.generate, { lessonId: l1, count: 1 })).toEqual({ added: 1 });
    expect(await owner.query(api.assessmentAdmin.listQuestions, { lessonId: l1 })).toHaveLength(3);
  });
});

describe("certificates", () => {
  test("claim is gated by settings, requires passing all assessed lessons, is idempotent, and staff can revoke/restore", async () => {
    const t = newTest();
    const { owner, courseId, l1, l2, draft } = await seed(t);
    const q1 = await addQ(owner, l1, { type: "multiple_choice", prompt: "Q1", options: ["A", "B", "C"], correctIndex: 0, points: 10, reviewMode: "ai" });
    const q2 = await addQ(owner, l2, { type: "multiple_choice", prompt: "Q2", options: ["A", "B", "C"], correctIndex: 0, points: 10, reviewMode: "ai" });
    // A question on a draft lesson does not count as a requirement.
    const qDraft = await addQ(owner, draft, { type: "multiple_choice", prompt: "Draft Q", options: ["A", "B", "C"], correctIndex: 0, points: 10, reviewMode: "ai" });
    await approve(owner, q1);
    await approve(owner, q2);
    await approve(owner, qDraft);

    const ada = await who(t, "ada@x.co", { name: "Ada Obi" });
    await expect(ada.mutation(api.certificates.claim, { courseId })).rejects.toThrow(/aren't open yet/);

    await saveSettings(owner, { certificatesEnabled: true });
    let status = (await ada.query(api.certificates.courseStatus, { courseId }))!;
    expect(status).toMatchObject({ certificatesEnabled: true, ready: false, certificate: null });
    expect(status.requirements).toHaveLength(2);
    expect(status.requirements.map((r: any) => r.lessonTitle)).toEqual(["L", "Lesson two"]);
    await expect(ada.mutation(api.certificates.claim, { courseId })).rejects.toThrow(/Pass the check on every assessed lesson/);

    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q1, optionId: "a" }] });
    status = (await ada.query(api.certificates.courseStatus, { courseId }))!;
    expect(status.requirements.filter((r: any) => r.passed)).toHaveLength(1);
    await expect(ada.mutation(api.certificates.claim, { courseId })).rejects.toThrow(/Pass the check/);

    await ada.mutation(api.assessments.submitAttempt, { lessonId: l2, answers: [{ questionId: q2, optionId: "a" }] });
    status = (await ada.query(api.certificates.courseStatus, { courseId }))!;
    expect(status.ready).toBe(true);

    const claimed = await ada.mutation(api.certificates.claim, { courseId, displayName: "Ada O. Obi" });
    expect(claimed.alreadyIssued).toBe(false);
    expect(claimed.code).toMatch(/^CC-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(await ada.mutation(api.certificates.claim, { courseId })).toEqual({ code: claimed.code, alreadyIssued: true });

    const verified = await t.query(api.certificates.getByCode, { code: claimed.code.toLowerCase() });
    expect(verified).toMatchObject({ displayName: "Ada O. Obi", status: "active" });
    expect(JSON.stringify(verified)).not.toContain("ada@x.co");
    expect(await ada.query(api.certificates.myCertificates, {})).toHaveLength(1);
    const bayo = await who(t, "bayo@x.co", { name: "Bayo Obi" });
    expect(await bayo.query(api.certificates.myCertificates, {})).toEqual([]);

    const instructor = await who(t, "ins@x.co", { role: "instructor" });
    await expect(instructor.query(api.certificates.listAll, {})).rejects.toThrow(/role doesn't allow/);
    const editor = await who(t, "ed@x.co", { role: "editor" });
    const all = await editor.query(api.certificates.listAll, {});
    expect(all).toHaveLength(1);
    const certId = all[0]._id;
    await expect(instructor.mutation(api.certificates.setRevoked, { certificateId: certId, revoked: true, reason: "x" })).rejects.toThrow(/role doesn't allow/);
    await expect(editor.mutation(api.certificates.setRevoked, { certificateId: certId, revoked: true, reason: "   " })).rejects.toThrow(/required/);
    await editor.mutation(api.certificates.setRevoked, { certificateId: certId, revoked: true, reason: "Plagiarism" });
    expect(await t.query(api.certificates.getByCode, { code: claimed.code })).toMatchObject({ status: "revoked", revokedReason: "Plagiarism" });
    await expect(ada.mutation(api.certificates.claim, { courseId })).rejects.toThrow(/revoked/);
    await editor.mutation(api.certificates.setRevoked, { certificateId: certId, revoked: false, reason: "" });
    expect(await t.query(api.certificates.getByCode, { code: claimed.code })).toMatchObject({ status: "active", revokedReason: null });

    const audit = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["certificate.claimed", "certificate.revoked", "certificate.restored"]));
  });

  test("certificates fall back to the profile name and refuse courses without assessments", async () => {
    const t = newTest();
    const { owner, courseId, l1 } = await seed(t);
    await saveSettings(owner, { certificatesEnabled: true });
    const ada = await who(t, "ada@x.co", { name: "Ada Obi" });
    await expect(ada.mutation(api.certificates.claim, { courseId })).rejects.toThrow(/doesn't have assessments/);

    const q = await addQ(owner, l1, { type: "multiple_choice", prompt: "Q", options: ["A", "B", "C"], correctIndex: 0, points: 10, reviewMode: "ai" });
    await approve(owner, q);
    await ada.mutation(api.assessments.submitAttempt, { lessonId: l1, answers: [{ questionId: q, optionId: "a" }] });
    const r = await ada.mutation(api.certificates.claim, { courseId });
    expect(r.alreadyIssued).toBe(false);
    expect(await t.query(api.certificates.getByCode, { code: r.code })).toMatchObject({ displayName: "Ada Obi" });
  });
});
