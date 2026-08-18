import { describe, expect, it } from "vitest";

import { TokenService } from "./token.service";
import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";

const config = new AppConfigService({
  NODE_ENV: "test",
  PERSISTENCE_DRIVER: "memory",
  STREAM_DRIVER: "memory",
  JWT_SECRET: "a".repeat(48),
  JWT_REFRESH_SECRET: "b".repeat(48),
  JWT_ACCESS_TTL_SECONDS: "900",
});

const NOW = 1_770_000_000_000;

function issue(service = new TokenService(config)) {
  return service.issueAccessToken({
    userId: "usr_1",
    organizationId: "org_1",
    sessionId: "ses_1",
    role: "operator",
    now: NOW,
  });
}

describe("TokenService", () => {
  it("round-trips its own access token", () => {
    const tokens = new TokenService(config);
    const claims = tokens.verifyAccessToken(issue(tokens), NOW);

    expect(claims.sub).toBe("usr_1");
    expect(claims.org).toBe("org_1");
    expect(claims.sid).toBe("ses_1");
    expect(claims.role).toBe("operator");
    expect(claims.exp).toBe(Math.floor(NOW / 1000) + 900);
  });

  it("rejects a token signed with a different secret", () => {
    const other = new TokenService(
      new AppConfigService({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        JWT_SECRET: "c".repeat(48),
        JWT_REFRESH_SECRET: "d".repeat(48),
      }),
    );

    expect(() => new TokenService(config).verifyAccessToken(issue(other), NOW)).toThrow();
  });

  it("rejects a tampered payload", () => {
    const tokens = new TokenService(config);
    const [header, payload, signature] = issue(tokens).split(".") as [string, string, string];

    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    claims.role = "owner";
    const forged = Buffer.from(JSON.stringify(claims)).toString("base64url");

    expect(() => tokens.verifyAccessToken(`${header}.${forged}.${signature}`, NOW)).toThrow();
  });

  it("refuses `alg: none`, the classic JWT forgery", () => {
    const tokens = new TokenService(config);
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        sub: "usr_1",
        org: "org_1",
        sid: "ses_1",
        role: "owner",
        iat: Math.floor(NOW / 1000),
        exp: Math.floor(NOW / 1000) + 900,
        iss: "insightos",
      }),
    ).toString("base64url");

    expect(() => tokens.verifyAccessToken(`${header}.${payload}.`, NOW)).toThrow();
  });

  it("rejects an expired token", () => {
    const tokens = new TokenService(config);
    const token = issue(tokens);

    expect(() => tokens.verifyAccessToken(token, NOW + 901_000)).toThrow();
    // Still valid one second before expiry, so the boundary is not off by one.
    expect(tokens.verifyAccessToken(token, NOW + 899_000).sub).toBe("usr_1");
  });

  it("rejects malformed input as a 401 rather than an internal error", () => {
    const tokens = new TokenService(config);

    for (const bad of ["", "a.b", "a.b.c.d", "....", "not-a-token"]) {
      let thrown: unknown;
      try {
        tokens.verifyAccessToken(bad, NOW);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AppError);
      expect((thrown as AppError).status).toBe(401);
      expect((thrown as AppError).code).toBe("unauthenticated");
    }
  });

  it("issues refresh tokens that are unique and stored only as a keyed digest", () => {
    const tokens = new TokenService(config);
    const first = tokens.issueRefreshToken();
    const second = tokens.issueRefreshToken();

    expect(first.token).not.toEqual(second.token);
    expect(first.hash).not.toContain(first.token);
    expect(tokens.hashRefreshToken(first.token)).toBe(first.hash);
    expect(tokens.hashRefreshToken(second.token)).not.toBe(first.hash);
  });
});
