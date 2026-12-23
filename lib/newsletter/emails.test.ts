import { describe, expect, it } from "vitest";

import {
  confirmationEmail,
  pickWeeklyStories,
  RESEND_UNSUBSCRIBE_TAG,
  weeklyDigestEmail,
  type DigestStory,
} from "@/lib/newsletter/emails";

function story(title: string, categories: string[], publishedAt: string, isSponsored = false): DigestStory {
  return { title, excerpt: null, url: `https://noa.test/${title}`, categories, isSponsored, publishedAt };
}

describe("confirmationEmail", () => {
  it("links to the confirm page and escapes the URL", () => {
    const email = confirmationEmail('https://noa.test/newsletter/confirm?token=a"b');
    expect(email.html).toContain("token=a&quot;b");
    expect(email.text).toContain('token=a"b');
  });
});

describe("pickWeeklyStories", () => {
  const stories = [
    story("Sponsored", ["business"], "2026-12-22T10:00:00Z", true),
    story("Markets rally", ["Business"], "2026-12-21T10:00:00Z"),
    story("Gospel festival", ["Culture"], "2026-12-20T10:00:00Z"),
    story("Election", ["Politics"], "2026-12-23T10:00:00Z"),
    story("Floods", ["News"], "2026-12-19T10:00:00Z"),
  ];

  it("leaves out sponsored stories and uses each story once", () => {
    const digest = pickWeeklyStories(stories);
    expect(digest.business?.title).toBe("Markets rally");
    expect(digest.culture?.title).toBe("Gospel festival");
    expect(digest.headlines.map((s) => s.title)).toEqual(["Election", "Floods"]);
  });

  it("caps the headlines", () => {
    const many = Array.from({ length: 9 }, (_, i) => story(`S${i}`, ["News"], `2026-12-1${i}T10:00:00Z`));
    expect(pickWeeklyStories(many, 5).headlines).toHaveLength(5);
  });
});

describe("weeklyDigestEmail", () => {
  it("has the stories, escapes titles and carries Resend's unsubscribe link", () => {
    const email = weeklyDigestEmail(
      { headlines: [story("A <b>bold</b> claim", [], "2026-12-23T10:00:00Z")], business: null, culture: null },
      "Week of 23 December 2026",
    );
    expect(email.html).toContain("A &lt;b&gt;bold&lt;/b&gt; claim");
    expect(email.html).toContain(RESEND_UNSUBSCRIBE_TAG);
    expect(email.text).toContain(RESEND_UNSUBSCRIBE_TAG);
    expect(email.subject).toContain("NewsOnAfrica weekly");
  });
});
