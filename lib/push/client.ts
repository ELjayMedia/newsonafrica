/** NOA-202: browser helpers for breaking-news push. Client-only. */

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

/** The edition a page belongs to, from its path (/sz/..., /za/...). */
export function editionFromPath(pathname: string | null | undefined): string | undefined {
  const first = (pathname ?? "").split("/").filter(Boolean)[0];
  return first && /^[a-z]{2}$/.test(first) ? first : undefined;
}

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}
