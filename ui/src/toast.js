// Tiny shared toast notification (used by app shell and renderer fallback).
/** @type {ReturnType<typeof setTimeout> | undefined} */
let toastTimer;
function showToast(msg) {
  const el = document.getElementById("toast");
  document.getElementById("toast-msg").textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2000);
}

// Plain-language cue overlay: deterministic word -> world attribute, so free
// typing behaves predictably instead of relying on the tiny MLP's vibes.
export { showToast };
