"use client";

import { useState, useTransition } from "react";

import { unsubscribeAction } from "./actions";

const RESULT: Record<string, string> = {
  unsubscribed: "You're unsubscribed. You won't get the weekly brief any more.",
  invalid: "This link isn't valid any more. Use the unsubscribe link in the latest newsletter.",
  unavailable: "Something went wrong. Please try again in a few minutes.",
};

export function UnsubscribeForm({ token }: { token: string }) {
  const [result, setResult] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (result) return <p className="body-md text-foreground">{RESULT[result]}</p>;

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => startTransition(async () => setResult(await unsubscribeAction(token)))}
      className="rounded-md bg-foreground px-5 py-3 text-background disabled:opacity-60"
    >
      {pending ? "Unsubscribing…" : "Unsubscribe me"}
    </button>
  );
}
