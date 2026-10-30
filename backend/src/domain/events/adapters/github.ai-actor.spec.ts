import { describe, expect, it } from "vitest";

import { classifyGithubActor } from "./github.ai-actor";

describe("classifyGithubActor", () => {
  it("classifies Copilot coding-agent bots as ai_agent with high confidence (R1)", () => {
    const result = classifyGithubActor({
      sender: { login: "copilot-swe-agent[bot]", type: "Bot" },
      pull_request: { user: { login: "copilot-swe-agent[bot]", type: "Bot" } },
    });

    expect(result.actorType).toBe("ai_agent");
    expect(result.ai?.actorIsAgent).toBe(true);
    expect(result.ai?.agentVendor).toBe("github_copilot");
    expect(result.ai?.detectionRules.map((rule) => rule.id)).toContain("r1_bot_allowlist");
    expect(result.ai?.confidence).toBe(0.95);
  });

  it("classifies Cursor, Claude, Devin and Codex bots as ai_agent (R1)", () => {
    for (const login of ["cursor[bot]", "claude[bot]", "devin-ai-integration[bot]", "codex[bot]"]) {
      const result = classifyGithubActor({ sender: { login, type: "Bot" } });
      expect(result.actorType).toBe("ai_agent");
      expect(result.ai?.detectionRules[0]?.id).toBe("r1_bot_allowlist");
    }
  });

  it("does not give a human login matching an agent name high confidence", () => {
    // A person whose GitHub login is `copilot` is not an agent. R1 requires type=Bot.
    const result = classifyGithubActor({
      sender: { login: "copilot", type: "User" },
    });

    expect(result.actorType).toBe("human");
    expect(result.ai).toBeNull();
  });

  it("classifies Dependabot and similar bots as automation, not AI (R0)", () => {
    for (const login of ["dependabot[bot]", "renovate[bot]", "github-actions[bot]"]) {
      const result = classifyGithubActor({ sender: { login, type: "Bot" } });
      expect(result.actorType).toBe("automation");
      expect(result.ai).toBeNull();
    }
  });

  it("reads a Copilot Co-authored-by trailer as ai_agent (R2)", () => {
    const result = classifyGithubActor({
      sender: { login: "ada", type: "User" },
      head_commit: {
        message:
          "Add login form\n\nCo-authored-by: Copilot <copilot@users.noreply.github.com>\n",
      },
    });

    expect(result.actorType).toBe("ai_agent");
    expect(result.ai?.detectionRules.map((rule) => rule.id)).toContain("r2_co_authored_by");
    expect(result.ai?.confidence).toBe(0.7);
    expect(result.ai?.initiatedBy).toBe("ada");
  });

  it("ignores a human Co-authored-by trailer", () => {
    const result = classifyGithubActor({
      sender: { login: "ada", type: "User" },
      head_commit: {
        message: "Fix typo\n\nCo-authored-by: Grace Hopper <grace@example.com>\n",
      },
    });

    expect(result.actorType).toBe("human");
    expect(result.ai).toBeNull();
  });

  it("extracts an agent session id from Agent-Logs-Url (R3)", () => {
    const result = classifyGithubActor({
      sender: { login: "ada", type: "User" },
      pull_request: {
        body: "Agent-Logs-Url: https://github.com/acme/api/agent-sessions/sess_abc123def",
        user: { login: "ada", type: "User" },
      },
    });

    expect(result.actorType).toBe("ai_agent");
    expect(result.ai?.agentSessionId).toBe("sess_abc123def");
    expect(result.ai?.sessionUrl).toContain("agent-sessions/sess_abc123def");
    expect(result.ai?.detectionRules.map((rule) => rule.id)).toContain("r3_agent_session");
  });

  it("honours a manual ai-generated label (R4)", () => {
    const result = classifyGithubActor({
      sender: { login: "ada", type: "User" },
      pull_request: {
        user: { login: "ada", type: "User" },
        labels: [{ name: "ai-generated" }],
      },
    });

    expect(result.actorType).toBe("ai_agent");
    expect(result.ai?.detectionRules.map((rule) => rule.id)).toContain("r4_manual_label");
  });

  it("returns unknown when the payload names no actor", () => {
    const result = classifyGithubActor({ repository: { full_name: "acme/api" } });
    expect(result.actorType).toBe("unknown");
    expect(result.actorLogin).toBeNull();
    expect(result.ai).toBeNull();
  });

  it("never throws on a hostile payload", () => {
    expect(() => classifyGithubActor(null)).not.toThrow();
    expect(() => classifyGithubActor("nope")).not.toThrow();
    expect(classifyGithubActor(undefined).actorType).toBe("unknown");
  });
});
