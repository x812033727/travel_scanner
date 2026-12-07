"use client";

import { usePathname } from "next/navigation";
import Script from "next/script";
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  GOOGLE_ADS_PAGE_VIEW_SEND_TO,
  GOOGLE_ADS_SCRIPT_URL,
  GOOGLE_ADS_TAG_ID,
} from "@/lib/google-ads-tag";
import { isPrivateRoute } from "@/lib/private-routes";
import { useThirdPartyAudience } from "@/lib/third-party-audience";

function privacyOptOut(): boolean {
  return navigator.doNotTrack === "1"
    || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

function subscribeToPrivacySignals() {
  // DNT and GPC are fixed browser preferences for the lifetime of this page.
  return () => undefined;
}

function bootstrapGoogleAdsGtag() {
  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== "function") {
    // Google's gtag.js queue expects Arguments objects pushed into window.dataLayer.
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer?.push(arguments as unknown as unknown[]);
    };
    window.gtag("js", new Date());
  }
  window.gtag("config", GOOGLE_ADS_TAG_ID);
  window.gtag("event", "conversion", { send_to: GOOGLE_ADS_PAGE_VIEW_SEND_TO });
}

export function GoogleAdsTag({ enabled }: { enabled: boolean }) {
  const pathname = usePathname();
  const audience = useThirdPartyAudience();
  const initialized = useRef(false);
  const mayLoad = useSyncExternalStore(
    subscribeToPrivacySignals,
    () => enabled && !privacyOptOut(),
    () => false,
  );

  // Never on a private page: a share link's token or a trip is readable by any script in the
  // document. `PrivateRouteIsolation` covers arriving there after the script already ran.
  // Never for an administrator, on any page (`lib/third-party-audience.ts`).
  const active = mayLoad && !isPrivateRoute(pathname) && audience === "allowed";

  useEffect(() => {
    if (!active || initialized.current) return;
    initialized.current = true;
    bootstrapGoogleAdsGtag();
  }, [active]);

  if (!active) return null;

  return (
    <Script
      id="google-ads-gtag"
      src={GOOGLE_ADS_SCRIPT_URL}
      strategy="afterInteractive"
    />
  );
}
