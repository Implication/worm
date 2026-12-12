// The hub strips /pr/<number> before forwarding. Only the browser sees it.
function previewBase() {
  return /^\/pr\/[1-9]\d*(?=\/|$)/.exec(globalThis.location?.pathname ?? '')?.[0] ?? '';
}

/** Scope an absolute application path to this preview. */
export function apiPath(path) {
  return previewBase() + path;
}

/** Keep existing production keys and separate the previews sharing one origin. */
export function storageKey(key) {
  const base = previewBase();
  return base ? `${base}:${key}` : key;
}
