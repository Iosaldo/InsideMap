import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";

import { publicOrigin } from "./public-origin";

describe("publicOrigin", () => {
  const previous = process.env.RENDER_EXTERNAL_URL;

  afterEach(() => {
    if (previous === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = previous;
  });

  it("keeps a public host", () => {
    delete process.env.RENDER_EXTERNAL_URL;
    const request = new NextRequest("https://insidemap.onrender.com/login");
    expect(publicOrigin(request)).toBe("https://insidemap.onrender.com");
  });

  it("replaces Render's internal localhost bind with the public URL", () => {
    process.env.RENDER_EXTERNAL_URL = "https://insidemap.onrender.com/";
    const request = new NextRequest("https://localhost:10000/api/auth/oauth/github", {
      headers: { host: "localhost:10000" },
    });
    expect(publicOrigin(request)).toBe("https://insidemap.onrender.com");
  });

  it("leaves local development on localhost when Render has not set a URL", () => {
    delete process.env.RENDER_EXTERNAL_URL;
    const request = new NextRequest("http://localhost:3000/login");
    expect(publicOrigin(request)).toBe("http://localhost:3000");
  });
});
