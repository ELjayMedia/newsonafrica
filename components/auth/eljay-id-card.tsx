"use client";

import { useActionState } from "react";

import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormAlert } from "@/components/auth/form-alert";
import { signInWithEljayIdAction } from "@/lib/auth/actions";
import { initialAuthFormState } from "@/lib/auth/validation";

/**
 * Continue with ELJAY ID (EID-33). Shown in place of the sign-in and register
 * forms while ELJAY_ID_LOGIN=on. ELJAY ID shows the News on Africa styled
 * sign-in, sign-up and forgotten-password pages, so this is the whole form.
 */
export function EljayIdCard({
  mode,
  next,
  callbackError = false,
}: {
  mode: "sign-in" | "register";
  next?: string;
  callbackError?: boolean;
}) {
  const [state, formAction, pending] = useActionState(signInWithEljayIdAction, initialAuthFormState);
  const title = mode === "register" ? "Create your account" : "Welcome back";

  return (
    <Card className="overflow-hidden rounded-2xl shadow-lg md:rounded-lg md:shadow-sm">
      <CardHeader className="items-center px-6 pb-3 pt-8 text-center">
        <BrandMark className="text-[1.4rem]" />
        <CardTitle className="mt-5 text-3xl font-bold tracking-tight">{title}</CardTitle>
        <CardDescription className="max-w-xs">
          Save stories, follow topics, and continue reading across the continent.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 p-6 pt-0">
        {callbackError ? (
          <FormAlert tone="error">That sign-in could not be completed. Please try again.</FormAlert>
        ) : null}
        {state.status === "error" && state.message ? <FormAlert tone="error">{state.message}</FormAlert> : null}

        <form action={formAction}>
          {next ? <input type="hidden" name="next" value={next} /> : null}
          <Button type="submit" className="h-12 w-full rounded-xl md:h-10 md:rounded-full" disabled={pending}>
            {pending ? "Opening ELJAY ID…" : mode === "register" ? "Create your account with ELJAY ID" : "Continue with ELJAY ID"}
          </Button>
        </form>

        <p className="ui-sm text-muted-foreground">
          ELJAY ID is one EljayMedia account for News on Africa, EljayTunes and Ticketiv. Use your cellphone number or
          email and a password, or Google or Facebook.
        </p>
      </CardContent>
    </Card>
  );
}
