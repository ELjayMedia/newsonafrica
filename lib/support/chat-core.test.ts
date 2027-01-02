import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { chatwootSdkUrl, chatwootWidgetConfig } from "./chat-core";

const TOKEN = "AbCdEf0123456789xyz";

describe("support chat settings (NOA-226)", () => {
  it("accepts an https Chatwoot address and a well-formed website token", () => {
    expect(chatwootWidgetConfig("https://chat.eljaymedia.com/", TOKEN)).toEqual({
      baseUrl: "https://chat.eljaymedia.com",
      websiteToken: TOKEN,
    });
  });

  it("hides the chat when either setting is missing or unsafe", () => {
    expect(chatwootWidgetConfig(undefined, TOKEN)).toBeNull();
    expect(chatwootWidgetConfig("https://chat.eljaymedia.com", undefined)).toBeNull();
    expect(chatwootWidgetConfig("https://chat.eljaymedia.com", "  ")).toBeNull();
    expect(chatwootWidgetConfig("http://chat.eljaymedia.com", TOKEN)).toBeNull();
    expect(chatwootWidgetConfig("not a url", TOKEN)).toBeNull();
    expect(chatwootWidgetConfig("https://chat.eljaymedia.com", "short")).toBeNull();
    expect(chatwootWidgetConfig("https://chat.eljaymedia.com", `${TOKEN}"><script>`)).toBeNull();
  });

  it("loads Chatwoot's script from the configured origin only", () => {
    expect(chatwootSdkUrl({ baseUrl: "https://chat.eljaymedia.com" })).toBe(
      "https://chat.eljaymedia.com/packs/js/sdk.js",
    );
  });

  it("lets Chatwoot through the CSP", () => {
    const config = readFileSync("next.config.ts", "utf8");
    for (const directive of ["script-src", "connect-src", "frame-src"]) {
      expect(config).toMatch(new RegExp(`${directive} [^;]*https://chat\\.eljaymedia\\.com`));
    }
    expect(config).toMatch(/connect-src [^;]*wss:\/\/chat\.eljaymedia\.com/);
  });
});
