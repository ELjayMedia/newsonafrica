/**
 * Chatwoot website chat for NewsOnAfrica support (NOA-226, part of AGENCY-146).
 *
 * The website token identifies the "NewsOnAfrica Support" inbox in Chatwoot. It is public by design
 * (it is the same value Chatwoot puts in its standard widget snippet), so it is a NEXT_PUBLIC_ setting.
 * With no valid token, every chat entry point stays hidden.
 */
export interface ChatwootWidgetConfig {
  baseUrl: string;
  websiteToken: string;
}

export function chatwootWidgetConfig(
  baseUrlValue: string | undefined,
  websiteTokenValue: string | undefined,
): ChatwootWidgetConfig | null {
  const baseUrl = baseUrlValue?.trim();
  const websiteToken = websiteTokenValue?.trim();
  if (!baseUrl || !websiteToken || !/^[A-Za-z0-9_-]{16,128}$/.test(websiteToken)) return null;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost") return null;
    return { baseUrl: url.origin, websiteToken };
  } catch {
    return null;
  }
}

export function chatwootSdkUrl(config: Pick<ChatwootWidgetConfig, "baseUrl">): string {
  return `${config.baseUrl}/packs/js/sdk.js`;
}

/** The website inbox built into this release; null hides the chat. */
export function supportChatConfig(): ChatwootWidgetConfig | null {
  return chatwootWidgetConfig(
    process.env.NEXT_PUBLIC_CHATWOOT_BASE_URL,
    process.env.NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN,
  );
}
