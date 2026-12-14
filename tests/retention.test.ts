import { describe, expect, it } from "vitest";

import { selectPruned } from "../src/retention.js";

const e = (name: string, committedAt: number) => ({ name, committedAt });

describe("selectPruned", () => {
  it("keeps nothing to prune when keep is 0", () =>
    expect(selectPruned([e("pr-1", 1), e("pr-2", 2)], "pr-2", 0)).toEqual([]));

  it("prunes oldest beyond keep", () =>
    expect(selectPruned([e("pr-1", 10), e("pr-2", 20), e("pr-3", 30)], "pr-3", 2)).toEqual([
      "pr-1",
    ]));

  it("treats current as newest regardless of time", () =>
    expect(selectPruned([e("pr-1", 0), e("pr-2", 20), e("pr-3", 30)], "pr-1", 2)).toEqual([
      "pr-2",
    ]));

  it("breaks time ties by name ascending", () =>
    expect(selectPruned([e("pr-5", 10), e("pr-4", 10), e("pr-9", 99)], "pr-9", 2)).toEqual([
      "pr-5",
    ]));

  it("ignores names that are not pr-N", () =>
    expect(
      selectPruned([e("main", 1), e("pr-x", 1), e("pr-1", 1), e("pr-2", 2)], "pr-2", 1),
    ).toEqual(["pr-1"]));

  it("counts current toward keep when it is absent from entries", () =>
    expect(selectPruned([e("pr-1", 10), e("pr-2", 20)], "pr-3", 2)).toEqual(["pr-1"]));

  it("ignores names that only look like pr-N", () =>
    expect(
      selectPruned([e("pr-01x", 1), e("xpr-1", 1), e("pr-1", 5), e("pr-2", 6)], "pr-2", 1),
    ).toEqual(["pr-1"]));
});
