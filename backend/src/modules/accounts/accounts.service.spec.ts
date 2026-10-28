import { describe, expect, it, vi } from "vitest";

import { AppConfigService } from "../../config/config.service";
import type { EmailSender, EmailVerificationRepository, IdGenerator } from "../../ports";
import { AccountsService } from "./accounts.service";

function testConfig(consoleUrl = "https://console.example"): AppConfigService {
  return new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    CONSOLE_URL: consoleUrl,
  });
}

describe("AccountsService.issueVerification", () => {
  it("emails a console verification link and keeps the token as fallback", async () => {
    const send = vi.fn().mockResolvedValue({ delivered: true });
    const verifications = {
      invalidateOutstanding: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(undefined),
    };
    const ids = { generate: () => "evt_1" };

    const service = new AccountsService(
      {} as never,
      {} as never,
      {} as never,
      verifications as unknown as EmailVerificationRepository,
      { send } as unknown as EmailSender,
      {} as never,
      ids as unknown as IdGenerator,
      { now: () => 0 } as never,
      {} as never,
      testConfig(),
    );

    const result = await service.issueVerification("usr_1", "dana@example.test", 1_000);

    expect(result).toEqual({ delivered: true, expiresAt: 1_000 + 24 * 3_600_000 });
    expect(send).toHaveBeenCalledOnce();

    const message = send.mock.calls[0]![0] as { to: string; subject: string; body: string; html: string };
    expect(message.to).toBe("dana@example.test");
    expect(message.subject).toBe("Verify your InsideMap address");
    expect(message.body).toMatch(/https:\/\/console\.example\/verify-email\?token=/);
    expect(message.html).toContain('href="https://console.example/verify-email?token=');

    const token = message.body.match(/Use this token within 24 hours: (\S+)/)?.[1];
    expect(token).toBeTruthy();
    expect(message.body).toContain(`token=${encodeURIComponent(token!)}`);
    expect(message.html).toContain(`token=${encodeURIComponent(token!)}`);
  });
});
