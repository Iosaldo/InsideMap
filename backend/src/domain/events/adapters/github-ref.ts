import { readString } from "../payload";

/**
 * GitHub refs as InsideMap records them.
 *
 * GitHub's payloads disagree about the same fact: a push names `refs/heads/main`,
 * a `create` event names `main` plus `ref_type: "branch"`, and a workflow run
 * names only `head_branch`. Normalization strips the `refs/heads/` and
 * `refs/tags/` prefixes so the console can filter and label one field.
 */

export type GitHubRefType = "branch" | "tag";

export interface GitHubRef {
  ref: string;
  refType: GitHubRefType;
}

export interface GitHubRefContext extends GitHubRef {
  /** Pull-request base branch, when the event names both sides. */
  baseRef?: string;
}

const HEADS_PREFIX = "refs/heads/";
const TAGS_PREFIX = "refs/tags/";

/** Lifecycle events: a ref appeared or disappeared, not that work succeeded. */
export function isGitHubLifecycleEvent(eventName: string): boolean {
  return eventName === "create" || eventName === "delete";
}

/**
 * Strips GitHub's `refs/heads/` / `refs/tags/` prefixes and records the kind.
 *
 * `refTypeHint` is what `create`/`delete` send as `ref_type`. Anything that is
 * not the string `"tag"` is treated as a branch: that is GitHub's own default,
 * and a SHA deployed by `deployment_status` is still a pointer the operator
 * asked to see.
 */
export function parseGitHubRef(
  raw: string | null | undefined,
  refTypeHint?: string | null,
): GitHubRef | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith(HEADS_PREFIX)) {
    const name = trimmed.slice(HEADS_PREFIX.length).trim();
    return name.length > 0 ? { ref: name, refType: "branch" } : null;
  }
  if (trimmed.startsWith(TAGS_PREFIX)) {
    const name = trimmed.slice(TAGS_PREFIX.length).trim();
    return name.length > 0 ? { ref: name, refType: "tag" } : null;
  }

  return { ref: trimmed, refType: refTypeHint === "tag" ? "tag" : "branch" };
}

/**
 * The branch or tag a GitHub delivery is about, from the field that event uses.
 *
 * Order matches GitHub's payload shapes rather than a generic walk: a
 * `workflow_run` can also carry a top-level `ref` that means something else,
 * and reading the wrong one would label a CI run with the default branch.
 */
export function readGitHubRef(body: unknown, eventName: string): GitHubRefContext | null {
  switch (eventName) {
    case "create":
    case "delete":
      return parseGitHubRef(readString(body, "ref"), readString(body, "ref_type"));
    case "push":
      return parseGitHubRef(readString(body, "ref"));
    case "workflow_run":
      return parseGitHubRef(readString(body, "workflow_run", "head_branch"), "branch");
    case "check_run":
      return parseGitHubRef(readString(body, "check_run", "check_suite", "head_branch"), "branch");
    case "pull_request": {
      const head = parseGitHubRef(readString(body, "pull_request", "head", "ref"), "branch");
      if (!head) return null;
      const base = parseGitHubRef(readString(body, "pull_request", "base", "ref"), "branch");
      return base ? { ...head, baseRef: base.ref } : head;
    }
    case "deployment_status":
      return parseGitHubRef(readString(body, "deployment", "ref"));
    default:
      return (
        parseGitHubRef(readString(body, "ref"), readString(body, "ref_type")) ??
        parseGitHubRef(readString(body, "workflow_run", "head_branch"), "branch") ??
        parseGitHubRef(readString(body, "check_run", "check_suite", "head_branch"), "branch") ??
        parseGitHubRef(readString(body, "pull_request", "head", "ref"), "branch") ??
        parseGitHubRef(readString(body, "deployment", "ref"))
      );
  }
}
