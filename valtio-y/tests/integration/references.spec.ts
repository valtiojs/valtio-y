/**
 * References to objects in the state.
 *
 * `const todo = state.todos[0]` must go on meaning that todo, like any reference in JavaScript: after
 * an `await`, and after the todo was moved. A reference that silently points to an object which is no
 * longer in the state loses every change that is made through it.
 */

import { describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";
import { proxy as valtioProxy, snapshot, subscribe } from "valtio/vanilla";
import * as Y from "yjs";
import { createYjsProxy } from "../../src/index";
import {
  createRelayedProxiesMapRoot,
  waitMicrotask,
} from "../helpers/test-helpers";

type Entry = { values: number[]; note?: string; next?: Entry };
type State = {
  items: Record<string, Entry>;
  todo: Entry[];
  done: Entry[];
  total?: number;
};

const entry = (...values: number[]): Entry => ({ values });

function create(initial: Partial<State> = {}) {
  const doc = new Y.Doc();
  const { proxy: state, bootstrap } = createYjsProxy<State>(doc, {
    getRoot: (d) => d.getMap("root"),
  });
  bootstrap({ items: {}, todo: [], done: [], ...initial });

  /** Waits for the sync, and returns what the document holds then. */
  const synced = async () => {
    await waitMicrotask();
    const json = doc.getMap("root").toJSON();
    expect(snapshot(state)).toEqual(json);
    return json as State;
  };
  return { doc, state, synced };
}

describe("A reference to a new object", () => {
  it("stays valid after an await", async () => {
    const { state, synced } = create();
    if (!state.items.a) state.items.a = entry();
    const a = state.items.a;
    await waitMicrotask();

    a.values = [1, 2, 3];

    expect(state.items.a).toBe(a);
    expect((await synced()).items).toEqual({ a: entry(1, 2, 3) });
  });

  it("stays valid for everything nested in it", async () => {
    const { state, synced } = create();
    state.items.a = { ...entry(1), next: entry(2) };
    const { values, next } = state.items.a;
    await waitMicrotask();

    values.push(10);
    next!.values.push(20);

    expect((await synced()).items.a).toEqual({
      ...entry(1, 10),
      next: entry(2, 20),
    });
  });

  it.each([
    ["push", (list: Entry[]) => list.push(entry(1))],
    ["unshift", (list: Entry[]) => list.unshift(entry(1))],
    ["splice", (list: Entry[]) => list.splice(1, 1, entry(1))],
    ["an index", (list: Entry[]) => (list[1] = entry(1))],
  ])("stays valid when it was added to a list with %s", async (_, add) => {
    const { state, synced } = create({ todo: [entry(), entry()] });
    add(state.todo);
    const index = state.todo.findIndex(({ values }) => values.length === 1);
    const added = state.todo[index]!;
    await waitMicrotask();

    added.values.push(2);

    expect(state.todo[index]).toBe(added);
    expect((await synced()).todo[index]).toEqual(entry(1, 2));
  });

  it("can be used by a subscriber of the document", async () => {
    const { doc, state, synced } = create();
    state.items.a = entry();
    const a = state.items.a;
    doc.once("update", () => a.values.push(1));

    await waitMicrotask();

    expect((await synced()).items.a).toEqual(entry(1));
  });

  it("stays valid when another user's change arrives before it is written", async () => {
    const { docB, proxyA, proxyB } = createRelayedProxiesMapRoot<{
      items: Record<string, Entry>;
    }>();
    proxyA.items = {};
    await waitMicrotask();

    proxyA.items.a = entry(1);
    const a = proxyA.items.a;
    (docB.getMap("root").get("items") as Y.Map<unknown>).set("b", null);
    expect(proxyA.items.a).toBe(a);
    await waitMicrotask();
    a.values.push(2);
    await waitMicrotask();

    expect(proxyB.items).toEqual({ a: entry(1, 2), b: null });
  });
});

describe("A reference to an object that is moved", () => {
  it("stays valid from one list to another", async () => {
    const { state, synced } = create({ todo: [entry(1), entry(2)] });
    const moved = state.todo[0]!;
    state.done.push(state.todo.shift()!);
    await waitMicrotask();

    moved.values.push(10);

    expect(state.done[0]).toBe(moved);
    expect(await synced()).toMatchObject({
      todo: [entry(2)],
      done: [entry(1, 10)],
    });
  });

  it("stays valid when the list is replaced by a filtered one", async () => {
    const { state, synced } = create({ todo: [entry(1), entry(2), entry(3)] });
    const last = state.todo[2]!;
    state.todo = state.todo.filter(({ values }) => values[0] !== 1);
    await waitMicrotask();

    last.values.push(30);

    expect((await synced()).todo).toEqual([entry(2), entry(3, 30)]);
  });

  it("stays valid when the list is sorted, reversed or swapped around", async () => {
    const { state, synced } = create({ todo: [entry(2), entry(3), entry(1)] });
    const [two, three, one] = state.todo as [Entry, Entry, Entry];
    state.todo.sort((x, y) => x.values[0]! - y.values[0]!);
    await waitMicrotask();
    state.todo.reverse();
    await waitMicrotask();
    [state.todo[0], state.todo[1]] = [state.todo[1]!, state.todo[0]!];
    await waitMicrotask();

    for (const { values } of [one, two, three]) values.push(0);

    expect((await synced()).todo).toEqual([
      entry(2, 0),
      entry(3, 0),
      entry(1, 0),
    ]);
  });

  it("stays valid when it is removed, changed, and put back later", async () => {
    const { state, synced } = create({ todo: [entry(1)] });
    const [removed] = state.todo.splice(0, 1) as [Entry];
    await waitMicrotask();
    removed.note = "changed while it was gone";
    await waitMicrotask();

    state.todo.push(removed);
    await waitMicrotask();
    removed.values.push(2);

    expect((await synced()).todo).toEqual([
      { ...entry(1, 2), note: "changed while it was gone" },
    ]);
  });

  it("stays valid when it got new content while it was gone", async () => {
    const { state, synced } = create({ todo: [entry(1)] });
    const [removed] = state.todo.splice(0, 1) as [Entry];
    await waitMicrotask();
    removed.next = entry(2);
    const { next } = removed;
    removed.next.next = Object.freeze(entry(3));
    await waitMicrotask();

    state.todo.push(removed);
    next.values.push(20);
    next.next!.note = "no longer frozen";
    await waitMicrotask();
    next.values.push(21);

    const last = { ...entry(3), note: "no longer frozen" };
    expect((await synced()).todo).toEqual([
      { ...entry(1), next: { ...entry(2, 20, 21), next: last } },
    ]);
  });

  it("stays valid when it was removed together with something new", async () => {
    const { state, synced } = create({ todo: [entry(1)] });
    state.todo[0]!.next = entry(2);
    const { next } = state.todo[0]!;
    const [removed] = state.todo.splice(0, 1) as [Entry];
    await waitMicrotask();

    state.done.push(removed);
    await waitMicrotask();
    next!.values.push(3);

    expect((await synced()).done).toEqual([{ ...entry(1), next: entry(2, 3) }]);
  });

  it("stays valid when another user removes it at the same time", async () => {
    const { doc, state, synced } = create({ todo: [entry(1), entry(2)] });
    await waitMicrotask();
    const moved = state.todo[1]!;
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    (other.getMap("root").get("todo") as Y.Array<unknown>).delete(1);

    state.done.push(state.todo.pop()!);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    await waitMicrotask();
    moved.values.push(3);

    expect((await synced()).done).toEqual([entry(2, 3)]);
  });

  it("receives what other users change after the move", async () => {
    const { proxyA, proxyB } = createRelayedProxiesMapRoot<State>();
    proxyA.todo = [entry(1)];
    proxyA.done = [];
    await waitMicrotask();
    const moved = proxyA.todo[0]!;
    proxyA.done.push(proxyA.todo.pop()!);
    await waitMicrotask();

    proxyB.done[0]!.note = "from Bob";
    await waitMicrotask();

    expect(moved.note).toBe("from Bob");
  });

  it("is not shared with a copy", async () => {
    const { state, synced } = create({ items: { a: entry(1) } });
    const a = state.items.a!;
    state.items.b = a;
    await waitMicrotask();

    a.values.push(2);
    state.items.b.values.push(3);

    expect(state.items.a).toBe(a);
    expect((await synced()).items).toEqual({ a: entry(1, 2), b: entry(1, 3) });
  });
});

describe("An object that is assigned", () => {
  it("stays unchanged, so that it can be assigned again", async () => {
    const { state, synced } = create();
    const defaults = { ...entry(), next: entry() };
    state.items.a = defaults;
    state.items.a.next!.values.push(1);
    await waitMicrotask();
    state.items.a.values.push(2);
    state.items.b = defaults;

    expect((await synced()).items).toEqual({
      a: { ...entry(2), next: entry(1) },
      b: { ...entry(), next: entry() },
    });
    expect(defaults).toEqual({ ...entry(), next: entry() });
  });

  it.each([
    ["a frozen snapshot", () => snapshot(valtioProxy({ a: entry(1) })).a],
    ["a Valtio proxy of the app", () => valtioProxy(entry(1))],
  ])("can be %s", async (_, getValue) => {
    const { state, synced } = create();
    state.items.a = getValue() as Entry;
    state.items.a.values.push(2);
    await waitMicrotask();
    state.items.a.values.push(3);

    expect((await synced()).items.a).toEqual(entry(1, 2, 3));
  });

  it("can still be completed in the same tick", async () => {
    const { state, synced } = create({ items: { a: entry(1) } });
    const added: Entry = { ...entry(1, 2), next: entry(), note: "draft" };
    state.todo.push(added);
    added.values.push(3);
    added.next!.values.push(4);
    delete added.note;
    state.items.b = state.items.a!;

    expect((await synced()).todo).toEqual([
      { ...entry(1, 2, 3), next: entry(4) },
    ]);
  });

  it("can be completed on both sides in the same tick", async () => {
    const { state, synced } = create();
    const added = { ...entry(1, 2, 3), note: "draft" };
    state.items.a = added;
    state.items.a.values.unshift(0);
    state.items.a.note = "from the state";
    added.values.splice(1, 1);
    added.values.push(4);
    added.note = "from the original";

    expect((await synced()).items.a).toEqual({
      ...entry(0, 1, 3, 4),
      note: "from the state",
    });
  });

  it("rejects an invalid value where it is written", async () => {
    const { state, synced } = create();
    state.items.a = entry(1);
    state.items.b = entry(2);

    expect(() => state.items.a!.values.push(NaN)).toThrow(/NaN/);

    expect((await synced()).items).toEqual({ a: entry(1), b: entry(2) });
  });

  it("does not take other changes down when it becomes invalid later", () => {
    const { doc, state } = create();
    const queue = vi
      .spyOn(globalThis, "queueMicrotask")
      .mockImplementation(() => {});
    const [a, b] = [entry(1), entry(2)];
    state.items.a = a;
    state.items.b = b;
    state.total = 1;
    const write = queue.mock.calls[0]![0];
    queue.mockRestore();
    a.values.push(NaN);
    b.values.push(3);

    expect(write).toThrow(/NaN/);
    expect(doc.getMap("root").toJSON()).toMatchObject({
      items: { a: entry(1), b: entry(2, 3) },
      total: 1,
    });
  });
});

describe("Values that valtio-y does not accept, from another Yjs client", () => {
  type Item = { id: number; json: unknown };
  const json = () => ({ missing: undefined, bytes: new Uint8Array([1, 2]) });

  /** Two items that hold plain JSON. */
  function createItems() {
    const doc = new Y.Doc();
    const root = doc.getMap("root");
    const yItems = [1, 2].map(
      (id) =>
        new Y.Map<unknown>([
          ["id", id],
          ["json", json()],
        ]),
    );
    root.set("list", Y.Array.from(yItems));
    root.set("other", new Y.Array());
    const { proxy } = createYjsProxy<{ list: Item[]; other: Item[] }>(doc, {
      getRoot: () => root,
    });
    return { root, state: proxy };
  }

  it("stay as they are when the item is moved within its list", async () => {
    const { root, state } = createItems();
    state.list.reverse();
    await waitMicrotask();

    expect(root.toJSON()).toEqual({
      list: [
        { id: 2, json: json() },
        { id: 1, json: json() },
      ],
      other: [],
    });
  });

  it("stay as they are when the item is moved to another list", async () => {
    const { root, state } = createItems();
    state.other.push(state.list.shift()!);
    await waitMicrotask();

    expect(root.toJSON()).toEqual({
      list: [{ id: 2, json: json() }],
      other: [{ id: 1, json: json() }],
    });
  });
});

describe("Subscribers", () => {
  it("are notified once about a new object, so that React renders once", async () => {
    const { state, synced } = create();
    const onChange = vi.fn();
    subscribe(state, onChange);

    state.items.a = entry(1);
    state.todo.push(entry(2));
    await synced();
    await new Promise((resolve) => setTimeout(resolve));

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("can write to the state while a new object is added", async () => {
    const { state, synced } = create();
    const count = () => {
      state.total = Object.keys(state.items).length + state.todo.length;
    };
    subscribe(state.items, count, true);
    subscribe(state.todo, count, true);

    state.items.a = entry(1);
    state.todo.push(entry(2));

    expect((await synced()).total).toBe(2);
  });
});

describe("Any sequence of changes", () => {
  type Item = { id: number; tags: number[] };
  const step = fc.record({
    kind: fc.constantFrom("add", "remove", "return", "move", "edit", "wait"),
    list: fc.constantFrom("left" as const, "right" as const),
    pick: fc.nat(20),
  });

  it("leaves references working like references to plain objects", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 40 }), async (steps) => {
        const doc = new Y.Doc();
        const { proxy: state, bootstrap } = createYjsProxy<{
          left: Item[];
          right: Item[];
        }>(doc, { getRoot: (d) => d.getMap("root") });
        bootstrap({ left: [], right: [] });

        // The same steps on plain objects show what has to come out. `known` pairs up both sides.
        const plain = { left: [] as Item[], right: [] as Item[] };
        const known: { ref: Item; item: Item }[] = [];
        let counter = 0;

        for (const { kind, list, pick } of steps) {
          const position = pick % (plain[list].length + 1);
          const other = list === "left" ? "right" : "left";
          const chosen = known[pick % (known.length || 1)];

          if (kind === "add") {
            const id = counter++;
            state[list].splice(position, 0, { id, tags: [] });
            plain[list].splice(position, 0, { id, tags: [] });
            known.push({
              ref: state[list][position]!,
              item: plain[list][position]!,
            });
          } else if (kind === "remove") {
            state[list].splice(position, 1);
            plain[list].splice(position, 1);
          } else if (kind === "move") {
            state[other].push(...state[list].splice(position, 1));
            plain[other].push(...plain[list].splice(position, 1));
          } else if (kind === "wait") {
            await waitMicrotask();
          } else if (chosen) {
            const { ref, item } = chosen;
            const isGone = ![...plain.left, ...plain.right].includes(item);
            if (kind === "edit") {
              const tag = counter++;
              ref.tags.push(tag);
              item.tags.push(tag);
            } else if (isGone) {
              state[list].splice(position, 0, ref);
              plain[list].splice(position, 0, item);
            }
          }
        }
        await waitMicrotask();

        expect(doc.getMap("root").toJSON()).toEqual(plain);
        expect(state).toEqual(plain);
      }),
      { numRuns: 150 },
    );
  });
});
