"use client";

import { useEffect, useRef } from "react";
import { adsbygoogleQueue, useAdsenseDocument } from "./adsense-loader";
import { isAdsensePublisherId, isAdsenseSlotId } from "@/lib/adsense";

/** Reserved before the ad arrives, so filling it shifts nothing below it. */
const RESERVED_HEIGHT = 280;

/** How far below the viewport a lazy unit starts asking for its ad: about one phone screen,
 * so the ad has arrived by the time the reader gets there. */
export const LAZY_ROOT_MARGIN = "0px 0px 800px 0px";

/** If AdSense claims a slot (`data-adsbygoogle-status="done"`) without filling it (for example
 * while a site is awaiting approval or returns 403), fold the box after this grace window so
 * readers never see a permanent blank 280px void. */
export const UNFILLED_FALLBACK_MS = 3500;

/**
 * One in-article unit, labelled and with its box reserved.
 *
 * The server decides whether this renders at all; when advertising is off the article emits
 * no slot and no reserved space, so a reader sees exactly the page they see today. It also
 * renders nothing outside an `AdsenseDocument`: without the tag in the document there is
 * nothing to fill the box. The label
 * may only ever read "廣告" / "Advertisements": the programme policies forbid dressing an ad
 * up as a recommendation.
 *
 * A `lazy` unit waits until it is near the viewport before requesting an ad. An impression
 * nobody scrolls to still counts against the page's viewability, and a lower viewability is
 * a lower bid on every unit, the ones that are seen included. A unit Google leaves unfilled
 * is collapsed by `globals.css` rather than left as an empty box.
 */
export function ArticleAdSlot({ publisherId, slotId, label, cmpEnabled, lazy = false }: {
  publisherId: string;
  slotId: string;
  label: string;
  /** Passed through to the queue: see `adsbygoogleQueue`. */
  cmpEnabled: boolean;
  lazy?: boolean;
}) {
  const ref = useRef<HTMLModElement>(null);
  const tagLoaded = useAdsenseDocument();
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let attrObserver: MutationObserver | undefined;
    const scheduleCollapse = () => {
      if (fallbackTimer !== undefined) return;
      fallbackTimer = setTimeout(() => {
        if (element.getAttribute("data-ad-status") !== "filled") {
          element.setAttribute("data-ad-status", "unfilled");
        }
      }, UNFILLED_FALLBACK_MS);
    };
    const watchClaim = () => {
      if (element.getAttribute("data-adsbygoogle-status") === "done") {
        if (!element.getAttribute("data-ad-status")) scheduleCollapse();
        return;
      }
      if (typeof MutationObserver === "undefined") return;
      attrObserver = new MutationObserver(() => {
        if (element.getAttribute("data-ad-status") === "filled") {
          if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
          attrObserver?.disconnect();
          return;
        }
        if (element.getAttribute("data-adsbygoogle-status") === "done") {
          scheduleCollapse();
        }
      });
      attrObserver.observe(element, {
        attributes: true,
        attributeFilter: ["data-adsbygoogle-status", "data-ad-status"],
      });
    };
    const request = () => {
      // React StrictMode runs this effect twice in development, and a second push for the same
      // <ins> is the "already have ads in this tag" error. The tag stamps this attribute on the
      // element it has claimed, which is the only reliable way to tell.
      if (element.getAttribute("data-adsbygoogle-status")) {
        watchClaim();
        return;
      }
      watchClaim();
      try {
        adsbygoogleQueue(cmpEnabled).push({});
      } catch {
        // A blocked or failed tag must never take the article down with it.
      }
    };
    let observer: IntersectionObserver | undefined;
    if (!lazy || typeof IntersectionObserver === "undefined") {
      request();
    } else {
      observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer?.disconnect();
        request();
      }, { rootMargin: LAZY_ROOT_MARGIN });
      observer.observe(element);
    }
    return () => {
      observer?.disconnect();
      attrObserver?.disconnect();
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
    };
  }, [cmpEnabled, lazy]);
  if (!tagLoaded || !isAdsensePublisherId(publisherId) || !isAdsenseSlotId(slotId)) return null;
  return (
    <aside
      aria-label={label}
      className="article-ad-slot my-6 rounded-2xl border border-[var(--line)]/80 bg-[var(--paper)]/55 px-3 py-3 sm:px-4"
    >
      <p className="mb-2 text-[length:var(--text-xs)] font-semibold uppercase tracking-wider text-[var(--muted)]">
        {label}
      </p>
      <div style={{ minHeight: RESERVED_HEIGHT }} className="overflow-hidden">
        <ins
          ref={ref}
          className="adsbygoogle"
          style={{ display: "block", minHeight: RESERVED_HEIGHT }}
          data-ad-client={publisherId}
          data-ad-slot={slotId}
          data-ad-format="fluid"
          data-ad-layout="in-article"
        />
      </div>
    </aside>
  );
}
