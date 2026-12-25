/* eslint @typescript-eslint/no-explicit-any: "off" */

import { describe, expect, it, vi } from "vitest";
import { subscribe } from "valtio/vanilla";
import * as Y from "yjs";
import { createYjsProxy } from "../../src/index";
import {
  createRelayedProxiesMapRoot,
  type LooseRecord,
} from "../helpers/test-helpers";

const waitMicrotask = () => Promise.resolve();

describe("Integration 2A: Yjs → Valtio (Remote Change Simulation)", () => {
  it("map change in Yjs reflects in proxy, identity preserved", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root") as Y.Map<unknown>;
    const { proxy } = createYjsProxy<{
      users: Array<{ id: string; profile?: { name?: string } }>;
    }>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    // Initialize through Yjs first to avoid races with controller scheduler
    const yUsers = new Y.Array<unknown>();
    yRoot.set("users", yUsers);
    await waitMicrotask();

    const prevUsersRef = proxy.users;

    // Remote mutation directly on Yjs
    const newUser = new Y.Map<unknown>();
    newUser.set("id", "u1");
    const profile = new Y.Map<unknown>();
    profile.set("name", "Alice");
    newUser.set("profile", profile);
    yUsers.insert(0, [newUser]);

    await waitMicrotask();

    expect(Array.isArray(proxy.users)).toBe(true);
    expect(proxy.users).toHaveLength(1);
    expect(proxy.users).toBe(prevUsersRef);
    const item = proxy.users[0];
    expect(typeof item).toBe("object");
    expect(item!.id).toBe("u1");
    expect(item!.profile!.name).toBe("Alice");

    // Update primitive value remotely and ensure proxy updates in place
    (newUser.get("profile") as Y.Map<unknown>).set("name", "Alicia");
    await waitMicrotask();
    expect(proxy.users[0]).toBe(item); // identity preserved
    expect(item!.profile!.name).toBe("Alicia");
  });

  it("array push in Yjs reflects in proxy length and content", async () => {
    const doc = new Y.Doc();
    const { proxy } = createYjsProxy<number[]>(doc, {
      getRoot: (d) => d.getArray("arr"),
    });
    const yArr = doc.getArray<number>("arr");

    yArr.push([1, 2]);
    await waitMicrotask();
    expect(proxy).toHaveLength(2);
    expect(proxy[0]).toBe(1);
    expect(proxy[1]).toBe(2);

    yArr.insert(2, [3]);
    await waitMicrotask();
    expect(proxy).toEqual([1, 2, 3]);
  });

  it("Y.Map delete propagates and preserves sibling identity", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const obj1 = new Y.Map<unknown>();
    obj1.set("v", 1);
    const obj2 = new Y.Map<unknown>();
    obj2.set("w", 2);
    yRoot.set("obj1", obj1);
    yRoot.set("obj2", obj2);
    await waitMicrotask();

    const obj2Ref = proxy.obj2;
    yRoot.delete("obj1");
    await waitMicrotask();

    expect("obj1" in proxy).toBe(false);
    expect(proxy.obj2).toBe(obj2Ref);
    expect(proxy.obj2.w).toBe(2);
  });

  it("Y.Map primitive update propagates and preserves nested identity", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const user = new Y.Map<unknown>();
    user.set("name", "A");
    yRoot.set("user", user);
    await waitMicrotask();

    const userRef = proxy.user;
    user.set("name", "B");
    await waitMicrotask();

    expect(proxy.user).toBe(userRef);
    expect(userRef.name).toBe("B");
  });

  it("Y.Array delete propagates; other indices keep identity", async () => {
    const doc = new Y.Doc();
    const { proxy } = createYjsProxy<Array<{ id: string }>>(doc, {
      getRoot: (d) => d.getArray("arr"),
    });
    const yArr = doc.getArray<unknown>("arr");

    const a = new Y.Map<unknown>();
    a.set("id", "a");
    const b = new Y.Map<unknown>();
    b.set("id", "b");
    yArr.insert(0, [a, b]);
    await waitMicrotask();

    const bRef = proxy[1];
    yArr.delete(0, 1);
    await waitMicrotask();

    expect(proxy).toHaveLength(1);
    expect(proxy[0]).toBe(bRef);
    expect(proxy[0]!.id).toBe("b");
  });

  it("single transaction: create nested array under map and insert items without double-apply", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    // In one transaction, create the array and insert items into it
    doc.transact(() => {
      const list = new Y.Array<number>();
      yRoot.set("list", list);
      list.insert(0, [1, 2, 3]);
    });

    await waitMicrotask();
    expect(Array.isArray(proxy.list)).toBe(true);
    expect(proxy.list).toEqual([1, 2, 3]); // no duplication from structural + delta
  });

  it("Deep nested remote insert/replace upgrades child controllers", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const container = new Y.Map<unknown>();
    yRoot.set("container", container);
    await waitMicrotask();

    const list = new Y.Array<unknown>();
    container.set("list", list);
    const item = new Y.Map<unknown>();
    item.set("k", "v");
    list.insert(0, [item]);
    await waitMicrotask();

    expect(Array.isArray(proxy.container.list)).toBe(true);
    expect(proxy.container.list).toHaveLength(1);
    expect(proxy.container.list[0].k).toBe("v");
  });

  it("remote set to null reflects as null; remote delete reflects as undefined", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    yRoot.set("prop", "value");
    await waitMicrotask();
    expect((proxy as LooseRecord).prop).toBe("value");

    yRoot.set("prop", null);
    await waitMicrotask();
    expect((proxy as LooseRecord).prop).toBe(null);

    yRoot.delete("prop");
    await waitMicrotask();
    expect((proxy as LooseRecord).prop).toBe(undefined);
    expect("prop" in (proxy as LooseRecord)).toBe(false);
  });

  it("remote replace of nested container preserves sibling identity", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const left = new Y.Map<unknown>();
    left.set("v", 1);
    const right = new Y.Map<unknown>();
    right.set("w", 2);
    yRoot.set("left", left);
    yRoot.set("right", right);
    await waitMicrotask();

    const prevRight = (proxy as LooseRecord).right;
    // Replace left and set nested value in one transaction so reconcile sees final state
    doc.transact(() => {
      const newLeft = new Y.Map<unknown>();
      newLeft.set("v", 9);
      yRoot.set("left", newLeft);
    });
    await waitMicrotask();
    // Force materialization, then let deep reconcile run
    // before checking nested value
    void (proxy as LooseRecord).left;
    await waitMicrotask();

    const leftProxy = (proxy as LooseRecord).left as LooseRecord;
    expect(leftProxy.v).toBe(9);
    expect((proxy as LooseRecord).right).toBe(prevRight);
  });

  it("nested: null then delete on a key yields proxy transitions value → null → undefined", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap<unknown>("root");
    const { proxy } = createYjsProxy<LooseRecord>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const user = new Y.Map<unknown>();
    user.set("name", "A");
    yRoot.set("user", user);
    await waitMicrotask();
    const userProxy = (proxy as LooseRecord).user as LooseRecord;
    expect(userProxy.name).toBe("A");

    user.set("name", null);
    await waitMicrotask();
    expect(userProxy.name).toBe(null);

    user.delete("name");
    await waitMicrotask();
    expect(userProxy.name).toBe(undefined);
    expect("name" in userProxy).toBe(false);
  });
});

describe("A change by another user", () => {
  type State = { title: string; list: { id: number }[]; count: number };

  function createUsers() {
    const users = createRelayedProxiesMapRoot<State>();
    users.bootstrapA({ title: "", list: [{ id: 1 }, { id: 2 }], count: 2 });
    return users;
  }

  it("only touches what has changed", () => {
    const { docB, proxyA } = createUsers();
    const readMap = vi.spyOn(Y.Map.prototype, "get");
    const readList = vi.spyOn(Y.Array.prototype, "toArray");

    docB.getMap("root").set("title", "new");
    const reads = [readMap.mock.calls.length, readList.mock.calls.length];
    vi.restoreAllMocks();

    expect(proxyA.title).toBe("new");
    // The title, once for each user, and not the list
    expect(reads).toEqual([2, 0]);
  });

  it("does not swallow what a synchronous subscriber writes elsewhere", async () => {
    const { docA, docB, proxyA, proxyB } = createUsers();
    subscribe(proxyA.list, () => (proxyA.count = proxyA.list.length), true);

    proxyB.list.push({ id: 3 });
    await waitMicrotask();
    await waitMicrotask();

    expect(proxyA.count).toBe(3);
    expect(docA.getMap("root").get("count")).toBe(3);
    expect(docB.getMap("root").get("count")).toBe(3);
  });

  it("does not swallow what a synchronous subscriber writes to the same object", async () => {
    const { docB, proxyA, proxyB } = createUsers();
    subscribe(proxyA, () => (proxyA.count = proxyA.title.length), true);

    proxyB.title = "four";
    await waitMicrotask();
    await waitMicrotask();

    expect(proxyA.count).toBe(4);
    expect(docB.getMap("root").get("count")).toBe(4);
  });
});

describe("A list that the app changes while a change to it is reported", () => {
  function createList(items: unknown[]) {
    const doc = new Y.Doc();
    const yArray = doc.getArray<unknown>("list");
    yArray.push(items);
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
