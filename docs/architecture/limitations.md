# Valtio-Yjs: Known Limitations

## Status

This library integrates Yjs CRDTs with Valtio's reactive state management:

- **Y.Map, Y.Array, primitives**: ✅ Work really well with clean implementations
- **Leaf types (collaborative text nodes, Y.Xml\*)**: ❌ Not supported today. Historical experiments live in the `research/ytext-integration` branch and are documented below for reference.

---

## What Works Well

### ✅ Solid Foundation: Containers & Primitives

These work **really well** with clean, straightforward implementations:

- **Y.Map** - Full bidirectional sync with Valtio proxy objects
- **Y.Array** - Full bidirectional sync with Valtio proxy arrays
  - Standard methods: `push()`, `pop()`, `shift()`, `unshift()`
  - Direct index assignment: `arr[i] = value`
  - Splice operations: `arr.splice(start, deleteCount, ...items)`
- **Primitives** - Strings, numbers, booleans, null
- **Nested structures** - Deep nesting of maps, arrays, and primitives
- **Network sync** - WebRTC, WebSocket providers work correctly
- **React integration** - `useSnapshot()` triggers re-renders as expected

### 🚫 Historical Notes on Leaf Types

We're exploring collaborative text nodes and Y.Xml\* structures on the `research/ytext-integration` branch. Those investigations haven't shipped because the additional guardrails felt fragile and the real-world apps we work with have done well with plain strings embedded inside maps and arrays.

If you need to study that prototype, check out the `research/ytext-integration` branch. It contains:

- **Collaborative text nodes** - Rich text editing via computed properties and version counters
- **Y.XmlElement** - XML elements with attributes and children (22/22 research tests passing at the time)
- **Y.XmlFragment** - XML fragments as containers
- **Y.XmlHook** - Custom XML node types
- **Y.XmlText** - XML text nodes

Those notes remain here purely as background for future exploration. If you have scenarios where Y.Text or Y.Xml* support would unlock something you can't express today, please let us know—hearing about concrete use cases helps us decide what to revisit.

---

## What Doesn't Work (By Design)

### ❌ Sparse Arrays

Arrays with "holes" are not supported. Setting `length` can shorten a list, but not extend it, and writing past the end appends the item:

```javascript
arr.length = 2; // ✅ Keeps the first two items
arr.length = 0; // ✅ Clears the array

arr.length = 5; // ❌ Creates holes, which are dropped
arr[10] = "x"; // ❌ Lands right after the last item
arr[Date.now()] = "x"; // ❌ Too large for an index, so JavaScript adds no item and nothing is synced

// ✅ Be explicit about empty values
arr.push(null, null); // ['a', 'b', 'c', null, null]
```

**Testing**: See `tests/basic/06_array_length.spec.ts`.

Sparse arrays in JavaScript are essentially a quirk of the language that don't have a natural representation in:

- JSON (they serialize to null-filled arrays)
- CRDTs (Y.Array doesn't have a concept of "empty slots")
- Collaborative editing (what does it mean to have a hole that two users fill simultaneously?)

### ⚠️ Moving the Same Item at the Same Time

Yjs has no move operation, so moving an item deletes it and inserts it again at its new place. All other items stay untouched. But when two users move the **same** item at the same time, it ends up in both places, and an edit that another user makes to an item while it is being moved is lost.

If your users reorder lists together a lot, keep the order in a field of the items instead, for example with a fractional indexing library.

---

## The Challenge: Leaf Types vs. Containers (Research Context)

### Two Fundamentally Different Y.js Type Categories

**Containers** (Y.Map, Y.Array):

- Can be deeply proxied by Valtio
- Their properties/items are the reactive data
- Changes to properties naturally trigger Valtio updates

**Leaf Types** (collaborative text nodes, Y.XmlElement, Y.XmlHook, etc.):

- Cannot be deeply proxied - they have internal CRDT state
- They ARE the reactive data themselves
- Changes happen via methods like `.insert()`, `.delete()`, `.setAttribute()`
- Need manual notification to trigger React re-renders

### The Core Problem We Observed

When you access `snap.text.toString()` in a React component, Valtio needs to know:

1. That you accessed the `text` property (for dependency tracking)
2. When the collaborative text node content changes (to trigger re-renders)

But if that text node is wrapped in `ref()` to prevent deep proxying, accessing it doesn't create dependencies in Valtio's snapshot system.

---

## Historical Prototype: Multi-Layer Workaround

The research branch relied on a combination of techniques to achieve reactivity for leaf types:

### 1. Global Valtio Customization

We customize Valtio's internal `canProxy` function to never deep-proxy Y.js types:

```typescript
unstable_replaceInternalFunction("canProxy", (defaultCanProxy) => {
  return (x: unknown): boolean => {
    if (x instanceof Y.AbstractType) {
      return false; // Never proxy Y.js types
    }
    return defaultCanProxy(x);
  };
});
```

### 2. Version Counter Pattern

We add a version counter to the parent proxy:

```typescript
objProxy["__valtio_yjs_version"] = 0; // String property (Valtio only tracks strings)

leafNode.observe(() => {
  objProxy["__valtio_yjs_version"]++; // Increment on Y.js changes
});
```

### 3. Reactive Wrapper Proxy

We wrap the Y.js leaf in a proxy that touches the version counter on every access:

```typescript
const reactiveLeaf = new Proxy(leafNode, {
  get(target, prop) {
    void objProxy["__valtio_yjs_version"]; // Touch on EVERY access
    return Reflect.get(target, prop);
  },
});
```

### 4. Computed Property

We define a getter for the property:

```typescript
Object.defineProperty(objProxy, "text", {
  get() {
    return this[Symbol.for("valtio-y:leaf:text")]; // Returns reactive wrapper
  },
});
```

### 5. Symbol Storage

The actual Y.js instance is stored in a symbol property:

```typescript
objProxy[Symbol.for("valtio-y:leaf:text")] = ref(reactiveLeaf);
```

---

## Why the Prototype Felt "Work-Around-y"

### Multiple Layers of Indirection

1. **Version counter** (`__valtio_yjs_version`) - Manual change signal
2. **Symbol storage** - Hidden storage location
3. **Reactive wrapper** - Proxy around Y.js type
4. **Computed property** - Getter to access wrapper
5. **Y.js observer** - Increments version counter

Each layer serves a purpose, but the cumulative complexity feels like we're fighting the framework rather than working with it.

### Namespace Pollution

The version counter MUST be a string property (Valtio doesn't track symbols), so we have:

- `__valtio_yjs_version` visible in the proxy object
- Symbol properties like `Symbol.for('valtio-y:leaf:text')` in the internal state

### Different Handling for Arrays

Arrays can't use computed properties on numeric indices, so leaf nodes in arrays have different behavior - they use a version counter on the array itself rather than per-item. This asymmetry is a code smell.

### Reactive Wrapper Overhead

The wrapper touches the version counter on **every** property access, adding a proxy layer to every method call.

---

## Possible Solution: `reactiveRef()` in Valtio

The fundamental issue is that Valtio needs a way to handle **opaque objects** - objects that:

1. Cannot be deep proxied (they have internal state)
2. Still need to trigger re-renders when they change
3. Have their own notification mechanisms (like collaborative text nodes with `observe()`)

Happy for POCs and PRs!
