import { describe, expect, it } from "vitest";

import { AesEncryptor } from "../crypto/aes-encryptor";
import {
  PrismaIntegrationCredentialRepository,
  PrismaIntegrationRepository,
} from "./prisma.adapters";
import type { PrismaService } from "./prisma.service";
import type { AppConfigService } from "../../config/config.service";

/**
 * Secrets written by the integrations path are encrypted at rest.
 *
 * The e2e suite cannot see this: it runs on the in-memory driver, which holds
 * values in the clear on purpose. And the failure mode is silent — `decryptSecret`
 * passes anything without a `v1.` prefix straight through, so a repository that
 * forgot to encrypt still *works*, and the only symptom is a warning log on every
 * webhook delivery. That is exactly how `PrismaIntegrationRepository` shipped
 * writing plaintext while its sibling encrypted correctly.
 *
 * So this pins the property directly, against hand-written stubs rather than a
 * database: what reaches Prisma must be ciphertext.
 */

const encryptor = new AesEncryptor({
  // Base64 of exactly 32 bytes, which is what AES-256 requires.
  get: (key: string) =>
    key === "ENCRYPTION_KEY" ? Buffer.alloc(32, 7).toString("base64") : undefined,
} as unknown as AppConfigService);

/** Records what each repository asks Prisma to write. */
function stubPrisma() {
  const written: Record<string, Record<string, unknown>> = {};

  const client = {
    apiKey: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        written["apiKey"] = data;
        return data;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        written["apiKeyUpdate"] = data;
        return data;
      },
    },
    integration: {
      create: async ({ data }: { data: Record<string, unknown> }) => ({ ...data, processes: [] }),
      findFirst: async () => ({
        apiKey: { id: "key_1", prefix: "pfx_1", webhookSecret: "v1.existing-ciphertext" },
      }),
    },
    integrationCredential: {
      upsert: async ({ create }: { create: Record<string, unknown> }) => {
        written["credential"] = create;
        return create;
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(client),
  };

  return { client: client as unknown as PrismaService, written };
}

describe("integration secrets at rest", () => {
  it("encrypts the webhook secret when connecting a source", async () => {
    const { client, written } = stubPrisma();
    const repository = new PrismaIntegrationRepository(client, encryptor);

    await repository.create({
      integration: {
        id: "int_1",
        organizationId: "org_1",
        name: "GitHub",
        vendor: "github",
        category: "development",
        state: "connected",
        authType: "oauth",
        description: null,
        externalId: null,
        apiKeyId: "key_1",
        settings: {},
        connectedAt: 1,
        lastEventAt: null,
        disconnectedAt: null,
        createdAt: 1,
      },
      apiKey: {
        id: "key_1",
        organizationId: "org_1",
        name: "GitHub webhook",
        prefix: "pfx_1",
        hash: "hash",
        scopes: ["events:write"],
        createdAt: 1,
        webhookSecret: "the-signing-secret",
      },
    });

    const stored = written["apiKey"]?.["webhookSecret"];
    expect(stored).not.toBe("the-signing-secret");
    expect(String(stored)).toMatch(/^v1\./);
    expect(encryptor.decrypt(String(stored))).toBe("the-signing-secret");
  });

  it("encrypts a provider access token, and returns the delivery prefix on rotation", async () => {
    const { client, written } = stubPrisma();
    const repository = new PrismaIntegrationCredentialRepository(client, encryptor);

    await repository.save(
      "int_1",
      { accessToken: "gho_real_token", refreshToken: null, expiresAt: null, scopes: ["repo"] },
      1,
    );

    const stored = written["credential"]?.["accessToken"];
    expect(stored).not.toBe("gho_real_token");
    expect(String(stored)).toMatch(/^v1\./);
    expect(encryptor.decrypt(String(stored))).toBe("gho_real_token");

    // Rotation hands back the public handle in the delivery URL, so registering
    // a webhook needs no second query — and no read path for the old secret.
    const prefix = await repository.rotateWebhookSecret(
      "org_1",
      "int_1",
      "fresh-secret",
      Date.now() + 86_400_000,
    );

    expect(prefix).toBe("pfx_1");
    expect(String(written["apiKeyUpdate"]?.["webhookSecret"])).toMatch(/^v1\./);
    expect(written["apiKeyUpdate"]?.["webhookSecretPrevious"]).toBe("v1.existing-ciphertext");
    expect(written["apiKeyUpdate"]?.["webhookSecretPreviousExpiresAt"]).toBeInstanceOf(Date);
  });
});
