import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createYjsProxy } from "../index";
import { getOrCreateValtioProxy } from "../bridge/valtio-bridge";
import { reconcileValtioMap, reconcileValtioArray } from "./reconciler";
import { ValtioYjsCoordinator } from "../core/coordinator";

describe("Reconciler: map/array", () => {
  it("map reconciliation: add, delete, update primitives", async () => {
    const doc = new Y.Doc();
    const yMap = doc.getMap("root");
    const { proxy } = createYjsProxy<Record<string, unknown>>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    // Manually mutate Y.Map without going through proxy
    yMap.set("a", 1);
    yMap.set("b", 2);

    // Force reconcile
    const coordinator = new ValtioYjsCoordinator(doc, "debug");
    // Ensure reconciler can find the existing proxy instance
    // We reuse the controller created by createYjsProxy by linking caches
    coordinator.state.yTypeToValtioProxy.set(yMap, proxy);
    coordinator.state.valtioProxyToYType.set(proxy, yMap);

    reconcileValtioMap(coordinator, yMap, doc, (fn) =>
      coordinator.withReconcilingLock(fn),
    );
    expect(proxy.a).toBe(1);
    expect(proxy.b).toBe(2);

    // Delete a key in Y and reconcile
    yMap.delete("a");
    reconcileValtioMap(coordinator, yMap, doc, (fn) =>
      coordinator.withReconcilingLock(fn),
    );
    expect("a" in proxy).toBe(false);

    // Update a primitive value in Y and reconcile
    yMap.set("b", 3);
    reconcileValtioMap(coordinator, yMap, doc, (fn) =>
      coordinator.withReconcilingLock(fn),
    );
    expect(proxy.b).toBe(3);
  });

  it("array reconciliation: pushes in Y reflect in proxy after reconcile", async () => {
    const doc = new Y.Doc();
    const yArr = doc.getArray<unknown>("arr");
    const { proxy } = createYjsProxy<number[]>(doc, {
      getRoot: (d) => d.getArray("arr"),
    });

    const coordinator = new ValtioYjsCoordinator(doc, "debug");
    coordinator.state.yTypeToValtioProxy.set(yArr, proxy);
    coordinator.state.valtioProxyToYType.set(proxy, yArr);

    yArr.push([10]);
    reconcileValtioArray(coordinator, yArr, doc, (fn) =>
      coordinator.withReconcilingLock(fn),
    );
    expect(proxy).toHaveLength(1);
    expect(proxy[0]).toBe(10);
  });

  it.each([
    [[1, 9, 8, 4]],
    [[1, 9, 2, 3]],
    [[0, 1, 2, 3, 4]],
    [[4, 3, 2, 1]],
    [[2, 2, 2, 2, 2]],
    [[]],
  ])("turns the list [1, 2, 3, 4] into %j", (items) => {
    const doc = new Y.Doc();
    const yArr = doc.getArray<unknown>("arr");
    yArr.insert(0, [1, 2, 3, 4]);
    const coordinator = new ValtioYjsCoordinator(doc);
    const proxy = getOrCreateValtioProxy(coordinator, yArr, doc);

    yArr.delete(0, 4);
    yArr.insert(0, items);
    reconcileValtioArray(coordinator, yArr, doc);

    expect(proxy).toEqual(items);
  });

  it("reconciliation correctly materializes empty nested containers", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap("root");
    const { proxy } = createYjsProxy<Record<string, unknown>>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const coordinator = new ValtioYjsCoordinator(doc, "debug");
    coordinator.state.yTypeToValtioProxy.set(yRoot, proxy);
    coordinator.state.valtioProxyToYType.set(proxy, yRoot);

    const emptyMap = new Y.Map<unknown>();
    const emptyArray = new Y.Array<unknown>();
    yRoot.set("emptyContainer", emptyMap);
    yRoot.set("emptyList", emptyArray);

    reconcileValtioMap(coordinator, yRoot, doc, (fn) =>
      coordinator.withReconcilingLock(fn),
    );

    expect(typeof proxy.emptyContainer).toBe("object");
    expect(Array.isArray(proxy.emptyList)).toBe(true);

    // Verify nested containers are live proxies that can accept mutations
    const emptyContainerProxy = proxy.emptyContainer as Record<string, unknown>;
    (emptyContainerProxy as Record<string, unknown>)["foo"] = 1;
    await Promise.resolve();
    expect((yRoot.get("emptyContainer") as Y.Map<unknown>).get("foo")).toBe(1);
  });

  it("deep materialization across multiple levels in one reconcile pass", async () => {
    const doc = new Y.Doc();
    const yRoot = doc.getMap("root");
    const { proxy } = createYjsProxy<Record<string, unknown>>(doc, {
      getRoot: (d) => d.getMap("root"),
    });

    const level2 = new Y.Map<unknown>();
    const level3 = new Y.Array<unknown>();
    level2.set("child", level3);
    yRoot.set("parent", level2);

    const coordinator = new ValtioYjsCoordinator(doc, "debug");
    coordinator.state.yTypeToValtioProxy.set(yRoot, proxy);
    coordinator.state.valtioProxyToYType.set(proxy, yRoot);

    reconcileValtioMap(coordinator, yRoot, doc, (fn) =>
      coordinator.withReconcilingLock(fn),
    );

    const parentProxy = (proxy as Record<string, unknown>)["parent"] as Record<
      string,
      unknown
    >;
    expect(typeof parentProxy).toBe("object");
    const childProxy = parentProxy["child"] as unknown[];
    expect(Array.isArray(childProxy)).toBe(true);

    // Now mutate nested proxy and ensure Y updates
    childProxy.push(1);
    await Promise.resolve();
    expect(
      (yRoot.get("parent") as Y.Map<unknown>).get("child") instanceof Y.Array,
    ).toBe(true);
    expect(
      (
        (yRoot.get("parent") as Y.Map<unknown>).get("child") as Y.Array<unknown>
      ).toJSON(),
    ).toEqual([1]);
  });
});
