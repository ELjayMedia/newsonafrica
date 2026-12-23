/**
 * NOA-147: the newsletter's emails. Pure functions so they can be tested and
 * previewed without sending anything.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const BRAND = "NewsOnAfrica";
const PROMISE = "Business, markets and the creative economy: the stories that matter, once a week.";

function layout(bodyHtml: string, footerHtml: string): string {
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px">
<tr><td style="padding:24px 24px 8px;font-size:20px;font-weight:bold">${BRAND}</td></tr>
<tr><td style="padding:8px 24px 24px;font-size:16px;line-height:1.5">${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #e7e5e4;font-size:12px;color:#78716c">${footerHtml}</td></tr>
</table></td></tr></table></body></html>`;
}

export function confirmationEmail(confirmUrl: string): { subject: string; html: string; text: string } {
  const url = escapeHtml(confirmUrl);
  return {
    subject: "Confirm your NewsOnAfrica weekly brief",
    html: layout(
      `<p>Thanks for signing up for the NewsOnAfrica weekly brief.</p>
<p>${escapeHtml(PROMISE)}</p>
<p style="margin:24px 0"><a href="${url}" style="background:#1c1917;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">Confirm my subscription</a></p>
<p>If you didn't sign up, ignore this email and you won't hear from us again.</p>`,
      `This link works for 7 days. You can leave at any time from any newsletter.`,
    ),
    text: `Thanks for signing up for the NewsOnAfrica weekly brief.\n\n${PROMISE}\n\nConfirm your subscription: ${confirmUrl}\n\nIf you didn't sign up, ignore this email and you won't hear from us again.\nThis link works for 7 days.`,
  };
}

export interface DigestStory {
  title: string;
  excerpt: string | null;
  url: string;
  categories: string[];
  isSponsored: boolean;
  publishedAt: string;
}

const BUSINESS = /^(business|markets?|economy|finance|money)$/i;
const CULTURE = /^(culture|entertainment|arts?|music|creative|lifestyle)$/i;

export interface WeeklyDigest {
  headlines: DigestStory[];
  business: DigestStory | null;
  culture: DigestStory | null;
}

/**
 * Picks the week's stories in the structure from docs/newsletter.md section 5:
 * 3 to 5 headlines, then one business and one culture story not already used.
 * Sponsored stories are left out; sponsor slots are added by the editor.
 */
export function pickWeeklyStories(stories: DigestStory[], maxHeadlines = 5): WeeklyDigest {
  const editorial = stories
    .filter((s) => !s.isSponsored)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const hasCategory = (s: DigestStory, re: RegExp) => s.categories.some((c) => re.test(c));

  const business = editorial.find((s) => hasCategory(s, BUSINESS)) ?? null;
  const culture = editorial.find((s) => s !== business && hasCategory(s, CULTURE)) ?? null;
  const headlines = editorial.filter((s) => s !== business && s !== culture).slice(0, maxHeadlines);
  return { headlines, business, culture };
}

function storyHtml(story: DigestStory): string {
  const excerpt = story.excerpt ? `<br><span style="color:#57534e">${escapeHtml(story.excerpt)}</span>` : "";
  return `<p style="margin:0 0 16px"><a href="${escapeHtml(story.url)}" style="color:#1c1917;font-weight:bold">${escapeHtml(story.title)}</a>${excerpt}</p>`;
}

function storyText(story: DigestStory): string {
  return `${story.title}\n${story.url}`;
}

/** {{{RESEND_UNSUBSCRIBE_URL}}} is filled in per reader by Resend when the broadcast is sent. */
export const RESEND_UNSUBSCRIBE_TAG = "{{{RESEND_UNSUBSCRIBE_URL}}}";

export function weeklyDigestEmail(digest: WeeklyDigest, weekLabel: string): { subject: string; html: string; text: string } {
  const sections: string[] = [];
  const textSections: string[] = [];
  if (digest.headlines.length) {
    sections.push(`<h2 style="font-size:18px">This week's stories</h2>${digest.headlines.map(storyHtml).join("")}`);
    textSections.push(`THIS WEEK'S STORIES\n\n${digest.headlines.map(storyText).join("\n\n")}`);
  }
  if (digest.business) {
    sections.push(`<h2 style="font-size:18px">Business and markets</h2>${storyHtml(digest.business)}`);
    textSections.push(`BUSINESS AND MARKETS\n\n${storyText(digest.business)}`);
  }
  if (digest.culture) {
    sections.push(`<h2 style="font-size:18px">Culture and the creative economy</h2>${storyHtml(digest.culture)}`);
    textSections.push(`CULTURE AND THE CREATIVE ECONOMY\n\n${storyText(digest.culture)}`);
  }

  const lead = digest.headlines[0]?.title ?? "Your weekly brief";
  return {
    subject: `${lead} | NewsOnAfrica weekly`,
    html: layout(
      `<p style="color:#78716c;margin-top:0">${escapeHtml(weekLabel)}</p>${sections.join("")}`,
      `You're getting this because you signed up for the NewsOnAfrica weekly brief. <a href="${RESEND_UNSUBSCRIBE_TAG}" style="color:#78716c">Unsubscribe</a>.`,
    ),
    text: `NewsOnAfrica weekly, ${weekLabel}\n\n${textSections.join("\n\n")}\n\nUnsubscribe: ${RESEND_UNSUBSCRIBE_TAG}`,
  };
}
