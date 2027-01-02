/**
 * NOA-225: the body of POST /api/verify-credential, checked before any
 * lookup. Kept out of actions.ts because a "use server" file may only export
 * async functions.
 */
export const MAX_CREDENTIAL_NUMBER_LENGTH = 64;

export type CredentialNumberInput =
  | { ok: true; credentialNumber: string }
  | { ok: false; error: string };

export function parseCredentialNumberBody(body: unknown): CredentialNumberInput {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Send a JSON object like { \"credentialNumber\": \"...\" }" };
  }
  const value = (body as Record<string, unknown>).credentialNumber;
  if (typeof value !== "string") return { ok: false, error: "credentialNumber must be a string" };
  const credentialNumber = value.trim();
  if (!credentialNumber) return { ok: false, error: "credentialNumber is required" };
  if (credentialNumber.length > MAX_CREDENTIAL_NUMBER_LENGTH) {
    return { ok: false, error: `credentialNumber must be at most ${MAX_CREDENTIAL_NUMBER_LENGTH} characters` };
  }
  return { ok: true, credentialNumber };
}
