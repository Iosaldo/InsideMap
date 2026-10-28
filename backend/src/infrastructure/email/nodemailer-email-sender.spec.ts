import { describe, expect, it, vi } from "vitest";
import type { Transporter } from "nodemailer";

import { AppConfigService } from "../../config/config.service";
import { NodemailerEmailSender, smtpUsesImplicitTls } from "./nodemailer-email-sender";

function config(): AppConfigService {
  return new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    EMAIL_FROM: "ops@insidemap.example",
    SMTP_HOST: "smtp.test.example",
  });
}

describe("smtpUsesImplicitTls", () => {
  it("follows the explicit flag, otherwise port 465", () => {
    expect(smtpUsesImplicitTls(587, "true")).toBe(true);
    expect(smtpUsesImplicitTls(465, "false")).toBe(false);
    expect(smtpUsesImplicitTls(465, undefined)).toBe(true);
    expect(smtpUsesImplicitTls(587, undefined)).toBe(false);
  });
});

describe("NodemailerEmailSender", () => {
  const message = {
    to: "person@example.com",
    subject: "Verify your InsideMap address",
    body: "Use this token: abc",
  };

  it("hands the message to the transport", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "<1>" });
    const sender = new NodemailerEmailSender(config(), { sendMail } as unknown as Transporter);

    await expect(sender.send(message)).resolves.toEqual({ delivered: true });
    expect(sendMail).toHaveBeenCalledWith({
      from: "ops@insidemap.example",
      to: message.to,
      subject: message.subject,
      text: message.body,
    });
    expect(sender.lastSent()).toBeNull();
  });

  it("forwards HTML when the message carries it", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "<1>" });
    const sender = new NodemailerEmailSender(config(), { sendMail } as unknown as Transporter);
    const html = '<p><a href="https://console.example/verify-email?token=abc">Verify</a></p>';

    await expect(sender.send({ ...message, html })).resolves.toEqual({ delivered: true });
    expect(sendMail).toHaveBeenCalledWith({
      from: "ops@insidemap.example",
      to: message.to,
      subject: message.subject,
      text: message.body,
      html,
    });
  });

  it("reports a failed handoff without throwing", async () => {
    const sendMail = vi.fn().mockRejectedValue(new Error("connection refused"));
    const sender = new NodemailerEmailSender(config(), { sendMail } as unknown as Transporter);

    await expect(sender.send(message)).resolves.toEqual({
      delivered: false,
      reason: "smtp_unreachable",
    });
  });
});
