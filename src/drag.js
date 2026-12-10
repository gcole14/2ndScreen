// Pointer-based drag and drop (mouse, touch and pen). HTML5 drag-and-drop
// doesn't work inside Tauri windows on Windows, and never works with touch.
//
// Items are elements matching `item` with a data-drag attribute. Drop targets
// are any elements with a data-drop attribute. A press that doesn't move past
// `threshold` pixels counts as a tap.

export function enableDrag(root, { item, onDrop, onTap, enabled = () => true, threshold = 8 }) {
  let g = null; // current gesture

  const targetAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("[data-drop]") ?? null;
  };

  const setOver = (t) => {
    if (g.over === t) return;
    g.over?.classList.remove("drop-over");
    g.over = t;
    if (t && t !== g.el) t.classList.add("drop-over");
  };

  const cleanup = () => {
    if (!g) return;
    g.ghost?.remove();
    g.el.classList.remove("drag-src");
    g.over?.classList.remove("drop-over");
    document.body.classList.remove("is-dragging");
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    g = null;
  };

  function move(e) {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (!g.ghost) {
      if (Math.hypot(dx, dy) < threshold) return;
      // start dragging: float a copy of the item under the pointer
      const r = g.el.getBoundingClientRect();
      const ghost = g.el.cloneNode(true);
      ghost.classList.add("drag-ghost");
      ghost.classList.remove("sel", "pressed", "drop-over");
      Object.assign(ghost.style, {
        position: "fixed", left: `${r.left}px`, top: `${r.top}px`,
        width: `${r.width}px`, height: `${r.height}px`, margin: 0,
        pointerEvents: "none", zIndex: 9999,
      });
      document.body.append(ghost);
      g.ghost = ghost;
      g.ox = g.x0 - r.left;
      g.oy = g.y0 - r.top;
      g.el.classList.add("drag-src");
      document.body.classList.add("is-dragging");
    }
    e.preventDefault();
    g.ghost.style.left = `${e.clientX - g.ox}px`;
    g.ghost.style.top = `${e.clientY - g.oy}px`;
    setOver(targetAt(e.clientX, e.clientY));
  }

  function up(e) {
    if (!g || e.pointerId !== g.id) return;
    const { el, ghost } = g;
    const target = ghost ? targetAt(e.clientX, e.clientY) : null;
    cleanup();
    if (ghost) {
      if (target && target !== el) onDrop?.(el, target);
    } else {
      onTap?.(el, e);
    }
  }

  function cancel(e) {
    if (g && e.pointerId === g.id) cleanup();
  }

  root.addEventListener("pointerdown", (e) => {
    if (g || (e.pointerType === "mouse" && e.button !== 0) || !enabled()) return;
    const el = e.target.closest(item);
    if (!el || !root.contains(el) || !el.hasAttribute("data-drag")) return;
    g = { el, id: e.pointerId, x0: e.clientX, y0: e.clientY, ghost: null, over: null };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
  });
}
