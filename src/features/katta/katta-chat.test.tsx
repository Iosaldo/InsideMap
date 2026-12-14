import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { KattaChat } from "./katta-chat";

function streamOf(records: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const record of records) controller.enqueue(encoder.encode(record));
      controller.close();
    },
  });
}

describe("KattaChat", () => {
  it("asks a suggested question and shows the streamed answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        body: streamOf([
          'data: {"type":"status","stage":"thinking"}\n\n',
          'data: {"type":"tool","name":"listSignals","summary":"2 active"}\n\n',
          'data: {"type":"token","token":"Há dois sinais abertos."}\n\n',
          'data: {"type":"done","iterations":1}\n\n',
        ]),
      }),
    );

    render(<KattaChat />);
    await userEvent.click(screen.getByRole("button", { name: "Summarise the open signals." }));

    expect(await screen.findByText("Há dois sinais abertos.")).toBeInTheDocument();
    expect(screen.getByText(/listSignals/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/ai/chat",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
