import { expect, test } from "@playwright/test";

/**
 * Article revision line smoke (NOA-139): the visible "Updated" timestamp shows
 * only when a post's modified time meaningfully post-dates its publish time.
 * The WP stub publishes post 2 with a modified date two days later; every other
 * post keeps modified == date.
 */
test.describe("article page", () => {
  test("renders the article and a visible Updated line for an updated post", async ({ page }) => {
    await page.goto("/sz/article/stub-headline-2");

    await expect(page.getByRole("heading", { level: 1, name: "Stub headline 2" })).toBeVisible();
    // One responsive article tree renders the line exactly once.
    const updated = page.getByText(/^Updated/);
    await expect(updated).toHaveCount(1);
    await expect(updated).toBeVisible();
  });

  test("omits the Updated line when the post was never meaningfully updated", async ({ page }) => {
    await page.goto("/sz/article/stub-headline-3");

    await expect(page.getByRole("heading", { level: 1, name: "Stub headline 3" })).toBeVisible();
    await expect(page.getByText(/^Updated/)).toHaveCount(0);
    const header = page.locator("article > header");
    await expect(header.getByText("Sponsored", { exact: true })).toHaveCount(0);
    await expect(header.getByLabel("AI disclosure")).toHaveCount(0);
    await expect(page.getByLabel("Corrections and updates")).toHaveCount(0);
  });
});

for (const width of [390, 1280]) {
  test(`discloses sponsorship before opening and AI help on the article at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/sz");
    const story = page
      .locator('a[href="/sz/article/stub-headline-2"]:visible')
      .filter({
        hasText: "Stub headline 2",
      })
      .first();
    await expect(story.getByText("Sponsored", { exact: true })).toBeVisible();
    await page.goto((await story.getAttribute("href"))!);
    const header = page.locator("article > header");
    await expect(header.getByText("Sponsored", { exact: true })).toBeVisible();
    await expect(header.getByText("Paid partnership with Example Partner")).toBeVisible();
    await expect(header.getByLabel("AI disclosure")).toContainText("An editor checked it.");
    const correction = page.getByLabel("Corrections and updates");
    await expect(correction).toBeVisible();
    await expect(correction).toContainText("Correction · Updated");
    await expect(correction).toContainText("The meeting was on Friday, not Thursday.");
    await expect(correction.locator("time")).toHaveAttribute(
      "datetime",
      "2026-01-04T12:00:00.000Z",
    );
  });
}
