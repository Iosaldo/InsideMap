import { describe, expect, it } from "vitest";

import { passwordResetMail, verificationMail } from "./transactional-mail";

describe("verificationMail", () => {
  it("puts a clickable console link in both text and HTML, with the token as fallback", () => {
    const token = "abc_+-def";
    const mail = verificationMail("https://console.example", token);
    const url = "https://console.example/verify-email?token=abc_%2B-def";

    expect(mail.body).toContain(url);
    expect(mail.body).toContain(`Use this token within 24 hours: ${token}`);
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.html).toContain("Verify your InsideMap address");
    expect(mail.html).toContain(`Use this token within 24 hours: ${token}`);
  });

  it("strips a trailing slash on the console origin", () => {
    const mail = verificationMail("https://console.example/", "token");
    expect(mail.body).toContain("https://console.example/verify-email?token=token");
    expect(mail.body).not.toContain("https://console.example//verify-email");
  });
});

describe("passwordResetMail", () => {
  it("points at the console reset page with an encoded token", () => {
    const token = "reset/token=";
    const mail = passwordResetMail("https://console.example", token);
    const url = "https://console.example/reset-password?token=reset%2Ftoken%3D";

    expect(mail.body).toContain(url);
    expect(mail.body).toContain(`Use this token within the next hour: ${token}`);
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.html).toContain("Reset your InsideMap password");
  });
});
