export const WALK_BINDING = "__z3walk";

// Runs in every frame of the walk tab. Reports what a person did, never what they typed.
export const WALK_PAGE_SCRIPT = `(() => {
  if (window.__z3walkInstalled) return;
  Object.defineProperty(window, "__z3walkInstalled", { value: true });
  const send = (message) => {
    try {
      const binding = window[${JSON.stringify(WALK_BINDING)}];
      if (typeof binding === "function") binding(JSON.stringify(message));
    } catch {}
  };
  const clean = (value, max = 80) => String(value || "").replace(/\\s+/g, " ").trim().slice(0, max);
  const email = /[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+/g;
  const CONTROL = "a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=combobox],[contenteditable=''],[contenteditable=true]";
  const TESTID = "[data-testid],[data-test-id],[data-test]";
  const REGION = "[aria-label],[role=dialog],[role=region],[role=navigation],nav,header,main,aside,form";
  const testid = (el) => el && (el.getAttribute("data-testid") || el.getAttribute("data-test-id") || el.getAttribute("data-test"));
  const describe = (node) => {
    const el = node instanceof Element ? node : node && node.parentElement;
    if (!el) return {};
    const control = el.closest(CONTROL);
    const target = control || el;
    const out = { tag: target.tagName.toLowerCase(), control: !!control };
    const role = target.getAttribute("role");
    if (role) out.role = role;
    const idEl = target.closest(TESTID);
    if (idEl) out.testid = testid(idEl);
    const regionEl = idEl && idEl.parentElement && idEl.parentElement.closest(TESTID);
    if (regionEl) out.region = testid(regionEl);
    const aria = target.getAttribute("aria-label");
    if (aria) out.aria = clean(aria);
    const title = target.getAttribute("title");
    if (title) out.title = clean(title);
    const name = target.getAttribute("name");
    if (name) out.name = clean(name, 40);
    if (target.matches("input,textarea,select,[contenteditable]")) {
      const label = target.labels && target.labels[0];
      const placeholder = target.getAttribute("placeholder");
      if (label) out.label = clean(label.innerText);
      else if (placeholder) out.label = clean(placeholder);
    } else {
      const text = clean(target.innerText || target.textContent).replace(email, "[email]");
      if (text) out.text = text;
    }
    const area = target.parentElement && target.parentElement.closest(REGION);
    const areaName = area && (area.getAttribute("aria-label") || clean((area.querySelector("h1,h2,h3,legend") || {}).innerText, 60));
    if (areaName) out.ctx = clean(areaName, 60);
    return out;
  };
  const pinning = (event) => event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey;
  const swallow = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    addEventListener(type, (event) => { if (pinning(event)) swallow(event); }, true);
  }
  addEventListener("click", (event) => {
    if (pinning(event)) {
      swallow(event);
      const target = event.target instanceof Element ? event.target : null;
      const rect = target ? target.getBoundingClientRect() : { x: event.clientX, y: event.clientY, width: 1, height: 1 };
      send({ cmd: "pin", el: describe(event.target), box: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, vw: innerWidth, url: location.href });
      return;
    }
    send({ ev: "click", x: Math.round(event.clientX), y: Math.round(event.clientY), el: describe(event.target), url: location.href });
  }, true);
  addEventListener("contextmenu", (event) => send({ ev: "rightclick", el: describe(event.target), url: location.href }), true);
  addEventListener("dragstart", (event) => send({ ev: "dragstart", el: describe(event.target), url: location.href }), true);
  addEventListener("drop", (event) => send({ ev: "drop", el: describe(event.target), url: location.href }), true);
  addEventListener("change", (event) => {
    const target = event.target;
    if (target instanceof HTMLSelectElement) {
      const option = target.selectedOptions[0];
      send({ ev: "change", el: describe(target), option: clean(option && option.text).replace(email, "[email]") });
    } else if (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio")) {
      send({ ev: "change", el: describe(target), value: String(target.checked) });
    }
  }, true);
  addEventListener("keydown", (event) => {
    if (!pinning(event)) return;
    if (event.code === "KeyM") { swallow(event); send({ cmd: "note" }); }
    else if (event.code === "KeyN") { swallow(event); send({ cmd: "chapter" }); }
  }, true);
  if (window === window.top) {
    let tz = "";
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
    const ua = navigator.userAgent.match(/Chrome\\/[\\d.]+/);
    send({ ev: "env", viewport: innerWidth + "x" + innerHeight, dpr: devicePixelRatio, ua: ua ? ua[0] : navigator.userAgent.slice(0, 60), lang: navigator.language, tz });
  }
})();`;
