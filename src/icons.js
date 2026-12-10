// Custom button images live in %APPDATA%\com.local.touchdeck\icons and are
// served by the app as http://tdicon.localhost/<name>.

export function iconUrl(name) {
  const base = window.__TOUCHDECK_ICON_BASE__ ?? "http://tdicon.localhost/";
  return base + encodeURIComponent(name);
}

/** Fill `el` with a button's icon: an uploaded image, else its emoji. */
export function renderIcon(el, btn) {
  el.replaceChildren();
  if (btn?.image) {
    const img = document.createElement("img");
    img.src = iconUrl(btn.image);
    img.alt = "";
    img.draggable = false;
    img.onerror = () => { img.replaceWith(document.createTextNode(btn.icon || "🖼️")); };
    el.append(img);
  } else {
    el.textContent = btn?.icon ?? "";
  }
}
