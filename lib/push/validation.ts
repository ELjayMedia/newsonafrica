import { z } from "zod";

import { isAllowedPushEndpoint } from "@/lib/push/endpoints";

export { isAllowedPushEndpoint };

/** A browser PushSubscription as sent by the client (subscription.toJSON()). */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((value) => value.startsWith("https://"), "Push endpoint must use https")
    .refine(isAllowedPushEndpoint, "Push endpoint must be a known browser push service"),
  keys: z.object({
    p256dh: z.string().min(20).max(200),
    auth: z.string().min(8).max(100),
  }),
  editionCode: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
});
