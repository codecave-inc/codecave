/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as adminAuth from "../adminAuth.js";
import type * as adminContent from "../adminContent.js";
import type * as adminSubmissions from "../adminSubmissions.js";
import type * as aiAdmin from "../aiAdmin.js";
import type * as aiGateway from "../aiGateway.js";
import type * as aiSettings from "../aiSettings.js";
import type * as assessmentAdmin from "../assessmentAdmin.js";
import type * as assessmentGrader from "../assessmentGrader.js";
import type * as assessmentValidation from "../assessmentValidation.js";
import type * as assessments from "../assessments.js";
import type * as auth from "../auth.js";
import type * as authEmails from "../authEmails.js";
import type * as billing from "../billing.js";
import type * as billingAdmin from "../billingAdmin.js";
import type * as billingPlans from "../billingPlans.js";
import type * as brevo from "../brevo.js";
import type * as certificates from "../certificates.js";
import type * as commentAdmin from "../commentAdmin.js";
import type * as content from "../content.js";
import type * as courseAdmin from "../courseAdmin.js";
import type * as courseValidation from "../courseValidation.js";
import type * as courses from "../courses.js";
import type * as email from "../email.js";
import type * as engagement from "../engagement.js";
import type * as entitlements from "../entitlements.js";
import type * as forms from "../forms.js";
import type * as http from "../http.js";
import type * as kody from "../kody.js";
import type * as kodyPrompt from "../kodyPrompt.js";
import type * as learn from "../learn.js";
import type * as outlineData from "../outlineData.js";
import type * as permissions from "../permissions.js";
import type * as profiles from "../profiles.js";
import type * as progressMath from "../progressMath.js";
import type * as rateLimits from "../rateLimits.js";
import type * as staff from "../staff.js";
import type * as studentSignup from "../studentSignup.js";
import type * as transcript from "../transcript.js";
import type * as validation from "../validation.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  adminAuth: typeof adminAuth;
  adminContent: typeof adminContent;
  adminSubmissions: typeof adminSubmissions;
  aiAdmin: typeof aiAdmin;
  aiGateway: typeof aiGateway;
  aiSettings: typeof aiSettings;
  assessmentAdmin: typeof assessmentAdmin;
  assessmentGrader: typeof assessmentGrader;
  assessmentValidation: typeof assessmentValidation;
  assessments: typeof assessments;
  auth: typeof auth;
  authEmails: typeof authEmails;
  billing: typeof billing;
  billingAdmin: typeof billingAdmin;
  billingPlans: typeof billingPlans;
  brevo: typeof brevo;
  certificates: typeof certificates;
  commentAdmin: typeof commentAdmin;
  content: typeof content;
  courseAdmin: typeof courseAdmin;
  courseValidation: typeof courseValidation;
  courses: typeof courses;
  email: typeof email;
  engagement: typeof engagement;
  entitlements: typeof entitlements;
  forms: typeof forms;
  http: typeof http;
  kody: typeof kody;
  kodyPrompt: typeof kodyPrompt;
  learn: typeof learn;
  outlineData: typeof outlineData;
  permissions: typeof permissions;
  profiles: typeof profiles;
  progressMath: typeof progressMath;
  rateLimits: typeof rateLimits;
  staff: typeof staff;
  studentSignup: typeof studentSignup;
  transcript: typeof transcript;
  validation: typeof validation;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
