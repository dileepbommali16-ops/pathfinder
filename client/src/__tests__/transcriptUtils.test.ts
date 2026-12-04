import { describe, expect, it } from "vitest";
import { dedupeLiveTranscript } from "../agent/transcriptUtils";

describe("dedupeLiveTranscript", () => {
  it("removes repeated sentences while preserving punctuation and trailing whitespace", () => {
    expect(
      dedupeLiveTranscript(
        "This is a repeated sentence! This is a repeated sentence!  "
      )
    ).toBe("This is a repeated sentence! ");
  });

  it("handles punctuation runs and a final sentence without punctuation", () => {
    expect(
      dedupeLiveTranscript(
        "First complete sentence... First complete sentence... Final thought"
      )
    ).toBe("First complete sentence... Final thought");
  });

  it("keeps a transcript with no sentence punctuation and trims leading whitespace", () => {
    expect(
      dedupeLiveTranscript("   A transcript without terminal punctuation   ")
    ).toBe("A transcript without terminal punctuation ");
  });
});
