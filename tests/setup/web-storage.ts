// Node 25+ ships a global Web Storage (`localStorage` / `sessionStorage`). With
// no `--localstorage-file` its getters return `undefined`, and because the names
// already exist on the global, vitest's jsdom environment does not replace them
// with jsdom's storage. Files that opt into jsdom therefore point both names at
// the jsdom window's storage. Node-environment files (no `jsdom` global) are
// left untouched, so they still see the runtime the package really meets.
const dom = (globalThis as { jsdom?: { window: Window } }).jsdom;

if (dom) {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: true,
      get: () => dom.window[name]
    });
  }
}
