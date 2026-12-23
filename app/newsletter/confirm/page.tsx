import type { Metadata } from "next";
import Link from "next/link";

import { Container } from "@/components/ui/container";
import { confirmSubscription } from "@/lib/newsletter/subscription";

export const metadata: Metadata = {
  title: "Confirm your subscription",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const MESSAGES = {
  confirmed: ["You're subscribed", "Thanks for confirming. The weekly brief will reach your inbox once a week."],
  already_confirmed: ["You're already subscribed", "Nothing more to do. The weekly brief will keep coming."],
  invalid: ["This link has expired", "Confirmation links work for 7 days. Sign up again from the bottom of any page to get a new one."],
  not_found: ["We couldn't find that sign-up", "Sign up again from the bottom of any page to get a new link."],
  unavailable: ["Something went wrong", "We couldn't confirm your subscription just now. Please try the link again in a few minutes."],
} as const;

/** NOA-147: the link in the confirmation email lands here. */
export default async function NewsletterConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const outcome = await confirmSubscription(token);
  const [title, body] = MESSAGES[outcome];

  return (
    <Container className="max-w-xl space-y-4 py-16">
      <h1 className="heading-lg">{title}</h1>
      <p className="body-md text-foreground">{body}</p>
      <p>
        <Link href="/" className="underline">
          Back to News on Africa
        </Link>
      </p>
    </Container>
  );
}
