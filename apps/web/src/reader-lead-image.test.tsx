// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReaderDocument } from "./Reader";

afterEach(cleanup);

function renderReader(contentHtml: string, imageUrl: string) {
  return render(
    <ReaderDocument
      contentHtml={contentHtml}
      extractionStatus="complete"
      header={<span>Reader</span>}
      imageUrl={imageUrl}
      sourceUrl="https://publisher.example/story"
      title="Article title"
    />,
  );
}

describe("reader lead image", () => {
  it("renders standard lead metadata instead of promoting a body avatar", () => {
    const reader = renderReader(
      '<p><img src="https://publisher.example/author.jpg" alt="Author"></p><p>Story.</p>',
      "https://publisher.example/video-poster.jpg",
    );

    expect(reader.container.querySelector(".reader-lead-image img"))
      .toHaveAttribute("src", "https://publisher.example/video-poster.jpg");
    expect(reader.container.querySelector('.reader-content img[alt="Author"]'))
      .toBeInTheDocument();
  });

  it("does not duplicate a lead image already retained in article content", () => {
    const imageUrl = "https://publisher.example/lead.jpg";
    const reader = renderReader(`<figure><img src="${imageUrl}" alt="Lead"></figure>`, imageUrl);

    expect(reader.container.querySelector(".reader-lead-image")).not.toBeInTheDocument();
    expect(reader.container.querySelectorAll(`img[src="${imageUrl}"]`)).toHaveLength(1);
  });

  it("ignores delivery parameters when matching a retained lead image", () => {
    const reader = renderReader(
      '<figure><img src="https://publisher.example/lead.jpg?width=1200" alt="Lead"></figure>',
      "https://publisher.example/lead.jpg?width=3000",
    );

    expect(reader.container.querySelector(".reader-lead-image")).not.toBeInTheDocument();
  });

  it("does not duplicate another rendition of the retained lead image", () => {
    const reader = renderReader(
      '<figure><img src="https://static01.nyt.com/images/2026/08/27/multimedia/00dc-trump-econ-bhwg/00dc-trump-econ-bhwg-articleLarge.jpg?quality=75" alt="Lead"></figure>',
      "https://static01.nyt.com/images/2026/08/27/multimedia/00dc-trump-econ-bhwg/00dc-trump-econ-bhwg-facebookJumbo.jpg",
    );

    expect(reader.container.querySelector(".reader-lead-image")).not.toBeInTheDocument();
    expect(reader.container.querySelectorAll("img")).toHaveLength(1);
  });

  it("keeps distinct images from the same article", () => {
    const reader = renderReader(
      '<figure><img src="https://publisher.example/images/story-photo-02-articleLarge.jpg" alt="Body"></figure>',
      "https://publisher.example/images/story-photo-01-facebookJumbo.jpg",
    );

    expect(reader.container.querySelector(".reader-lead-image img"))
      .toHaveAttribute(
        "src",
        "https://publisher.example/images/story-photo-01-facebookJumbo.jpg",
      );
    expect(reader.container.querySelectorAll("img")).toHaveLength(2);
  });
});
