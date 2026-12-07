import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetThirdPartyAudience, setThirdPartyAudience } from "@/lib/third-party-audience";

const navigation = vi.hoisted(() => ({ pathname: "/zh-TW" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
vi.mock("next/script", () => ({
  default: (props: Record<string, string>) => <script data-testid="google-ads-script" {...props} />,
}));

import { GoogleAdsTag } from "./google-ads-tag";
import {
  GOOGLE_ADS_PAGE_VIEW_SEND_TO,
  GOOGLE_ADS_SCRIPT_URL,
  GOOGLE_ADS_TAG_ID,
  isGoogleAdsTagOrigin,
} from "@/lib/google-ads-tag";

describe("GoogleAdsTag", () => {
  beforeEach(() => {
    setThirdPartyAudience("allowed");
    delete window.dataLayer;
    delete window.gtag;
  });

  afterEach(() => {
    Object.defineProperty(navigator, "doNotTrack", { configurable: true, value: null });
    Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: undefined });
    navigation.pathname = "/zh-TW";
    resetThirdPartyAudience();
    delete window.dataLayer;
    delete window.gtag;
  });

  it("only enables the Google Ads tag on Mokaair HTTPS production origins", () => {
    expect(isGoogleAdsTagOrigin("https://mokaair.com")).toBe(true);
    expect(isGoogleAdsTagOrigin("https://www.mokaair.com/zh-TW")).toBe(true);
    expect(isGoogleAdsTagOrigin("http://mokaair.com")).toBe(false);
    expect(isGoogleAdsTagOrigin("http://127.0.0.1:3000")).toBe(false);
    expect(isGoogleAdsTagOrigin("not-a-url")).toBe(false);
  });

  it("waits while the reader's role is unknown and never loads for an administrator", async () => {
    resetThirdPartyAudience();
    const { queryByTestId } = render(<GoogleAdsTag enabled />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryByTestId("google-ads-script")).toBeNull();

    act(() => setThirdPartyAudience("blocked"));
    act(() => setThirdPartyAudience("allowed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryByTestId("google-ads-script")).toBeNull();
    expect(window.dataLayer).toBeUndefined();
  });

  it("loads gtag.js and queues config plus the page-view conversion once on public pages", async () => {
    const { getByTestId, rerender } = render(<GoogleAdsTag enabled />);
    const script = await waitFor(() => getByTestId("google-ads-script"));
    expect(script.getAttribute("src")).toBe(GOOGLE_ADS_SCRIPT_URL);

    const commands = (window.dataLayer ?? []).map((entry) => Array.from(entry));
    expect(commands.some((entry) => entry[0] === "config" && entry[1] === GOOGLE_ADS_TAG_ID)).toBe(true);
    expect(
      commands.some(
        (entry) =>
          entry[0] === "event" &&
          entry[1] === "conversion" &&
          (entry[2] as { send_to?: string } | undefined)?.send_to === GOOGLE_ADS_PAGE_VIEW_SEND_TO,
      ),
    ).toBe(true);

    const initialLength = window.dataLayer?.length ?? 0;
    rerender(<GoogleAdsTag enabled />);
    expect(window.dataLayer?.length).toBe(initialLength);
  });

  it("does not load when DNT or GPC is enabled", async () => {
    Object.defineProperty(navigator, "doNotTrack", { configurable: true, value: "1" });
    const { queryByTestId, rerender } = render(<GoogleAdsTag enabled />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryByTestId("google-ads-script")).toBeNull();

    Object.defineProperty(navigator, "doNotTrack", { configurable: true, value: null });
    Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true });
    rerender(<GoogleAdsTag enabled={false} />);
    rerender(<GoogleAdsTag enabled />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryByTestId("google-ads-script")).toBeNull();
  });

  it.each([
    "/zh-TW/share/AbCdEfGhIjKlMnOpQrStUv",
    "/zh-TW/trips/550e8400-e29b-41d4-a716-446655440000",
    "/zh-TW/admin/users",
    "/en/login",
  ])("does not load on the private page %s", async (pathname) => {
    navigation.pathname = pathname;
    const { queryByTestId } = render(<GoogleAdsTag enabled />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryByTestId("google-ads-script")).toBeNull();
    expect(window.dataLayer).toBeUndefined();
  });
});
