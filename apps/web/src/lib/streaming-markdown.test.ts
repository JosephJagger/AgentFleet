import { expect, it } from "vitest";
import { streamingParts } from "./streaming-markdown";

it("keeps committed prose stable across deltas and leaves ambiguous blocks intact", () => {
  const prose = "普通段落 **重点** ".repeat(32) + "\n\n";
  expect(streamingParts(prose + "尾")).toEqual([prose, "尾"]);
  expect(streamingParts(prose + "尾部")).toEqual([prose, "尾部"]);
  for (const marker of ["- ", "1. ", "    ", "> ", "~~~js\n", "<pre>\n"]) {
    const tail = marker + prose + "继续";
    expect(streamingParts(prose + tail)).toEqual([prose, tail]);
  }
  const reference = "[说明][r]" + prose + "[r]: https://example.com";
  expect(streamingParts(reference)).toEqual([reference]);
});
