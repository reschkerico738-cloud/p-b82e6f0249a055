const $ = (sel, el = document) => el.querySelector(sel);

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleString("de-DE", {
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  } catch { return iso; }
}

function addr(list) {
  if (!Array.isArray(list) || !list.length) return "—";
  return list.map((a) => a.personal || a.bare_address || a.mailbox || "?").join(", ");
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function gateView(errorMsg) {
  return `
  <div class="gate">
    <div class="gate-box">
      <h1>Mein IServ</h1>
      <p>BBS Landstuhl · geschützte Übersicht</p>
      ${errorMsg ? `<div class="error">${esc(errorMsg)}</div>` : ""}
      <form id="gate-form">
        <div class="row">
          <label for="pw">Seiten-Passwort</label>
          <input id="pw" type="password" autocomplete="current-password" required autofocus />
        </div>
        <button type="submit" style="width:100%">Entsperren</button>
      </form>
      <p class="hint">Das ist <em>nicht</em> dein IServ-Passwort, sondern das Passwort für diese Seite.</p>
    </div>
  </div>`;
}

function skeletons() {
  return `<div class="card span2"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>`;
}

function mailItems(items) {
  if (!items?.length) return `<div class="empty">Keine Mails.</div>`;
  return items.map((m) => `
    <div class="item ${m.read ? "" : "unread"}">
      <div class="title">${m.read ? "" : '<span class="dot"></span>'}${esc(m.subject || "(kein Betreff)")}</div>
      <div class="meta">
        <span>${esc(addr(m.from))}</span>
        <span>${esc(fmtDate(m.date))}</span>
        ${m.attachmentCount ? `<span class="tag">${m.attachmentCount} Anhang</span>` : ""}
      </div>
    </div>`).join("");
}

function notifItems(items) {
  if (!items?.length) return `<div class="empty">Keine Benachrichtigungen.</div>`;
  return items.map((n) => `
    <div class="item">
      <div class="title">${esc(n.title || n.message || "Hinweis")}</div>
      <div class="meta">
        <span>${esc(n.content || n.message || "")}</span>
        <span>${esc(fmtDate(n.date || n.publishAt))}</span>
      </div>
    </div>`).join("");
}

function exerciseItems(items, hint) {
  if (!items?.length) return `<div class="empty">${esc(hint || "Keine aktuellen Aufgaben.")}</div>`;
  return items.map((e) => `
    <div class="item">
      <div class="title">${esc(e.title)}</div>
      <div class="meta">
        <span>Abgabe: ${esc(e.due || "—")}</span>
        ${e.tags ? `<span class="tag task">${esc(e.tags)}</span>` : ""}
      </div>
    </div>`).join("");
}

function calItems(events) {
  if (!events?.length) return `<div class="empty">Keine kommenden Termine.</div>`;
  return events.map((ev) => {
    const title = ev.title || ev.subject || ev.summary || "(Termin)";
    const start = ev.start || ev.startDate || ev.begin || "";
    const loc = ev.location || "";
    return `
    <div class="item">
      <div class="title">${esc(title)}</div>
      <div class="meta">
        <span>${esc(fmtDate(start) || start)}</span>
        ${loc ? `<span>${esc(loc)}</span>` : ""}
      </div>
    </div>`;
  }).join("");
}

function dashView(d) {
  const b = d.badges || {};
  return `
  <div class="app">
    <div class="top">
      <div class="brand">
        <h1>Mein IServ</h1>
        <div class="sub">${esc(d.username)} · bbs-l.schule</div>
      </div>
      <div class="toolbar">
        <button class="secondary" id="btn-refresh">Aktualisieren</button>
        <button class="secondary" id="btn-lock">Sperren</button>
      </div>
    </div>
    <div class="badges" style="margin-bottom:1rem">
      <span class="pill">Mail <strong>${b.mail ?? 0}</strong></span>
      <span class="pill">Messenger <strong>${b.messenger ?? 0}</strong></span>
      <span class="pill">Umfragen <strong>${b.poll ?? 0}</strong></span>
      <span class="pill">Stand <strong>${esc(fmtDate(d.fetchedAt))}</strong></span>
    </div>
    <div class="grid">
      <section class="card">
        <header><h2><span class="tag mail">Mail</span> Posteingang</h2><span class="pill">${d.mailTotal ?? 0}</span></header>
        <div class="body">${mailItems(d.mail)}</div>
      </section>
      <section class="card">
        <header><h2><span class="tag">Hinweis</span> Benachrichtigungen</h2></header>
        <div class="body">${notifItems(d.notifications)}</div>
      </section>
      <section class="card">
        <header><h2><span class="tag task">Aufgaben</span> Aktuell</h2></header>
        <div class="body">${exerciseItems(d.exercises, d.exercisesHint)}</div>
      </section>
      <section class="card">
        <header><h2><span class="tag cal">Kalender</span> Demnächst</h2></header>
        <div class="body">${calItems(d.upcoming)}</div>
      </section>
      <section class="card span2">
        <header><h2>Meine Kalender</h2></header>
        <div class="body" style="padding: .8rem 1rem; display:flex; gap:.5rem; flex-wrap:wrap">
          ${(d.calendars || []).map((c) =>
            `<span class="pill" style="border-color:${esc(c.color)}"><strong>${esc(c.label)}</strong></span>`
          ).join("") || '<span class="empty">Keine Kalenderquellen.</span>'}
        </div>
      </section>
    </div>
    <p class="footer">Daten kommen live von IServ · Seite ist passwortgeschützt · nicht öffentlich indexiert</p>
  </div>`;
}

const root = $("#app");

async function showGate(msg) {
  root.innerHTML = gateView(msg);
  $("#gate-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = $("#pw").value;
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    try {
      await api("/api/unlock", { method: "POST", body: JSON.stringify({ password }) });
      await showDash();
    } catch (err) {
      showGate(err.message || "Fehler");
    }
  });
}

async function showDash() {
  root.innerHTML = `<div class="app"><div class="top"><div class="brand"><h1>Mein IServ</h1><div class="sub">Lade…</div></div></div><div class="grid">${skeletons()}</div></div>`;
  try {
    const d = await api("/api/dashboard");
    root.innerHTML = dashView(d);
    $("#btn-refresh")?.addEventListener("click", () => showDash());
    $("#btn-lock")?.addEventListener("click", async () => {
      await api("/api/lock", { method: "POST" }).catch(() => {});
      // lock returns redirect; force gate
      showGate();
    });
  } catch (err) {
    if (err.status === 401 || err.data?.gate) return showGate();
    root.innerHTML = `<div class="app"><div class="error">${esc(err.message)}</div>
      <button id="retry">Nochmal</button></div>`;
    $("#retry")?.addEventListener("click", () => showDash());
  }
}

(async function boot() {
  try {
    const st = await api("/api/status");
    if (!st.unlocked) return showGate();
    return showDash();
  } catch {
    return showGate();
  }
})();
