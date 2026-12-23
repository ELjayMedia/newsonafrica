"use client";

import * as React from "react";
import { usePathname } from "next/navigation";

import { Button } from "@/components/ui/button";
import { editionFromPath, pushSupported, urlBase64ToUint8Array } from "@/lib/push/client";
import { cn } from "@/lib/utils";

/**
 * NOA-202: "Get breaking-news alerts" for the installable web app. Hidden
 * when the browser can't do push or alerts aren't switched on (no VAPID key).
 */
const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

type State = "unknown" | "unsupported" | "off" | "on" | "blocked" | "working";

export function BreakingNewsAlerts({ className }: { className?: string }) {
  const pathname = usePathname();
  const [state, setState] = React.useState<State>("unknown");
  const [message, setMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    if (!VAPID_PUBLIC_KEY || !pushSupported()) {
      setState("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("blocked");
      return;
    }
    navigator.serviceWorker.getRegistration().then(async (registration) => {
      const existing = await registration?.pushManager.getSubscription();
      if (!cancelled) setState(existing ? "on" : "off");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function turnOn() {
    setState("working");
    setMessage(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
        }));
      const response = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...subscription.toJSON(), editionCode: editionFromPath(pathname) }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Request failed");
      setState("on");
      setMessage("You'll get an alert when big news breaks.");
    } catch (error) {
      setState("off");
      setMessage(error instanceof Error ? error.message : "Something went wrong. Please try again.");
    }
  }

  async function turnOff() {
    setState("working");
    setMessage(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setState("off");
      setMessage("Breaking-news alerts are off.");
    } catch {
      setState("on");
      setMessage("Something went wrong. Please try again.");
    }
  }

  if (state === "unknown" || state === "unsupported") return null;

  return (
    <div className={cn("flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="max-w-md space-y-1">
        <p className="heading-sm text-foreground">Breaking-news alerts</p>
        <p className="body-sm text-muted-foreground">
          {state === "blocked"
            ? "Alerts are blocked in your browser settings for this site."
            : "Get a notification on this device when big news breaks."}
        </p>
        {message && <p className="body-sm text-muted-foreground" role="status">{message}</p>}
      </div>
      {state !== "blocked" && (
        <Button
          type="button"
          variant={state === "on" ? "outline" : "default"}
          onClick={state === "on" ? turnOff : turnOn}
          disabled={state === "working"}
        >
          {state === "on" ? "Turn off alerts" : state === "working" ? "One moment…" : "Turn on alerts"}
        </Button>
      )}
    </div>
  );
}
