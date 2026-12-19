// The strip at the top of every editor: the way between them, and the
// connection to the running game.

const CSS = `
:root { color-scheme: dark; }
select { -webkit-appearance: none; appearance: none; padding-right: 20px !important; background: var(--panel2)
  url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5'%3E%3Cpath d='M0 0l4 5 4-5z' fill='%238b8f99'/%3E%3C/svg%3E") no-repeat right 7px center !important; }
input[type=checkbox] { -webkit-appearance: none; appearance: none; width: 15px; height: 15px; flex: 0 0 15px !important; margin: 0; padding: 0;
  border: 1px solid #5a5f6c; border-radius: 3px; background: var(--panel2); }
input[type=checkbox]:checked { border-color: var(--accent); background: var(--accent)
  url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6l2.5 2.500 4.500-5' fill='none' stroke='%2317181c' stroke-width='2'/%3E%3C/svg%3E") center / 12px no-repeat; }
#bar { grid-area: bar; display: flex; align-items: center; gap: 4px; padding: 0 8px; background: #131418;
  border-bottom: 1px solid var(--line); white-space: nowrap; }
#bar a { color: var(--dim); padding: 5px 12px; border-radius: 5px; text-decoration: none; }
#bar a:hover { color: var(--text); }
#bar a.on { color: var(--text); background: var(--panel2); }
#bar .grow { flex: 1; }
#bar .link { display: flex; align-items: center; gap: 6px; color: var(--dim); font-size: 12px; padding: 0 8px; }
#bar .link::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: #c2554f; }
#bar .link.ok::before { background: #59b87a; }
#bar .link.part::before { background: #e0a33a; }
#bar button { padding: 2px 9px; font-size: 12px; }
#bar button:disabled { opacity: .4; cursor: default; }`;

const $ = id => document.getElementById(id);
export let status = null;
const listeners = [];
/** Call f with the connection's state each time it is looked up. */
export function onStatus(f) { listeners.push(f); if (status) f(status); }

export async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({ error: `the app answered ${r.status}` }));
  if (!r.ok) throw new Error(d.error || d.log || `the app answered ${r.status}`);
  return d;
}

/** Do something in the game; tell how it went with toast. */
export async function game(toast, what, busy) {
  if (busy) toast(busy, 120000);
  try {
    const r = await api("/api/game", what);
    toast(r.ok ? r.log || "Done." : "That didn't work:\n" + r.log, r.ok ? 5000 : 12000);
    refresh();
    return r.ok;
  } catch (e) {
    toast(e.message, 9000);
    return false;
  }
}

async function refresh() {
  try { status = await api("/api/status"); } catch { status = null; }
  const b = status?.bridge, t = status?.terracotta;
  const set = (id, cls, text, title) => { $(id).className = "link " + cls; $(id).textContent = text; $(id).title = title; };
  set("barGame", b?.ok ? b.world ? "ok" : "part" : "", "MC Bridge",
    !status ? "the app's server doesn't answer" : b.ok ? b.world ? `connected: you are at ${b.pos.map(Math.floor).join(" ")}` : "connected, but you aren't in a world" : b.why);
  set("barCode", t?.ok ? "ok" : "", "Terracotta" + (t?.ok && t.plot ? ` · ${t.plot}` : ""), t?.ok ? "connected" : t?.why || "");
  $("barConnect").hidden = !t?.why?.startsWith("needs your permission");
  for (const m of document.querySelectorAll("#bar [data-mode]")) {
    m.disabled = !t?.ok;
    m.classList.toggle("on", t?.mode === m.dataset.mode);
  }
  for (const f of listeners) f(status);
}

/** Put the bar in the page. here: the page's own path. */
export function makeBar(here, toast) {
  document.head.append(Object.assign(document.createElement("style"), { textContent: CSS }));
  const bar = $("bar");
  bar.innerHTML = `
    <a href="/">Animate</a><a href="/scene">Show</a><a href="/build">Build</a><div class="grow"></div>
    <span id="barGame" class="link">MC Bridge</span><span id="barCode" class="link">Terracotta</span>
    <button id="barConnect" hidden title="Asks in the game's chat">Connect</button>
    <button data-mode="PLAY">Play</button><button data-mode="BUILD">Build</button><button data-mode="DEV">Dev</button>`;
  for (const a of bar.querySelectorAll("a")) a.classList.toggle("on", a.getAttribute("href") === here);
  for (const m of bar.querySelectorAll("[data-mode]")) {
    m.title = `Go to ${m.dataset.mode.toLowerCase()} mode in the game`;
    m.onclick = () => game(toast, { do: "mode", mode: m.dataset.mode }, "Switching mode…");
  }
  $("barConnect").onclick = () => game(toast, { do: "connect" });
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 2000);
}
