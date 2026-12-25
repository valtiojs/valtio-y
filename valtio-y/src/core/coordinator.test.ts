import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as Y from "yjs";
import { ValtioYjsCoordinator } from "./coordinator";

describe("ValtioYjsCoordinator", () => {
  describe("Constructor and Logger", () => {
    it("creates coordinator with default settings (logging off)", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc);
      expect(coordinator).toBeInstanceOf(ValtioYjsCoordinator);
      expect(coordinator.state.reconciling).toBeNull();
      expect(coordinator.logger).toBeDefined();
      expect(coordinator.logger.trace).toBeInstanceOf(Function);
      expect(coordinator.logger.debug).toBeInstanceOf(Function);
      expect(coordinator.logger.warn).toBeInstanceOf(Function);
      expect(coordinator.logger.error).toBeInstanceOf(Function);
    });

    it("creates coordinator with error level", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "error");
      expect(coordinator).toBeInstanceOf(ValtioYjsCoordinator);
    });

    it("creates coordinator with warn level", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "warn");
      expect(coordinator).toBeInstanceOf(ValtioYjsCoordinator);
    });

    it("creates coordinator with debug level", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "debug");
      expect(coordinator).toBeInstanceOf(ValtioYjsCoordinator);
    });

    it("creates coordinator with trace level", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "trace");
      expect(coordinator).toBeInstanceOf(ValtioYjsCoordinator);
    });

    it("trace and debug logs are disabled by default (off level)", () => {
      const consoleDebugSpy = vi
        .spyOn(console, "debug")
        .mockImplementation(() => {});
      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc);

      coordinator.logger.trace("trace message");
      coordinator.logger.debug("debug message");
      coordinator.logger.warn("warn message");
      coordinator.logger.error("error message");

      // Trace and debug should not be called
      expect(consoleDebugSpy).not.toHaveBeenCalled();
      // Warn and error ALWAYS log (important user-facing messages)
      expect(consoleWarnSpy).toHaveBeenCalledWith("[valtio-y] warn message");
      expect(consoleErrorSpy).toHaveBeenCalledWith("[valtio-y] error message");

      consoleDebugSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });

    it("error level logs warnings and errors (but not debug/trace)", () => {
      const consoleDebugSpy = vi
        .spyOn(console, "debug")
        .mockImplementation(() => {});
      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "error");

      coordinator.logger.trace("trace message");
      coordinator.logger.debug("debug message");
      coordinator.logger.warn("warn message");
      coordinator.logger.error("error message");

      // Trace and debug should not be called
      expect(consoleDebugSpy).not.toHaveBeenCalled();
      // Warn and error ALWAYS log
      expect(consoleWarnSpy).toHaveBeenCalledWith("[valtio-y] warn message");
      expect(consoleErrorSpy).toHaveBeenCalledWith("[valtio-y] error message");

      consoleDebugSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });

    it("warn level logs warnings and errors", () => {
      const consoleDebugSpy = vi
        .spyOn(console, "debug")
        .mockImplementation(() => {});
      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "warn");

      coordinator.logger.trace("trace message");
      coordinator.logger.debug("debug message");
      coordinator.logger.warn("warn message");
      coordinator.logger.error("error message");

      expect(consoleDebugSpy).not.toHaveBeenCalled();
      expect(consoleWarnSpy).toHaveBeenCalledWith("[valtio-y] warn message");
      expect(consoleErrorSpy).toHaveBeenCalledWith("[valtio-y] error message");

      consoleDebugSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });

    it("debug level logs debug, warnings, and errors", () => {
      const consoleSpy = vi
        .spyOn(console, "debug")
        .mockImplementation(() => {});
      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "debug");

      coordinator.logger.trace("trace message");
      coordinator.logger.debug("debug message", 123);
      coordinator.logger.warn("warn message");
      coordinator.logger.error("error message");

      expect(consoleSpy).toHaveBeenCalledWith("[valtio-y] debug message", 123);
      expect(consoleWarnSpy).toHaveBeenCalledWith("[valtio-y] warn message");
      expect(consoleErrorSpy).toHaveBeenCalledWith("[valtio-y] error message");
      // Trace should not be called
      expect(consoleSpy).toHaveBeenCalledTimes(1);

      consoleSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });

    it("trace level logs all messages", () => {
      const consoleSpy = vi
        .spyOn(console, "debug")
        .mockImplementation(() => {});
      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc, "trace");

      coordinator.logger.trace("trace message");
      coordinator.logger.debug("debug message");
      coordinator.logger.warn("warn message");
      const testError = new Error("test");
      coordinator.logger.error("error message", testError);

      expect(consoleSpy).toHaveBeenCalledWith("[valtio-y] trace message");
      expect(consoleSpy).toHaveBeenCalledWith("[valtio-y] debug message");
      expect(consoleWarnSpy).toHaveBeenCalledWith("[valtio-y] warn message");
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[valtio-y] error message",
        testError,
      );

      consoleSpy.mockRestore();
      consoleWarnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });
  });

  describe("Cache Management", () => {
    it("initializes with empty caches", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc);
      const yMap = new Y.Map();
      const proxy = {};

      expect(coordinator.state.yTypeToValtioProxy.get(yMap)).toBeUndefined();
      expect(coordinator.state.valtioProxyToYType.get(proxy)).toBeUndefined();
    });

    it("can store and retrieve Y type to proxy mappings", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc);
      const yMap = new Y.Map();
      const proxy = { test: true };

      coordinator.state.yTypeToValtioProxy.set(yMap, proxy);

      expect(coordinator.state.yTypeToValtioProxy.get(yMap)).toBe(proxy);
    });

    it("can store and retrieve proxy to Y type mappings", () => {
      const doc = new Y.Doc();
      const coordinator = new ValtioYjsCoordinator(doc);
      const yMap = new Y.Map();
      const proxy = { test: true };

      coordinator.state.valtioProxyToYType.set(proxy, yMap);

      expect(coordinator.state.valtioProxyToYType.get(proxy)).toBe(yMap);
    });
  });

  describe("Reconciling Lock", () => {
    const coordinator = new ValtioYjsCoordinator(new Y.Doc());
    const parent = {};
    const child = {};

    it("locks one controller at a time, also in nested calls", () => {
      const locked: unknown[] = [];
      const note = () => locked.push(coordinator.state.reconciling);

      note();
      coordinator.withReconcilingLock(parent, () => {
        note();
        coordinator.withReconcilingLock(child, note);
        note();
      });
      note();

      expect(locked).toEqual([null, parent, child, parent, null]);
      expect(locked[1]).toBe(parent);
      expect(locked[2]).toBe(child);
    });

    it("unlocks when the function throws", () => {
      expect(() =>
        coordinator.withReconcilingLock(parent, () => {
          throw new Error("test error");
        }),
      ).toThrow("test error");

      expect(coordinator.state.reconciling).toBeNull();
    });
  });

  describe("Write Scheduler Integration", () => {
    let coordinator: ValtioYjsCoordinator;
    let doc: Y.Doc;

    beforeEach(() => {
      doc = new Y.Doc();
      coordinator = new ValtioYjsCoordinator(doc);
    });

    afterEach(() => {
      coordinator.dispose();
    });

    it("enqueueMapSet queues a map set operation", () => {
      const yMap = doc.getMap("test");

      // Should not throw
      expect(() => {
        coordinator.enqueueMapSet(yMap, "key", "value");
      }).not.toThrow();
    });

    it("enqueueMapDelete queues a map delete operation", () => {
      const yMap = doc.getMap("test");
      yMap.set("key", "value");

      expect(() => {
        coordinator.enqueueMapDelete(yMap, "key");
      }).not.toThrow();
    });

    it("enqueueArrayChange keeps what the list held before the first change", () => {
      const yArray = doc.getArray("test");

      const change = coordinator.enqueueArrayChange(yArray, () => ["first"]);
      const later = coordinator.enqueueArrayChange(yArray, () => ["second"]);

      expect(later).toBe(change);
      expect(coordinator.getPendingArrayChange(yArray)).toBe(change);
      expect(change.base).toEqual(["first"]);
    });
  });
});
