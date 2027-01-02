"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { openSupportChat } from "@/lib/support/chat-client";
import type { ChatwootWidgetConfig } from "@/lib/support/chat-core";

/** "Chat with us" on the contact page (NOA-226). Chatwoot is only downloaded when the reader taps it. */
export function SupportChat({ config }: { config: ChatwootWidgetConfig | null }) {
  const [state, setState] = useState<"idle" | "opening" | "failed">("idle");

  if (!config) return null;

  const open = () => {
    setState("opening");
    openSupportChat(config, "noa_contact_page").then(
      () => setState("idle"),
      () => setState("failed"),
    );
  };

  return (
    <section
      className="space-y-3 rounded-xl border border-border bg-card p-5 shadow-sm"
      aria-label="Chat with support"
    >
      <h2 className="heading-sm">Chat with us</h2>
      <p className="body-md text-muted-foreground">
        Questions about your account, subscription or the app? Start a chat and our support team
        will reply here, or by email if you leave before we answer.
      </p>
      <Button type="button" variant="brand" onClick={open} disabled={state === "opening"}>
        {state === "opening" ? "Opening chat…" : "Start a chat"}
      </Button>
      {state === "failed" ? (
        <p className="body-sm text-destructive" role="status">
          The chat could not be opened just now. Please email info@newsonafrica.com instead.
        </p>
      ) : null}
    </section>
  );
}
