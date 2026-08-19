import { z } from "zod";

import { AppError } from "../../common/errors/app-error";
import { MIN_PASSWORD_LENGTH } from "../auth/password.service";
import {
  PLANS,
  SLUG_MAX_LENGTH,
  SLUG_MIN_LENGTH,
  rejectSlug,
  slugify,
  type Plan,
} from "../../domain/accounts/account";

/**
 * The account creation request.
 *
 * Strict, like the event envelope: an unknown field is reported rather than
 * dropped, so `{ "plann": "business" }` fails loudly instead of quietly
 * provisioning a trial. Nothing here is optional-and-ignored — every accepted
 * field reaches the database.
 */

/**
 * `eu-west-1`, `us-east-2`.
 *
 * Deliberately a shape rather than an allowlist: the set of regions we deploy
 * into changes on an infrastructure schedule, and a stale allowlist compiled
 * into the API would block a launch for no safety benefit.
 */
const REGION_PATTERN = /^[a-z]{2}-[a-z]+-\d$/;

export const createAccountSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    /**
     * Optional. Derived from the name when absent, because the common case is a
     * caller who has no opinion, and asking for one twice is friction.
     */
    slug: z.string().trim().toLowerCase().max(SLUG_MAX_LENGTH * 2).optional(),
    plan: z.enum(PLANS).default("trial"),
    /**
     * The person the tenant belongs to.
     *
     * Required, and that is the fix this schema exists to carry: an account
     * created without an owner is an organization nobody can sign into, because
     * every session is resolved through a membership. The API used to accept
     * exactly that and report success.
     */
    owner: z
      .object({
        name: z.string().trim().min(1).max(120),
        email: z.string().trim().toLowerCase().email().max(320),
        /**
         * The length floor is enforced here, where an account is created —
         * never at sign-in, where rejecting a short password would disclose
         * something about the stored one.
         */
        password: z.string().min(MIN_PASSWORD_LENGTH).max(512),
      })
      .strict(),
    region: z
      .string()
      .trim()
      .toLowerCase()
      .regex(REGION_PATTERN, "must look like eu-west-1")
      .default("eu-west-1"),
  })
  .strict();

export interface CreateAccountRequest {
  name: string;
  slug: string;
  plan: Plan;
  region: string;
  owner: {
    name: string;
    email: string;
    password: string;
  };
}

export function parseCreateAccountRequest(body: unknown): CreateAccountRequest {
  const parsed = createAccountSchema.safeParse(body);

  if (!parsed.success) {
    throw AppError.invalidPayload(
      "The account request is not valid",
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; "),
    );
  }

  const { name, plan, region, owner } = parsed.data;
  const slug = parsed.data.slug ?? slugify(name);

  if (slug.length === 0) {
    throw AppError.invalidPayload(
      "The account request is not valid",
      "slug: no slug could be derived from the name; provide one explicitly.",
    );
  }

  const rejection = rejectSlug(slug);
  if (rejection) throw AppError.invalidPayload("The account request is not valid", explain(slug, rejection));

  return { name, slug, plan, region, owner };
}

/**
 * Says what is wrong with the slug *and* which slug was judged.
 *
 * The judged slug may have been derived rather than supplied, so a caller who
 * only sent a name would otherwise get a complaint about a value they never
 * wrote.
 */
function explain(slug: string, rejection: NonNullable<ReturnType<typeof rejectSlug>>): string {
  const reason = {
    too_short: `must be at least ${SLUG_MIN_LENGTH} characters`,
    too_long: `must be at most ${SLUG_MAX_LENGTH} characters`,
    malformed: "must be lower-case alphanumerics separated by single hyphens",
    reserved: "is reserved by the platform",
  }[rejection];

  return `slug: "${slug}" ${reason}.`;
}
