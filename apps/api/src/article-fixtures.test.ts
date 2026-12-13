import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractReadableSnapshot } from "./extraction";

// Representative publisher markup. Every extraction change runs against these pages.
type Case = {
  file: string;
  url: string;
  keeps: string[];
  drops: string[];
  images: string[];
  preview?: boolean;
};

const cases: Case[] = [
  {
    file: "news-lazy-photos.html",
    url: "https://ledger.example/city/ferries",
    keeps: [
      "The harbor authority will run ferries until two in the morning",
      "The evening ferry leaves the north pier.",
      "The late route adds a stop at the island terminal.",
      'width="900" height="600"',
      "Board members will review ridership",
    ],
    drops: [
      "Advertisement",
      "Continue reading the main story",
      "Sign up for our newsletter",
      "The Morning Brief",
      "Bridge repairs begin",
      "By Ana Ruiz",
      "Published Dec. 1",
      "<h1",
      "banner.jpg",
      "pixel.gif",
      "placeholder.png",
    ],
    images: [
      "https://images.ledger.example/ferry-1200.webp",
      "https://images.ledger.example/route-map-900.jpg",
    ],
  },
  {
    file: "paywall-teaser.html",
    url: "https://ledger.example/city/water",
    keeps: ["The city spends more on fixing old pipes"],
    drops: ["Subscribe to continue reading", "Already a subscriber", "By Mia Chen"],
    images: [],
    preview: true,
  },
  {
    file: "newsletter-footnotes.html",
    url: "https://tidetable.example/p/tide-table",
    keeps: [
      "never exactly right.",
      "<sup>",
      "Sign up for the newsletter, the poster on the pier said",
      "computed a year in advance from harmonic constants",
      "raises the sea surface by about a centimeter",
    ],
    drops: ["Thanks for reading The Tide Table", "Type your email", ">Share<", "12 comments"],
    images: [],
  },
  {
    file: "magazine-related.html",
    url: "https://review.example/ferry-captains",
    keeps: [
      "Watch the way they bring a boat into the slip",
      "Three of the oldest captains on the bay.",
      "<table>",
      "61,000",
      "The water is never the same twice",
      "Their pensions can wait a little longer",
    ],
    drops: [
      "The harbor pilots who guide the giants",
      "The last lighthouse keepers",
      "Most popular",
      "The coast in winter",
      "jo-lane.jpg",
      "By Jo Lane",
    ],
    images: ["https://cdn.review.example/captains-1600.jpg"],
  },
  {
    file: "sports-recap.html",
    url: "https://scoreline.example/recap/harbor-northport",
    keeps: [
      "Harbor City trailed by two goals",
      "<table>",
      "Harbor City</td>",
      "The two teams meet again next Saturday",
      'width="1280" height="720"',
    ],
    drops: [
      "Listen to this article",
      "Alvarez scores the overtime winner",
      "Updated Dec. 7",
      "Most popular",
      "Trade rumors",
      "blank.gif",
    ],
    images: ["https://cdn.scoreline.example/photos/rally-1280.jpg"],
  },
  {
    file: "markets-brief.html",
    url: "https://wire.example/markets/shipping-rates",
    keeps: [
      "Updated rates take effect Monday.",
      "Container rates on the coastal routes fell",
      "Weekly container rates since June.",
      "Subscribers to the port's priority program received berths first",
      "surcharges could return",
    ],
    drops: ["Gift this article", "Listen 4 min", "Sponsored"],
    images: ["https://charts.wire.example/rates@2x.png"],
  },
];

function read(file: string) {
  return readFileSync(new URL(`./fixtures/articles/${file}`, import.meta.url), "utf8");
}

describe("extraction regression library", () => {
  it.each(cases)("$file", ({ file, url, keeps, drops, images, preview = false }) => {
    const snapshot = extractReadableSnapshot({ documentHtml: read(file), baseUrl: url });
    for (const text of keeps) expect(snapshot.contentHtml, `keeps ${text}`).toContain(text);
    for (const text of drops) expect(snapshot.contentHtml, `drops ${text}`).not.toContain(text);
    expect([...snapshot.contentHtml.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1])).toEqual(
      images,
    );
    expect(snapshot.preview).toBe(preview);
  });
});
