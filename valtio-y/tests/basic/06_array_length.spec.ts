import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createYjsProxy } from "../../src/index";

const waitMicrotask = () => Promise.resolve();

describe("array length manipulation", () => {
  it("clear array using splice", async () => {
    const doc = new Y.Doc();
    const { proxy: p, bootstrap } = createYjsProxy<string[]>(doc, {
      getRoot: (d) => d.getArray("root"),
    });
    const a = doc.getArray<string>("root");

    bootstrap(["a", "b", "c"]);
    await waitMicrotask();

    p.splice(0);
    await waitMicrotask();

    expect(a.toJSON()).toEqual([]);
    expect(p).toEqual([]);

    p.push("b");
    await waitMicrotask();

    expect(a.toJSON()).toEqual(["b"]);
    expect(p).toEqual(["b"]);
  });

  it("shrink array using splice", async () => {
    const doc = new Y.Doc();
    const { proxy: p, bootstrap } = createYjsProxy<string[]>(doc, {
      getRoot: (d) => d.getArray("root"),
    });
    const a = doc.getArray<string>("root");

    bootstrap(["a", "b", "c"]);
    await waitMicrotask();

    p.splice(2);
    await waitMicrotask();

    expect(a.toJSON()).toEqual(["a", "b"]);
    expect(p).toEqual(["a", "b"]);

    p.push("c");
    await waitMicrotask();

    expect(a.toJSON()).toEqual(["a", "b", "c"]);
    expect(p).toEqual(["a", "b", "c"]);
  });

  it("shortens and clears the array through length", async () => {
    const doc = new Y.Doc();
    const { proxy: p, bootstrap } = createYjsProxy<string[]>(doc, {
      getRoot: (d) => d.getArray("root"),
    });
    const a = doc.getArray<string>("root");
    bootstrap(["a", "b", "c"]);

    p.length = 2;
    await waitMicrotask();
    expect(a.toJSON()).toEqual(["a", "b"]);
    expect(p).toEqual(["a", "b"]);

    p.length = 0;
    p.push("d");
    await waitMicrotask();
    expect(a.toJSON()).toEqual(["d"]);
    expect(p).toEqual(["d"]);
  });

  it("adds no items when the length is increased", async () => {
    // A Y.Array has no empty places. See docs/architecture/limitations.md.
    const doc = new Y.Doc();
    const { proxy: p, bootstrap } = createYjsProxy<string[]>(doc, {
      getRoot: (d) => d.getArray("root"),
    });
    bootstrap(["a"]);

    p.length = 3;
    await waitMicrotask();
    expect(doc.getArray("root").toJSON()).toEqual(["a"]);
    expect(p).toEqual(["a"]);
  });
});
