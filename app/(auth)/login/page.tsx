import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { EljayIdCard } from "@/components/auth/eljay-id-card";
import { LoginForm } from "@/components/auth/login-form";
import { isEljayIdLoginOn } from "@/lib/auth/actions";
import { getUser } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/auth/validation";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to your News on Africa account.",
};

/**
 * Sign-in page (NOA-97). Already-authenticated visitors are bounced straight
 * to their destination. `?error=auth-code-error` is set by /auth/callback
 * when a confirmation/recovery link fails; `?reset=success` after NOA-98
 * password resets completed without a live session.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; reset?: string }>;
}) {
  const params = await searchParams;
  const next = safeNextPath(params.next);

  const user = await getUser();
  if (user) redirect(next);

  // EID-33: ELJAY ID replaces the form while switched on; the form stays as the backup.
  if (await isEljayIdLoginOn()) {
    return (
      <EljayIdCard mode="sign-in" next={next === "/" ? undefined : next} callbackError={params.error === "auth-code-error"} />
    );
  }

  return (
    <LoginForm
      next={next === "/" ? undefined : next}
      callbackError={params.error === "auth-code-error"}
      resetSuccess={params.reset === "success"}
    />
  );
}
