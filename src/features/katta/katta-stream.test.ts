import { describe, expect, it } from "vitest";

import { consumeSseBuffer } from "./katta-stream";

describe("consumeSseBuffer", () => {
  it("parses complete records and keeps a partial tail", () => {
    const buffer = [
      'data: {"type":"token","token":"Olá"}',
      "",
      'data: {"type":"tool","name":"listSignals","summary":"2 active"}',
      "",
      'data: {"type":"tok',
    ].join("\n");

    const { events, rest } = consumeSseBuffer(buffer);

    expect(events).toEqual([
      { type: "token", token: "Olá" },
      { type: "tool", name: "listSignals", summary: "2 active" },
    ]);
    expect(rest).toContain("tok");
  });
});
