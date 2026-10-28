import { describe, expect, it, vi } from "vitest";

import { AppConfigService } from "../../config/config.service";
import type {
  AuditLog,
  EmailSender,
  IdGenerator,
  PasswordResetRepository,
  UserRecord,
  UserRepository,
} from "../../ports";
import { PasswordResetService } from "./password-reset.service";

function testConfig(consoleUrl = "https://console.example"): AppConfigService {
  return new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    CONSOLE_URL: consoleUrl,
  });
}

const PERSON: UserRecord = {
  id: "usr_1",
  email: "dana@example.test",
  name: "Dana",
  passwordHash: "scrypt$1$1$1$aa$bb",
  status: "active",
  mfaEnabled: false,
  avatarTone: 0,
  emailVerifiedAt: 1,
  lastActiveAt: null,
  createdAt: 1,
};

describe("PasswordResetService.request", () => {
  it("emails a console reset link and keeps the token as fallback", async () => {
    const send = vi.fn().mockResolvedValue({ delivered: true });
    const resets = {
      invalidateOutstanding: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(undefined),
    };
    const users = { findByEmail: vi.fn().mockResolvedValue(PERSON) };
    const audit = { record: vi.fn().mockResolvedValue(undefined) };

    const service = new PasswordResetService(
      {} as never,
      resets as unknown as PasswordResetRepository,
      users as unknown as UserRepository,
      { send, configured: true } as unknown as EmailSender,
      audit as unknown as AuditLog,
      { now: () => 1_000 } as never,
      { generate: () => "id_1" } as unknown as IdGenerator,
      testConfig(),
    );

    await expect(
      service.request("dana@example.test", { ip: null, userAgent: null, requestId: null }),
    ).resolves.toEqual({ delivered: true });

    expect(send).toHaveBeenCalledOnce();
    const message = send.mock.calls[0]![0] as { to: string; subject: string; body: string; html: string };
    expect(message.to).toBe("dana@example.test");
    expect(message.subject).toBe("Reset your InsideMap password");
    expect(message.body).toMatch(/https:\/\/console\.example\/reset-password\?token=/);
    expect(message.html).toContain('href="https://console.example/reset-password?token=');

    const token = message.body.match(/Use this token within the next hour: (\S+)/)?.[1];
    expect(token).toBeTruthy();
    expect(message.body).toContain(`token=${encodeURIComponent(token!)}`);
    expect(message.html).toContain(`token=${encodeURIComponent(token!)}`);
  });
});
