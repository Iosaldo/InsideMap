import { describe, expect, it } from "vitest";

import { detectPii, hashPrompt, redactPii, redactPiiIfEnabled } from "./pii";

describe("redactPii", () => {
  it("replaces an email with a type token and keeps a hash of the original", () => {
    const original = "Contactar ana@acme.pt para o processo.";
    const result = redactPii(original);
    expect(result.text).toBe("Contactar [EMAIL] para o processo.");
    expect(result.entities.map((entity) => entity.type)).toEqual(["EMAIL"]);
    expect(result.hash).toBe(hashPrompt(original));
    expect(result.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("redacts a Portuguese mobile number and a NIF with a valid checksum", () => {
    // NIF 196807050 is a commonly cited valid example (checksum 0).
    const result = redactPii("Telemóvel 912345678, NIF 196807050.");
    expect(result.text).toContain("[PHONE]");
    expect(result.text).toContain("[NIF]");
    expect(result.text).not.toContain("912345678");
    expect(result.text).not.toContain("196807050");
  });

  it("redacts an IBAN and a Luhn-valid card", () => {
    const result = redactPii("IBAN PT50000201231234567890154 cartão 4111111111111111");
    expect(result.text).toContain("[IBAN]");
    expect(result.text).toContain("[CREDIT_CARD]");
  });

  it("redacts a labelled person name", () => {
    const result = redactPii("O responsável: nome: Maria Silva enviou o relatório.");
    expect(result.entities.some((entity) => entity.type === "PERSON")).toBe(true);
    expect(result.text).toContain("[PERSON]");
  });

  it("leaves ordinary process text alone", () => {
    const text = "O processo de faturação tem 3 sinais high e MAE 12.";
    const result = redactPii(text);
    expect(result.text).toBe(text);
    expect(result.entities).toHaveLength(0);
  });

  it("skips redaction when the operator has turned it off", () => {
    const text = "Escrever para ana@acme.pt";
    expect(redactPiiIfEnabled(text, false).text).toBe(text);
    expect(redactPiiIfEnabled(text, true).text).toContain("[EMAIL]");
  });
});

describe("detectPii", () => {
  it("does not treat a random 9-digit number as a NIF", () => {
    const entities = detectPii("ticket 111111111");
    expect(entities.filter((entity) => entity.type === "NIF")).toHaveLength(0);
  });
});
