import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithOAuth: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  login: "on" as string,
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signInWithOAuth: mocks.signInWithOAuth } }) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/env", () => ({
  publicEnv: { SITE_URL: "https://newsonafrica.com" },
  serverEnv: {
    get ELJAY_ID_LOGIN() {
      return mocks.login;
    },
  },
}));

import { signInWithEljayIdAction } from "@/lib/auth/actions";
import { initialAuthFormState } from "@/lib/auth/validation";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

describe("Continue with ELJAY ID (EID-33)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.login = "on";
    mocks.signInWithOAuth.mockResolvedValue({ data: { url: "https://id.eljaymedia.com/realms/eljay-customers/auth" }, error: null });
  });

  it("starts Supabase's Keycloak provider and returns through /auth/callback", async () => {
    await expect(signInWithEljayIdAction(initialAuthFormState, form({ next: "/saved" }))).rejects.toThrow(
      "REDIRECT:https://id.eljaymedia.com/",
    );
    expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
      provider: "keycloak",
      options: { redirectTo: "https://newsonafrica.com/auth/callback?next=%2Fsaved", scopes: "openid email profile phone" },
    });
  });

  it("does nothing while ELJAY_ID_LOGIN is off", async () => {
    mocks.login = "off";
    const state = await signInWithEljayIdAction(initialAuthFormState, form({}));
    expect(state.status).toBe("error");
    expect(mocks.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("returns a plain message when ELJAY ID can't start", async () => {
    mocks.signInWithOAuth.mockResolvedValue({ data: { url: null }, error: { message: "provider disabled" } });
    const state = await signInWithEljayIdAction(initialAuthFormState, form({}));
    expect(state).toMatchObject({ status: "error" });
  });
});
