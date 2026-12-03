/**
 * Trade-flow redesign, step 8e: the privacy policy splits into its 14 sections, the FAQ search and accordion, the
 * feedback email, and the Privacy page's section index.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { BLOCKS } from "@/src/features/help/privacyContent";
import { FAQ, faqMatches, feedbackMailto, policySections } from "@/src/features/help/helpModel";
import { TradeSupport } from "@/src/features/help/TradeSupport";
import { TradePrivacy } from "@/src/features/help/TradePrivacy";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));

describe("help model", () => {
  test("the policy's 14 numbered sections, after the dates", () => {
    const secs = policySections(BLOCKS);
    expect(secs[0].title).toBe("Overview");
    expect(secs.slice(1).map((s) => s.title)).toHaveLength(14);
    expect(secs[1].title).toBe("1. Who we are");
    expect(secs[14].title).toBe("14. Contact");
  });

  test("FAQ search, and covers don't expire", () => {
    expect(faqMatches("")).toHaveLength(FAQ.length);
    expect(faqMatches("COST")).toEqual([2]);
    expect(FAQ[3][1]).toContain("don't expire");
  });

  test("feedback opens an email with the text", () => {
    expect(feedbackMailto("  Faster valuations please ")).toBe("mailto:dave@fourbuy.co.za?subject=TradeAPP%20feedback&body=Faster%20valuations%20please");
  });
});

describe("support (3b)", () => {
  test("the first answer is open; another opens on tap; search narrows", async () => {
    await render(<TradeSupport />);
    expect(screen.getByTestId("faq-answer-0")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("faq-2"));
    expect(screen.getByTestId("faq-answer-2")).toBeTruthy();
    expect(screen.queryByTestId("faq-answer-0")).toBeNull();
    await fireEvent.changeText(screen.getByTestId("support-search"), "blind");
    expect(screen.queryByTestId("faq-2")).toBeNull();
    expect(screen.getByTestId("faq-0")).toBeTruthy();
  });
});

describe("privacy (3c)", () => {
  test("the index switches the section shown", async () => {
    await render(<TradePrivacy />);
    await fireEvent.press(screen.getByTestId("privacy-sec-8"));
    expect(screen.getByTestId("privacy-section-title").props.children).toBe("8. Your rights under POPIA");
  });
});
