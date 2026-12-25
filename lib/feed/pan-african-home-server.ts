/** Server wiring for the pan-African homepage (NOA-179); logic lives in pan-african-home.ts. */
import "server-only";

import { PUBLIC_COUNTRY_CODES } from "@/lib/countries";
import { getFrontPagePicks, leadWith } from "@/lib/dal/home";
import { initialFeedState, loadFeedPage } from "@/lib/feed/load";
import {
  loadPanAfricanHome,
  PAN_AFRICAN_POST_COUNT,
  type PanAfricanHome,
} from "@/lib/feed/pan-african-home";

const AFRICA_SCOPE = { kind: "africa" } as const;

export function getPanAfricanHome(): Promise<PanAfricanHome> {
  return loadPanAfricanHome({
    loadLatest: () =>
      loadFeedPage(AFRICA_SCOPE, initialFeedState(AFRICA_SCOPE), PAN_AFRICAN_POST_COUNT),
    loadPicks: () => getFrontPagePicks(PUBLIC_COUNTRY_CODES),
    leadWith,
  });
}
