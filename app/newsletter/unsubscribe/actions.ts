"use server";

import { unsubscribe, type UnsubscribeOutcome } from "@/lib/newsletter/subscription";

/** NOA-147: the button on the unsubscribe page. */
export async function unsubscribeAction(token: string): Promise<UnsubscribeOutcome> {
  return unsubscribe(token);
}
