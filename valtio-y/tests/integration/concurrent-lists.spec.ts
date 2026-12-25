/**
 * Lists that several users change at the same time.
 *
 * A list change must reach the document as what it is: removing one item is one removal, not a
 * rewrite of everything behind it. Otherwise users overwrite each other's work or double items.
 */

import { describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";
import * as Y from "yjs";
import { createYjsProxy } from "../../src/index";
import { waitMicrotask } from "../helpers/test-helpers";

type Item = { id: string; note?: string };
type State = { list: Item[]; selected?: Item };

/** "abc" stands for a list of three items with the ids a, b and c. */
const items = (ids: string): Item[] => [...ids].map((id) => ({ id }));
const ids = (list: readonly Item[]) => list.map((item) => item.id).join("");

/** Users with the same list, whose changes only reach the others when `sync` is called. */
function createUsers(count: number, start: Item[]) {
  const users = Array.from({ length: count }, (_, index) => {
    const doc = new Y.Doc();
    doc.clientID = index + 1;
    const getRoot = (d: Y.Doc) => d.getMap("root");
    const { proxy, bootstrap } = createYjsProxy<State>(doc, { getRoot });
    const yList = () => getRoot(doc).get("list") as Y.Array<Y.Map<unknown>>;
    return { doc, state: proxy, bootstrap, yList };
  });
  const sync = () => {
    for (const from of users) {
      for (const to of users) {
        const missing = Y.encodeStateVector(to.doc);
        if (from !== to) {
          Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, missing));
        }
      }
    }
  };
  users[0]!.bootstrap({ list: start });
  sync();
  return { users, sync };
}

function createPair(start: string) {
  const { users, sync } = createUsers(2, items(start));
  const syncAll = async () => {
    await waitMicrotask();
    sync();
    for (const { state, yList } of users) {
      expect(state.list).toEqual(yList().toJSON());
    }
    expect(users[0]!.state.list).toEqual(users[1]!.state.list);
    return ids(users[0]!.state.list);
  };
  return { alice: users[0]!, bob: users[1]!, sync, syncAll };
}

describe("Two users change one list", () => {
  it("removing an item keeps what others do to the items behind it", async () => {
    const { alice, bob, syncAll } = createPair("abcd");
    alice.state.list.shift();
    bob.state.list[2]!.note = "from Bob";

    expect(await syncAll()).toBe("bcd");
    expect(alice.state.list[1]).toEqual({ id: "c", note: "from Bob" });
  });

  it("inserting an item keeps what others do to the items behind it", async () => {
    const { alice, bob, syncAll } = createPair("abcd");
    alice.state.list.unshift({ id: "x" });
    bob.state.list[2]!.note = "from Bob";

    expect(await syncAll()).toBe("xabcd");
    expect(alice.state.list[3]).toEqual({ id: "c", note: "from Bob" });
  });

  it("removing the same item removes it once", async () => {
    const { alice, bob, syncAll } = createPair("abcd");
    alice.state.list.shift();
    bob.state.list.shift();

    expect(await syncAll()).toBe("bcd");
  });

  it("removing different items removes both", async () => {
    const { alice, bob, syncAll } = createPair("abcd");
    alice.state.list.splice(0, 1);
    bob.state.list.splice(1, 1);

    expect(await syncAll()).toBe("cd");
  });

  it("inserting at the same place keeps both items and doubles none", async () => {
    const { alice, bob, syncAll } = createPair("abcd");
    alice.state.list.unshift({ id: "x" });
    bob.state.list.unshift({ id: "y" });

    expect(["xyabcd", "yxabcd"]).toContain(await syncAll());
  });

  it("moving an item keeps what others do to the rest", async () => {
    const { alice, bob, syncAll } = createPair("abcd");
    const [moved] = alice.state.list.splice(0, 1);
    alice.state.list.push(moved!);
    bob.state.list[2]!.note = "from Bob";

    expect(await syncAll()).toBe("bcda");
    expect(alice.state.list[1]).toEqual({ id: "c", note: "from Bob" });
  });
});

describe("A change from another user arrives before the local one is written", () => {
  it("keeps an item that was added", async () => {
    const { alice, bob, sync, syncAll } = createPair("abc");
    bob.state.list.unshift({ id: "x" });
    await waitMicrotask();
    alice.state.list.shift();
    sync();

    expect(await syncAll()).toBe("xbc");
  });

  it("does not bring back an item that was removed", async () => {
    const { alice, bob, sync, syncAll } = createPair("abc");
    bob.state.list.splice(1, 1);
    await waitMicrotask();
    alice.state.list.shift();
    sync();

    expect(await syncAll()).toBe("c");
  });

  it("keeps an item that the local list did not know yet", async () => {
    const { alice, bob, syncAll } = createPair("cab");
    alice.yList().observe((_, { origin }) => {
      // This runs before the new item is in Alice's state.
      if (origin === "bob") {
        alice.state.list.sort((a, b) => a.id.localeCompare(b.id));
      }
    });
    bob.state.list.push({ id: "x" });
    await waitMicrotask();
    Y.applyUpdate(alice.doc, Y.encodeStateAsUpdate(bob.doc), "bob");

    expect([..."abcx"]).toEqual([...(await syncAll())].sort());
    expect(ids(alice.state.list).replace("x", "")).toBe("abc");
  });

  it("applies an insert that equals its neighbour", () => {
    const doc = new Y.Doc();
    const { proxy, bootstrap } = createYjsProxy<{ list: number[] }>(doc, {
      getRoot: (d) => d.getMap("root"),
    });
    bootstrap({ list: [1, 0, 2] });
    (doc.getMap("root").get("list") as Y.Array<number>).insert(1, [0]);

    expect(proxy.list).toEqual([1, 0, 0, 2]);
  });
});

describe("Items stay connected", () => {
  it("keeps the identity of items whose index changes", async () => {
    const { alice } = createPair("abc");
    const b = alice.state.list[1]!;
    const yB = alice.yList().get(1);

    alice.state.list.unshift({ id: "x" });
    await waitMicrotask();
    expect(alice.state.list[2]).toBe(b);
    expect(alice.yList().get(2)).toBe(yB);

    alice.state.list.splice(0, 2);
    await waitMicrotask();
    expect(alice.state.list[0]).toBe(b);

    b.note = "still connected";
    await waitMicrotask();
    expect(yB.get("note")).toBe("still connected");
  });

  it("sends only the change, not the items behind it", async () => {
    const { alice } = createPair("abcdefghijklmnopqrstuvwxyz".repeat(4));
    const sent: number[] = [];
    alice.doc.on("update", (update: Uint8Array) => sent.push(update.length));

    alice.state.list.shift();
    await waitMicrotask();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeLessThan(50);
  });

  it("keeps the original connected when it is copied to another place", async () => {
    const { alice } = createPair("ab");
    const original = alice.state.list[0]!;

    alice.state.selected = original;
    alice.state.list.push(original);
    await waitMicrotask();
    original.note = "changed";
    await waitMicrotask();

    expect(alice.yList().toJSON()).toEqual([
      { id: "a", note: "changed" },
      { id: "b" },
      { id: "a" },
    ]);
    expect(alice.state.list).toEqual(alice.yList().toJSON());
    expect(alice.state.selected).toEqual({ id: "a" });
  });

  it("keeps the content of an item that is edited while it is in no list", async () => {
    const { alice } = createPair("ab");
    const list = alice.state.list as (Item & { tags: string[] })[];
    list.push({ id: "c", tags: [] });
    await waitMicrotask();

    const [item] = list.splice(2, 1);
    await waitMicrotask();
    item!.tags.push("one");
    await waitMicrotask();
    list.unshift(item!);
    await waitMicrotask();

    expect(alice.yList().toJSON()).toEqual([
      { id: "c", tags: ["one"] },
      { id: "a" },
      { id: "b" },
    ]);
  });
});

describe("An insert with an invalid item", () => {
  const invalid = { id: undefined } as unknown as Item;

  it("leaves the list as it was", async () => {
    const { alice, syncAll } = createPair("abc");

    const insert = () => alice.state.list.splice(1, 0, { id: "x" }, invalid);
    expect(insert).toThrow();
    expect(ids(alice.state.list)).toBe("abc");
    expect(await syncAll()).toBe("abc");
  });

  it("doubles no item when it also replaces some", async () => {
    const { alice, syncAll } = createPair("abcd");

    const replace = () =>
      alice.state.list.splice(0, 2, { id: "x" }, invalid, { id: "y" });
    expect(replace).toThrow();
    expect(await syncAll()).toBe("xbcd");
  });

  it("keeps the other changes of the same tick", async () => {
    const { alice, syncAll } = createPair("abc");
    alice.state.list.shift();
    alice.state.list.push({ id: "d" });

    expect(() => alice.state.list.unshift(invalid)).toThrow();
    expect(await syncAll()).toBe("bcd");
  });

  it("rejects an item that would contain itself", async () => {
    const { alice, syncAll } = createPair("ab");
    const list = alice.state.list as (Item & { children?: Item[] })[];
    list[0]!.children = [];
    await waitMicrotask();
    const [a, b] = list;

    b!.note = "same tick";
    expect(() => a!.children!.push(a!)).toThrow();
    a!.children!.push(b!);
    await syncAll();

    expect(alice.yList().toJSON()).toEqual([
      { id: "a", children: [{ id: "b", note: "same tick" }] },
      { id: "b", note: "same tick" },
    ]);
  });
});

describe("Any sequence of changes", () => {
  const position = fc.nat({ max: 20 });
  const change = <Kind extends string>(...kinds: Kind[]) =>
    fc.record({
      kind: fc.constantFrom(...kinds),
      from: position,
      to: position,
      count: fc.integer({ min: 1, max: 3 }),
    });
  const simpleChanges = change("push", "unshift", "splice", "remove", "set");
  const anyChange = fc.oneof(
    simpleChanges,
    change("move", "swap", "reverse", "sort", "copy", "shorten"),
  );
  type Change = { kind: string; from: number; to: number; count: number };

  /** Does the same change to any list, so that a plain array can show what is expected. */
  function applyChange(list: Item[], c: Change, name: string) {
    const added = Array.from({ length: c.count }, (_, index) => ({
      id: `${name}${index}`,
    }));
    const from = c.from % (list.length || 1);
    const to = c.to % (list.length || 1);
    if (c.kind === "push") list.push(...added);
    else if (c.kind === "unshift") list.unshift(...added);
    else if (c.kind === "splice") list.splice(from, c.to % 3, ...added);
    else if (list.length === 0) return;
    else if (c.kind === "remove") list.splice(from, c.count);
    else if (c.kind === "set") list[from] = added[0]!;
    else if (c.kind === "move") list.splice(to, 0, ...list.splice(from, 1));
    else if (c.kind === "swap") {
      const item = list[from]!;
      list[from] = list[to]!;
      list[to] = item;
    } else if (c.kind === "reverse") list.reverse();
    else if (c.kind === "sort") {
      list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    } else if (c.kind === "copy") list.splice(to, 0, list[from]!);
    else list.length = from;
  }

  it("gives the same list as a plain array", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: 5 }),
        fc.array(fc.array(anyChange, { maxLength: 4 }), { maxLength: 4 }),
        async (startLength, ticks) => {
          const start = "abcde".slice(0, startLength);
          const { users } = createUsers(1, items(start));
          const { state, yList } = users[0]!;
          let expected = items(start);

          for (const [tick, changes] of ticks.entries()) {
            changes.forEach((c, index) => {
              applyChange(state.list, c, `${tick}.${index}.`);
              applyChange(expected, c, `${tick}.${index}.`);
            });
            await waitMicrotask();

            // A copy becomes an item of its own.
            expected = expected.map((item) => ({ ...item }));
            expect(yList().toJSON()).toEqual(expected);
            expect(state.list).toEqual(expected);

            // Every item is still connected.
            state.list.forEach((item, index) => (item.note = `${index}`));
            expected.forEach((item, index) => (item.note = `${index}`));
            await waitMicrotask();
            expect(yList().toJSON()).toEqual(expected);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("keeps every item exactly once, whatever the others do", async () => {
    const turn = fc.record({
      user: fc.nat({ max: 2 }),
      changes: fc.array(simpleChanges, { maxLength: 3 }),
      // Updates can arrive before the change is written, after it, or later.
      sync: fc.constantFrom("before", "after", "later"),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(turn, { maxLength: 8 }), async (turns) => {
        const { users, sync } = createUsers(3, items("abcde"));
        const left = new Set("abcde");

        for (const [index, { user, changes, sync: when }] of turns.entries()) {
          const { list } = users[user]!.state;
          const before = new Set(list.map((item) => item.id));
          changes.forEach((c, n) => applyChange(list, c, `${index}.${n}.`));
          const after = new Set(list.map((item) => item.id));
          for (const id of after) if (!before.has(id)) left.add(id);
          for (const id of before) if (!after.has(id)) left.delete(id);

          if (when === "before") sync();
          await waitMicrotask();
          if (when === "after") sync();
        }
        sync();

        for (const { state, yList } of users) {
          expect(state.list).toEqual(yList().toJSON());
          expect(state.list).toEqual(users[0]!.state.list);
        }
        const kept = users[0]!.state.list.map((item) => item.id);
        expect(kept.sort()).toEqual([...left].sort());
      }),
      { numRuns: 100 },
    );
  });
});

describe("A list that the app changes while a change to it is reported", () => {
  function createList(start: unknown[]) {
    const doc = new Y.Doc();
    const yArray = doc.getArray<unknown>("list");
    yArray.push(start);
    const { proxy } = createYjsProxy<unknown[]>(doc, { getRoot: () => yArray });
    return { yArray, proxy };
  }

  it("keeps its order when an observer removes an item", () => {
    const { yArray, proxy } = createList([1, 2, 3]);
    yArray.observe(() => {
      if (yArray.length > 3) yArray.delete(0, yArray.length - 3);
    });

    yArray.push([4]);

    expect(yArray.toJSON()).toEqual([2, 3, 4]);
    expect(proxy).toEqual([2, 3, 4]);
  });

  it("gets an item that an observer adds only once", () => {
    const { yArray, proxy } = createList([1]);
    yArray.observe(() => {
      if (yArray.length === 2) yArray.push(["last"]);
    });

    yArray.insert(0, [0]);

    expect(proxy).toEqual([0, 1, "last"]);
  });

  it("gets the items of a bootstrap in a larger transaction only once", () => {
    const doc = new Y.Doc();
    const { proxy, bootstrap } = createYjsProxy<number[]>(doc, {
      getRoot: (d) => d.getArray("list"),
    });

    doc.transact(() => bootstrap([1, 2]));

    expect(proxy).toEqual([1, 2]);
  });
});

describe("A list change that cannot be written", () => {
  /** Another Yjs client can put a Y.Text into an item, which valtio-y does not support. */
  function createWithText() {
    const doc = new Y.Doc();
    const root = doc.getMap("root");
    const yItems = ["a", "b"].map(
      (id) =>
        new Y.Map<unknown>([
          ["id", id],
          ["text", new Y.Text(id)],
        ]),
    );
    root.set("list", Y.Array.from(yItems));
    const { proxy } = createYjsProxy<State & { count?: number }>(doc, {
      getRoot: () => root,
    });
    return { root, state: proxy };
  }

  it("is taken back and reported, and everything else is written", () => {
    const { root, state } = createWithText();
    const queue = vi
      .spyOn(globalThis, "queueMicrotask")
      .mockImplementation(() => {});
    state.list.unshift(state.list.pop()!);
    state.count = 1;
    const write = queue.mock.calls[0]![0];
    queue.mockRestore();

    expect(write).toThrow(/array operations/);

    expect(root.toJSON()).toEqual({
      list: [
        { id: "a", text: "a" },
        { id: "b", text: "b" },
      ],
      count: 1,
    });
    expect(ids(state.list)).toBe("ab");
  });

  it("is still brought in line when an observer of the app throws", () => {
    const doc = new Y.Doc();
    const { proxy: state } = createYjsProxy<State>(doc, {
      getRoot: (d) => d.getMap("root"),
    });
    doc.once("update", () => {
      throw new Error("Error in the app");
    });
    const queue = vi
      .spyOn(globalThis, "queueMicrotask")
      .mockImplementation(() => {});
    state.list = items("a");
    const write = queue.mock.calls[0]![0];
    queue.mockRestore();

    expect(write).toThrow("Error in the app");
    state.list[0]!.note = "synced";

    return waitMicrotask().then(() => {
      expect(doc.getMap("root").toJSON()).toEqual({
        list: [{ id: "a", note: "synced" }],
      });
    });
  });
});

describe("Shortening a list with length", () => {
  it("only cuts off what the list held, also while others add items", async () => {
    const { users, sync } = createUsers(2, items("abc"));
    const [first, second] = users;
    // The state does not have the new item yet when an observer is called.
    first!.yList().observe((_event, { local }) => {
      if (!local) first!.state.list.length = 2;
    });

    second!.state.list.unshift({ id: "x" });
    await waitMicrotask();
    sync();
    await waitMicrotask();

    expect(ids(first!.state.list)).toBe("xab");
    expect(first!.yList().toJSON()).toEqual(items("xab"));
  });
});

describe("A new list with holes", () => {
  it("is written without them", async () => {
    const { users } = createUsers(1, []);
    const { state, yList } = users[0]!;

    state.list = items("abc");
    delete state.list[1];
    await waitMicrotask();

    expect(state.list).toEqual(items("ac"));
    expect(yList().toJSON()).toEqual(items("ac"));
  });
});

describe("A number that is too large for an index", () => {
  it("is a property of the list and not an item", async () => {
    const { users } = createUsers(1, items("a"));
    const { state, yList } = users[0]!;

    state.list[1735130000000] = { id: "x" };
    state.list.push({ id: "b" });
    await waitMicrotask();

    expect(ids(state.list)).toBe("ab");
    expect(yList().toJSON()).toEqual(items("ab"));
  });
});
