// Reactive Signals Inspector Menu: renders active priority-ordered reactions,
// exact cause/source details, remaining hold countdowns, and recent history.

const SEV_STYLE = {
  critical: { bg: "rgba(239,68,68,0.22)", fg: "#fca5a5", border: "rgba(239,68,68,0.5)", label: "CRIT" },
  warn:     { bg: "rgba(245,158,11,0.20)", fg: "#fcd34d", border: "rgba(245,158,11,0.45)", label: "WARN" },
  info:     { bg: "rgba(34,211,238,0.16)", fg: "#67e8f9", border: "rgba(34,211,238,0.4)", label: "INFO" },
};

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtTime(ms) {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

/**
 * Wire the Reactive Signals menu in the Living World dock panel.
 * @param {{ state: () => any, clear: () => any, subscribe: (fn: (s: any) => void) => () => void }} reactive
 */
export function mountReactiveMenu(reactive) {
  const toggleBtn = document.getElementById("btn-reactive-menu");
  const panel = document.getElementById("reactive-signals-panel");
  const pill = document.getElementById("reactive-status-pill");
  const summary = document.getElementById("reactive-driver-summary");
  const activeList = document.getElementById("reactive-active-list");
  const historyList = document.getElementById("reactive-history-list");
  const clearBtn = document.getElementById("btn-reactive-clear");
  if (!toggleBtn || !panel) return;

  let open = false;
  let tickTimer = 0;

  function render(st) {
    const active = st.active || [];
    const driving = st.driving || null;

    if (pill) {
      if (!st.enabled) {
        pill.textContent = "OFF";
        pill.style.background = "var(--w-bg)";
        pill.style.color = "var(--w-dim)";
      } else if (driving) {
        const c = SEV_STYLE[driving.severity] || SEV_STYLE.info;
        pill.textContent = active.length > 1
          ? `${c.label} · ${active.length} ACTIVE`
          : `${c.label} · ${driving.signal}`;
        pill.style.background = c.bg;
        pill.style.color = c.fg;
      } else {
        pill.textContent = "IDLE";
        pill.style.background = "var(--w-bg)";
        pill.style.color = "var(--w-dim)";
      }
    }

    toggleBtn.textContent = active.length > 0 ? `Signals (${active.length})` : "Signals";
    if (!open) return;

    if (summary) {
      summary.textContent = driving
        ? `Driving scene: ${driving.severity.toUpperCase()} · ${driving.signal}`
        : (st.enabled ? "Listening — no active reactions" : "Reactive is off (events still logged)");
    }

    if (activeList) {
      if (active.length === 0) {
        activeList.innerHTML = `<div class="text-[11px] tx-dim italic">No active signals</div>`;
      } else {
        activeList.innerHTML = active.map((item) => {
          const c = SEV_STYLE[item.severity] || SEV_STYLE.info;
          const secs = Math.max(1, Math.ceil(item.remainingMs / 1000));
          const roleBadge = item.driving
            ? `<span class="px-1 py-0.5 rounded text-[9px] font-bold" style="background:${c.bg};color:${c.fg}">DRIVING</span>`
            : `<span class="px-1 py-0.5 rounded text-[9px] tx-dim" style="border:1px solid var(--w-border)">QUEUED</span>`;
          return `<div class="rounded p-1.5 space-y-0.5" style="border:1px solid ${item.driving ? c.border : "var(--w-border)"}">
            <div class="flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="px-1 rounded text-[9px] font-mono font-bold" style="background:${c.bg};color:${c.fg}">${c.label}</span>
                <span class="font-mono font-semibold truncate">${esc(item.signal)}</span>
                ${roleBadge}
              </div>
              <span class="font-mono text-[10px] tx-dim shrink-0">${secs}s</span>
            </div>
            <div class="text-[11px] tx-dim truncate" title="${esc(item.detail)}">${esc(item.source)} · ${esc(item.detail)}</div>
          </div>`;
        }).join("");
      }
    }

    if (historyList) {
      const hist = st.history || [];
      if (hist.length === 0) {
        historyList.innerHTML = `<div class="tx-dim italic">No signals received yet</div>`;
      } else {
        historyList.innerHTML = hist.map((h) => {
          const c = SEV_STYLE[h.severity] || SEV_STYLE.info;
          return `<div class="flex items-center gap-1.5 truncate" title="${esc(h.detail)}">
            <span class="tx-dim shrink-0">${fmtTime(h.time)}</span>
            <span class="shrink-0 font-bold" style="color:${c.fg}">${c.label}</span>
            <span class="truncate">${esc(h.signal)}: ${esc(h.detail)}</span>
          </div>`;
        }).join("");
      }
    }
  }

  function syncTimer() {
    clearInterval(tickTimer);
    tickTimer = 0;
    if (open) {
      tickTimer = setInterval(() => render(reactive.state()), 500);
    }
  }

  toggleBtn.addEventListener("click", () => {
    open = !open;
    panel.classList.toggle("hidden", !open);
    toggleBtn.setAttribute("aria-expanded", String(open));
    toggleBtn.classList.toggle("w-btn-primary", open);
    render(reactive.state());
    syncTimer();
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      reactive.clear();
      render(reactive.state());
    });
  }

  reactive.subscribe(render);
  render(reactive.state());
}
