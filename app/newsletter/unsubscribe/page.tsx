import type { Metadata } from "next";

import { Container } from "@/components/ui/container";

import { UnsubscribeForm } from "./unsubscribe-form";

export const metadata: Metadata = {
  title: "Unsubscribe",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * NOA-147: unsubscribe asks for one press, so a mail scanner that opens the
 * link can't unsubscribe someone by accident. Mail apps use the one-click
 * POST at /api/newsletter/unsubscribe instead.
 */
export default async function NewsletterUnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

  return (
    <Container className="max-w-xl space-y-4 py-16">
      <h1 className="heading-lg">Leave the weekly brief</h1>
      {token ? (
        <>
          <p className="body-md text-foreground">Press the button and we&apos;ll stop sending you the newsletter.</p>
          <UnsubscribeForm token={token} />
        </>
      ) : (
        <p className="body-md text-foreground">
          This link is missing its code. Use the unsubscribe link in the latest newsletter.
        </p>
      )}
    </Container>
  );
}
