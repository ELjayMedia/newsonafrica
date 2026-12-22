/** Keep the disclosure first, including in clamped headlines and link names. */
export function SponsoredLabel({ show }: { show?: boolean }) {
  if (!show) return null;
  return (
    <span className="mr-1.5 inline-block rounded bg-primary px-1.5 py-0.5 align-middle text-xs font-bold uppercase tracking-wide text-primary-foreground">
      Sponsored
    </span>
  );
}
