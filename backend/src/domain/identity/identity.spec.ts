import { describe, expect, it } from "vitest";

import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  passwordComplaint,
  verifyPassword,
} from "./password";
import { PERMISSION_MATRIX, permissionsFor, roleHasPermission } from "./permissions";
import {
  hashRefreshToken,
  issueRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from "./tokens";

const SECRET = "a-test-secret-of-sufficient-length-for-hs256";

describe("password hashing", () => {
  it("verifies a correct password and rejects a wrong one", async () => {
    const stored = await hashPassword("correct horse battery staple");

    expect(await verifyPassword(stored, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(stored, "Correct horse battery staple")).toBe(false);
  });

  it("produces a different hash for the same password", async () => {
    // Distinct salts. Identical hashes would let anyone with the table see which
    // accounts share a password.
    const [a, b] = await Promise.all([hashPassword("same password here"), hashPassword("same password here")]);
    expect(a).not.toBe(b);
  });

  it("uses argon2id", async () => {
    expect(await hashPassword("another password here")).toMatch(/^\$argon2id\$/);
  });

  it("returns false for a corrupt stored hash rather than throwing", async () => {
    // An operational problem must not be able to become an authentication
    // success through an unhandled rejection somewhere up the stack.
    expect(await verifyPassword("not-a-hash", "anything")).toBe(false);
  });

  it("has a dummy hash that nothing verifies against", async () => {
    // The constant exists so the unknown-email path costs the same as a real
    // failure. If anything matched it, that path would be an authentication
    // bypass rather than a timing defence.
    expect(await verifyPassword(DUMMY_PASSWORD_HASH, "")).toBe(false);
    expect(await verifyPassword(DUMMY_PASSWORD_HASH, "password")).toBe(false);
  });

  it("requires length and nothing else", () => {
    expect(passwordComplaint("short")).toContain("at least");
    expect(passwordComplaint("a".repeat(300))).toContain("at most");
    // No composition rule: they push people towards `Password1!`.
    expect(passwordComplaint("all lowercase letters no digits")).toBeNull();
  });
});

describe("access tokens", () => {
  const claims = {
    sub: "usr_1",
    organizationId: "org_1",
    role: "operator" as const,
    email: "dana@example.com",
    name: "Dana",
  };

  it("round-trips claims", () => {
    expect(verifyAccessToken(signAccessToken(claims, SECRET, 900), SECRET)).toMatchObject(claims);
  });

  it("rejects a token signed with another secret", () => {
    const token = signAccessToken(claims, "a-completely-different-secret-value", 900);
    expect(verifyAccessToken(token, SECRET)).toBeNull();
  });

  it("rejects an expired token", () => {
    expect(verifyAccessToken(signAccessToken(claims, SECRET, -1), SECRET)).toBeNull();
  });

  it("rejects an unsigned token", () => {
    // The `alg: none` family. The verifier pins HS256 rather than trusting the
    // algorithm the token itself declares.
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");

    expect(verifyAccessToken(`${header}.${payload}.`, SECRET)).toBeNull();
  });

  it("rejects a token missing a required claim", () => {
    const partial = signAccessToken(
      { ...claims, organizationId: undefined } as never,
      SECRET,
      900,
    );
    expect(verifyAccessToken(partial, SECRET)).toBeNull();
  });
});

describe("refresh tokens", () => {
  it("hashes what it stores and never stores the token", () => {
    const issued = issueRefreshToken();

    expect(issued.hash).toBe(hashRefreshToken(issued.plaintext));
    expect(issued.hash).not.toBe(issued.plaintext);
    expect(issued.hash).toHaveLength(64);
  });

  it("keeps a family across rotation and starts a new one otherwise", () => {
    const first = issueRefreshToken();
    const rotated = issueRefreshToken(first.familyId);
    const unrelated = issueRefreshToken();

    expect(rotated.familyId).toBe(first.familyId);
    expect(rotated.plaintext).not.toBe(first.plaintext);
    expect(unrelated.familyId).not.toBe(first.familyId);
  });
});

describe("permission matrix", () => {
  it("mirrors the console's permission keys exactly", () => {
    // The console renders this matrix on its settings page. Two copies free to
    // disagree would let the interface promise a rule the server does not
    // enforce — the worst direction for that disagreement to run.
    expect(PERMISSION_MATRIX.map((entry) => entry.key).sort()).toEqual(
      [
        "api-keys.manage",
        "audit.view",
        "billing.manage",
        "integrations.manage",
        "members.manage",
        "processes.edit",
        "processes.view",
        "recommendations.approve",
        "recommendations.view",
        "signals.acknowledge",
        "signals.view",
        "simulations.run",
      ].sort(),
    );
  });

  it("gives an owner everything", () => {
    expect(permissionsFor("owner")).toHaveLength(PERMISSION_MATRIX.length);
  });

  it("lets a viewer read and change nothing", () => {
    const viewer = permissionsFor("viewer");

    expect(viewer).toContain("signals.view");
    expect(viewer).not.toContain("signals.acknowledge");
    expect(viewer).not.toContain("recommendations.approve");
    expect(viewer).not.toContain("audit.view");
  });

  it("lets an analyst simulate but not approve", () => {
    // Simulation is how you find out whether a change is safe. Gating it behind
    // approval rights would stop the people who investigate from investigating.
    expect(roleHasPermission("analyst", "simulations.run")).toBe(true);
    expect(roleHasPermission("analyst", "recommendations.approve")).toBe(false);
  });

  it("reserves billing for the owner alone", () => {
    expect(roleHasPermission("owner", "billing.manage")).toBe(true);
    expect(roleHasPermission("admin", "billing.manage")).toBe(false);
  });

  it("lets everyone but a viewer read the audit log", () => {
    // An audit trail only administrators can read protects administrators.
    for (const role of ["owner", "admin", "operator", "analyst"] as const) {
      expect(roleHasPermission(role, "audit.view")).toBe(true);
    }
    expect(roleHasPermission("viewer", "audit.view")).toBe(false);
  });
});
