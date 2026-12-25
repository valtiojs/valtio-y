import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { matchItems } from "./match-items";

const match = (from: string, to: string) => matchItems([...from], [...to]);

describe("matchItems", () => {
  it("pairs items around an insert and a removal", () => {
    expect(match("abcd", "abXcd")).toEqual([0, 1, 3, 4]);
    expect(match("abcd", "acd")).toEqual([0, -1, 1, 2]);
    expect(match("abcd", "bcd")).toEqual([-1, 0, 1, 2]);
    expect(match("abcd", "Xabcd")).toEqual([1, 2, 3, 4]);
  });

  it("leaves only the moved item unpaired", () => {
    expect(match("abcd", "bcda")).toEqual([-1, 0, 1, 2]);
    expect(match("abcd", "dabc")).toEqual([1, 2, 3, -1]);
  });

  it("handles changes in several places", () => {
    expect(match("abcdef", "aXcdYf")).toEqual([0, -1, 2, 3, -1, 5]);
  });

  it("pairs equal values in order", () => {
    expect(match("aab", "aaab")).toEqual([0, 1, 3]);
    expect(match("baa", "a")).toEqual([-1, -1, 0]);
  });

  it("handles empty lists", () => {
    expect(match("", "ab")).toEqual([]);
    expect(match("ab", "")).toEqual([-1, -1]);
  });

  it("always describes how to turn one list into the other", () => {
    const list = fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 12 });
    fc.assert(
      fc.property(list, list, (from, to) => {
        const partners = matchItems(from, to);
        const paired = partners.filter((index) => index !== -1);

        // Pairs hold equal items and never cross.
        partners.forEach((partner, index) => {
          if (partner !== -1) expect(to[partner]).toBe(from[index]);
        });
        expect(paired).toEqual([...new Set(paired)].sort((a, b) => a - b));
      }),
    );
  });

  it("pairs as many items as possible when every item is unique", () => {
    const shuffled = fc.shuffledSubarray([0, 1, 2, 3, 4, 5, 6]);
    fc.assert(
      fc.property(shuffled, shuffled, (from, to) => {
        const paired = matchItems(from, to).filter((index) => index !== -1);
        expect(paired).toHaveLength(longestCommonSubsequence(from, to));
      }),
    );
  });
});

function longestCommonSubsequence(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const [restA, restB] = [a.slice(1), b.slice(1)];
  if (a[0] === b[0]) return 1 + longestCommonSubsequence(restA, restB);
  return Math.max(
    longestCommonSubsequence(restA, b),
    longestCommonSubsequence(a, restB),
  );
}
