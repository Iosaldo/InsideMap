import { asRecord, readBoolean, readPath, readString } from "../payload";
import {
  confidenceScore,
  type ActorType,
  type AiActorMetadata,
  type DetectionConfidence,
  type DetectionRuleHit,
} from "../actor";

/**
 * Deterministic classification of a GitHub webhook's actor.
 *
 * No LLM. Every hit is recorded so an operator can see *why* something was
 * labelled AI. `actor_is_agent` and `agent_session_id` are derived here from
 * documented payload fields; they are not properties GitHub sends.
 */

export interface ActorClassification {
  actorType: ActorType;
  actorLogin: string | null;
  actorKind: "User" | "Bot" | "Organization" | null;
  ai: AiActorMetadata | null;
}

const EMPTY: ActorClassification = Object.freeze({
  actorType: "unknown",
  actorLogin: null,
  actorKind: null,
  ai: null,
});

/**
 * Coding-agent logins, compared after stripping a trailing `[bot]`.
 *
 * Kept as a set of lowercase tokens so a rename at the provider is a one-line
 * change rather than a regex nobody dares to touch. Dependabot and friends are
 * deliberately *not* in this list — they are automation.
 */
const AI_AGENT_LOGINS = new Set([
  "copilot",
  "copilot-swe-agent",
  "github-copilot",
  "copilot-pull-request-reviewer",
  "cursor",
  "cursoragent",
  "cursor-ai",
  "claude",
  "claude-code",
  "anthropic-claude",
  "devin",
  "devin-ai",
  "devin-ai-integration",
  "chatgpt",
  "openai",
  "openai-codex",
  "codex",
]);

/** Bots that write code without being an AI coding agent. */
const AUTOMATION_LOGINS = new Set([
  "dependabot",
  "dependabot-preview",
  "renovate",
  "renovate-bot",
  "github-actions",
  "greenkeeper",
  "snyk",
  "snyk-bot",
  "imgbot",
  "allcontributors",
  "codecov",
  "coveralls",
  "netlify",
  "vercel",
  "render",
  "semantic-release",
  "mergify",
  "probot",
  "stale",
  "github-pages",
  "web-flow",
]);

const AI_EMAIL_HINTS = [
  /copilot@users\.noreply\.github\.com/i,
  /noreply@anthropic\.com/i,
  /@cursor\.(com|sh)\b/i,
  /devin@cognition\.ai/i,
  /codex@openai\.com/i,
  /chatgpt@openai\.com/i,
];

const AI_NAME_HINTS = [
  /^copilot$/i,
  /^github copilot$/i,
  /^cursor( agent)?$/i,
  /^claude( code)?$/i,
  /^devin( ai)?$/i,
  /^codex$/i,
  /^chatgpt$/i,
];

const MANUAL_LABELS = new Set(["ai-generated", "generated-by-copilot", "copilot", "cursor", "ai"]);

/**
 * Session identifiers GitHub Copilot and peers leave in commit messages or PR
 * bodies. The resulting `agent_session_id` is ours, not a webhook field.
 */
const SESSION_PATTERNS: ReadonlyArray<{ pattern: RegExp; group: number }> = [
  { pattern: /Agent-Logs-Url:\s*(\S+)/i, group: 1 },
  { pattern: /https?:\/\/github\.com\/[^\s]+\/agent-sessions?\/([A-Za-z0-9_-]+)/i, group: 1 },
  { pattern: /agent[_-]?session[_-]?id\s*[:=]\s*([A-Za-z0-9_-]{8,})/i, group: 1 },
];

const CO_AUTHORED_BY = /^[ \t]*co-authored-by:\s*(.+?)\s*<([^>]+)>/gim;

export function classifyGithubActor(body: unknown): ActorClassification {
  try {
    return classifyGithubActorUnsafe(body);
  } catch {
    // Classification must never fail ingestion. An unreadable payload is
    // unknown, not a 422 — the adapter already accepted the envelope.
    return EMPTY;
  }
}

function classifyGithubActorUnsafe(body: unknown): ActorClassification {
  const sender = readIdentity(body, "sender");
  const prUser = readIdentity(body, "pull_request", "user");
  const reviewUser = readIdentity(body, "review", "user");
  const primary = sender ?? prUser ?? reviewUser ?? readCommitAuthor(body);

  const messages = collectMessages(body);
  const labels = collectLabels(body);
  const rules: DetectionRuleHit[] = [];

  const r1 = matchKnownAgentBot(primary);
  if (r1) rules.push(r1);

  const trailer = matchCoAuthoredBy(messages);
  if (trailer) rules.push(trailer.rule);

  const session = matchAgentSession(messages);
  if (session) rules.push(session.rule);

  const label = matchManualLabel(labels);
  if (label) rules.push(label);

  if (rules.length > 0) {
    const top = highest(rules);
    const vendor =
      r1?.vendor ?? trailer?.vendor ?? session?.vendor ?? vendorFromLogin(primary?.login) ?? "unknown";
    return {
      actorType: "ai_agent",
      actorLogin: primary?.login ?? trailer?.login ?? null,
      actorKind: primary?.type ?? null,
      ai: {
        actorIsAgent: true,
        agentVendor: vendor,
        agentName: r1?.name ?? trailer?.name ?? vendor,
        agentSessionId: session?.id ?? null,
        sessionUrl: session?.url ?? null,
        detectionRules: rules,
        confidence: confidenceScore(top.confidence),
        initiatedBy: initiatedBy(primary, prUser),
      },
    };
  }

  if (primary === null) return { ...EMPTY };

  const loginKey = normaliseLogin(primary.login);
  if (primary.type === "Bot" || (loginKey !== null && AUTOMATION_LOGINS.has(loginKey))) {
    // A bot that is not on the AI allowlist is automation (Dependabot,
    // github-actions, …), never an agent and never a human.
    return {
      actorType: "automation",
      actorLogin: primary.login,
      actorKind: primary.type ?? "Bot",
      ai: null,
    };
  }

  if (primary.login) {
    return {
      actorType: "human",
      actorLogin: primary.login,
      actorKind: primary.type,
      ai: null,
    };
  }

  return { ...EMPTY };
}

interface Identity {
  login: string | null;
  type: "User" | "Bot" | "Organization" | null;
}

function readIdentity(source: unknown, ...path: readonly string[]): Identity | null {
  const node = path.length === 0 ? asRecord(source) : asRecord(readPath(source, ...path));
  if (node === null) return null;
  const login = readString(node, "login") ?? readString(node, "name");
  const rawType = readString(node, "type");
  const type =
    rawType === "Bot" || rawType === "User" || rawType === "Organization" ? rawType : null;
  if (login === null && type === null) return null;
  return { login, type };
}

function readCommitAuthor(body: unknown): Identity | null {
  const username =
    readString(body, "head_commit", "author", "username") ??
    readString(body, "head_commit", "committer", "username") ??
    readString(body, "pusher", "name");
  if (!username) return null;
  return { login: username, type: null };
}

function collectMessages(body: unknown): string[] {
  const messages: string[] = [];
  const head = readString(body, "head_commit", "message");
  if (head) messages.push(head);
  const bodyText = readString(body, "pull_request", "body");
  if (bodyText) messages.push(bodyText);
  const commits = readPath(body, "commits");
  if (Array.isArray(commits)) {
    for (const commit of commits) {
      const message = readString(commit, "message");
      if (message) messages.push(message);
    }
  }
  return messages;
}

function collectLabels(body: unknown): string[] {
  const raw = readPath(body, "pull_request", "labels");
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const label of raw) {
    const name = readString(label, "name");
    if (name) names.push(name.toLowerCase());
  }
  return names;
}

function matchKnownAgentBot(
  identity: Identity | null,
): (DetectionRuleHit & { vendor: string; name: string }) | null {
  if (identity === null) return null;
  const key = normaliseLogin(identity.login);
  if (key === null || !AI_AGENT_LOGINS.has(key)) return null;
  // A human who named their account "copilot" is not an agent. R1 requires the
  // payload to say Bot. Without that the other rules (trailer, session, label)
  // may still fire, at medium confidence.
  if (identity.type !== "Bot") return null;
  const vendor = vendorFromLogin(identity.login) ?? "unknown";
  return {
    id: "r1_bot_allowlist",
    confidence: "high",
    detail: `${identity.login} is a known AI coding-agent bot`,
    vendor,
    name: identity.login ?? vendor,
  };
}

function matchCoAuthoredBy(messages: readonly string[]): {
  rule: DetectionRuleHit;
  vendor: string;
  name: string;
  login: string | null;
} | null {
  for (const message of messages) {
    CO_AUTHORED_BY.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CO_AUTHORED_BY.exec(message)) !== null) {
      const name = match[1]?.trim() ?? "";
      const email = match[2]?.trim() ?? "";
      if (!isAiIdentity(name, email)) continue;
      const vendor = vendorFromIdentity(name, email);
      return {
        rule: {
          id: "r2_co_authored_by",
          confidence: "medium",
          detail: `Co-authored-by: ${name} <${email}>`,
        },
        vendor,
        name: name || vendor,
        login: name || null,
      };
    }
  }
  return null;
}

function matchAgentSession(messages: readonly string[]): {
  rule: DetectionRuleHit;
  id: string;
  url: string | null;
  vendor: string | null;
} | null {
  for (const message of messages) {
    for (const { pattern, group } of SESSION_PATTERNS) {
      const match = pattern.exec(message);
      const value = match?.[group];
      if (!value) continue;
      const url = value.startsWith("http") ? value : match?.[0] ?? null;
      const id = value.startsWith("http") ? (SESSION_PATTERNS[1]?.pattern.exec(value)?.[1] ?? value) : value;
      return {
        rule: {
          id: "r3_agent_session",
          confidence: "medium",
          detail: `agent session ${id}`,
        },
        id,
        url: url && url.startsWith("http") ? url : null,
        vendor: /github\.com/i.test(url ?? "") ? "github_copilot" : null,
      };
    }
  }
  return null;
}

function matchManualLabel(labels: readonly string[]): DetectionRuleHit | null {
  const hit = labels.find((label) => MANUAL_LABELS.has(label));
  if (!hit) return null;
  return {
    id: "r4_manual_label",
    confidence: "medium",
    detail: `pull request labelled ${hit}`,
  };
}

function isAiIdentity(name: string, email: string): boolean {
  if (AI_EMAIL_HINTS.some((pattern) => pattern.test(email))) return true;
  if (AI_NAME_HINTS.some((pattern) => pattern.test(name))) return true;
  const login = normaliseLogin(name);
  return login !== null && AI_AGENT_LOGINS.has(login);
}

function vendorFromIdentity(name: string, email: string): string {
  const blob = `${name} ${email}`.toLowerCase();
  if (blob.includes("copilot")) return "github_copilot";
  if (blob.includes("cursor")) return "cursor";
  if (blob.includes("claude") || blob.includes("anthropic")) return "claude_code";
  if (blob.includes("devin") || blob.includes("cognition")) return "devin";
  if (blob.includes("codex") || blob.includes("openai") || blob.includes("chatgpt")) {
    return "chatgpt_codex";
  }
  return "unknown";
}

function vendorFromLogin(login: string | null | undefined): string | null {
  const key = normaliseLogin(login);
  if (key === null) return null;
  if (key.startsWith("copilot") || key.includes("copilot")) return "github_copilot";
  if (key.startsWith("cursor")) return "cursor";
  if (key.startsWith("claude") || key.includes("anthropic")) return "claude_code";
  if (key.startsWith("devin")) return "devin";
  if (key.includes("codex") || key.includes("openai") || key.includes("chatgpt")) {
    return "chatgpt_codex";
  }
  return null;
}

function initiatedBy(sender: Identity | null, prUser: Identity | null): string | null {
  // The person who started the agent is the human sender when the PR user is
  // the bot. GitHub Copilot's audit log calls this `user`; the webhook analogue
  // is a human `sender` next to a bot `pull_request.user`.
  if (sender?.type === "User" && sender.login) return sender.login;
  if (prUser?.type === "User" && prUser.login) return prUser.login;
  return null;
}

function normaliseLogin(login: string | null | undefined): string | null {
  if (!login) return null;
  return login
    .trim()
    .toLowerCase()
    .replace(/\[bot\]$/i, "");
}

function highest(rules: readonly DetectionRuleHit[]): DetectionRuleHit {
  const rank: Record<DetectionConfidence, number> = { high: 3, medium: 2, low: 1 };
  return rules.reduce((best, rule) => (rank[rule.confidence] > rank[best.confidence] ? rule : best));
}

/** True when a boolean GitHub field is present and true — used for `merged`. */
export function readFlag(source: unknown, ...path: readonly string[]): boolean {
  return readBoolean(source, ...path) === true;
}
