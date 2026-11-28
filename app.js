import { firebaseConfig, emailjsConfig } from './config.js';
import { openStore } from './store.js';
import { newKeyPair, sealFor, openBox, sha256 } from './crypto.js';

// ── Helfer ──────────────────────────────────────────────────────────────────
const app = document.getElementById('app');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ls = {
  get(k, f = null) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch { return f; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const ABC = 'abcdefghijkmnpqrstuvwxyz23456789';
const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ABC[b % ABC.length]).join('');
const slug = (s) =>
  s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'wichteln';
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const fmtDate = (d) => {
  if (!d) return '';
  const dt = new Date(d + 'T12:00:00');
  return isNaN(dt) ? d : dt.toLocaleDateString('de-CH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
};
const nl2br = (s) => esc(s).replace(/\n/g, '<br>');

const BASE = location.origin + location.pathname;
const groupLink = (gid) => `${BASE}?g=${gid}`;
const personalLink = (gid, me) => `${groupLink(gid)}#p=${me.mid}.${me.d}`;
const adminLink = (gid, key) => `${groupLink(gid)}#admin=${key}`;
const waLink = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
const mailLink = ({ to = '', bcc = '', subject, body }) =>
  `mailto:${encodeURIComponent(to)}?${bcc ? `bcc=${bcc.split(',').map(encodeURIComponent).join(',')}&` : ''}subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

let toastTimer;
function toast(msg, kind = 'ok') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.dataset.kind = kind;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3600);
}

// Neu zeichnen, ohne dass Eingaben, Fokus oder geöffnete Bereiche verloren gehen
function paint(html) {
  const vals = {};
  app.querySelectorAll('input[id], textarea[id], select[id]').forEach((el) => {
    if (!el.readOnly && el.type !== 'hidden') vals[el.id] = el.value;
  });
  const open = [...app.querySelectorAll('details[id]')].map((d) => [d.id, d.open]);
  const active = document.activeElement;
  const focusId = active?.id;
  let sel = null;
  try { sel = [active.selectionStart, active.selectionEnd]; } catch {}
  app.innerHTML = html;
  for (const [id, v] of Object.entries(vals)) {
    const el = document.getElementById(id);
    if (el && !el.readOnly) el.value = v;
  }
  for (const [id, o] of open) { const d = document.getElementById(id); if (d) d.open = o; }
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) { el.focus({ preventScroll: true }); try { if (sel?.[0] != null) el.setSelectionRange(...sel); } catch {} }
  }
}

function rememberGroup(gid, name) {
  const list = ls.get('wichtel:groups', []).filter((g) => g.gid !== gid);
  list.unshift({ gid, name });
  ls.set('wichtel:groups', list.slice(0, 12));
}

async function sendMail(to_email, to_name, subject, message, html) {
  if (!emailjsConfig) return false;
  try {
    const r = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: emailjsConfig.serviceId,
        template_id: emailjsConfig.templateId,
        user_id: emailjsConfig.publicKey,
        template_params: { to_email, to_name, subject, message, message_html: html || esc(message).replace(/\n/g, '<br>') },
      }),
    });
    return r.ok;
  } catch { return false; }
}

const MAIL_NOTE = 'Schön, dass du dieses Jahr beim Wichteln dabei bist! Bei einigen von uns ist der persönliche Link zur Wichtel-Seite leider verloren gegangen. Darum haben wir die Lose nochmals neu gezogen, und du bekommst deinen Wichtel diesmal ganz einfach per E-Mail.';

// E-Mail "Du beschenkst …": grosse Schrift, Name als Blickfang, Wunschzettel im Zettel-Look
function drawMail(g, m, r, rid, note) {
  const link = `${groupLink(S.gid)}#w=${rid}`;
  const facts = [g.budget && `Budget: CHF ${g.budget}`, g.date && `Bescherung: ${fmtDate(g.date)}`].filter(Boolean);
  const text = [
    `Hallo ${m.name}`, '', note, '', 'Du beschenkst:', '', `    ${r.name}`, '',
    `Wunschzettel von ${r.name}: ${r.wish || 'noch keine Wünsche eingetragen'}`,
    ...facts, '', `Pssst, nicht verraten! Den aktuellen Wunschzettel von ${r.name} findest du jederzeit hier:\n${link}`,
    '', 'Frohe Weihnachten und viel Spass beim Schenken!',
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  const P = (inner, style = '') => `<p style="margin:0 0 18px;${style}">${inner}</p>`;
  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:1.55;color:#14212b;max-width:560px;">
  ${P(`Hallo ${esc(m.name)}`, 'font-size:22px;font-weight:bold;')}
  ${note ? P(nl2br(note)) : ''}
  <div style="background:#fbf7ee;border:2px dashed #d6c39c;border-radius:10px;padding:22px 24px;margin:6px 0 22px;">
    <div style="font-size:14px;letter-spacing:2px;text-transform:uppercase;font-weight:bold;color:#8a1230;">Du beschenkst</div>
    <div style="font-size:36px;line-height:1.2;font-weight:bold;color:#b0173c;margin:6px 0 16px;">${esc(r.name)}</div>
    <div style="font-size:16px;font-weight:bold;color:#2a1f12;">Wunschzettel von ${esc(r.name)}</div>
    <div style="font-size:18px;color:#2a1f12;">${r.wish ? nl2br(r.wish) : '<span style="color:#6b5a44;">Noch keine Wünsche eingetragen. Schau später auf der Wichtel-Seite nach.</span>'}</div>
  </div>
  ${facts.length ? P(facts.map(esc).join('<br>'), 'font-size:17px;') : ''}
  ${P(`Pssst, nicht verraten! 🤫 Den aktuellen Wunschzettel von ${esc(r.name)} findest du jederzeit <a href="${esc(link)}" style="color:#b0173c;font-weight:bold;">hier auf der Wichtel-Seite</a>.`)}
  ${P('Frohe Weihnachten und viel Spass beim Schenken! 🎄')}
</div>`;
  return { text, html };
}

// Zufällige Zuteilung ohne Selbstbeschenkung und unter Beachtung der Ausschlüsse
function derange(ids, exclusions) {
  const bad = new Set(exclusions.flatMap(([a, b]) => [`${a}>${b}`, `${b}>${a}`]));
  const rnd = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
  for (let t = 0; t < 20000; t++) {
    const r = ids.slice();
    for (let i = r.length - 1; i > 0; i--) { const j = rnd(i + 1); [r[i], r[j]] = [r[j], r[i]]; }
    if (ids.every((g, i) => r[i] !== g && !bad.has(`${g}>${r[i]}`))) return Object.fromEntries(ids.map((g, i) => [g, r[i]]));
  }
  return null;
}

const demoBanner = (store) =>
  store.demo
    ? `<div class="demo" role="note"><strong>Demo-Modus.</strong> Alles wird nur in diesem Browser gespeichert. Damit sich die Familie anmelden kann, Firebase in <code>config.js</code> eintragen (Anleitung im README).</div>`
    : '';

const store = await openStore(firebaseConfig);

// ── Startseite: neue Runde erstellen ────────────────────────────────────────
function renderHome() {
  const known = ls.get('wichtel:groups', []);
  const nextXmas = `${new Date().getMonth() === 11 && new Date().getDate() > 24 ? new Date().getFullYear() + 1 : new Date().getFullYear()}-12-24`;
  paint(`
    ${demoBanner(store)}
    <header class="hero">
      <p class="eyebrow">Wichteln · Familie</p>
      <h1>Lose ziehen,<br>ohne Hut.</h1>
      <p class="lede">Erstelle eine Wichtelrunde und schick den Link in den Familien-Chat. Alle melden sich mit ihrer E-Mail an. Nach der Auslosung sieht jede Person nur, wen sie selbst beschenkt.</p>
    </header>

    <ol class="steps">
      <li><span>Runde erstellen</span><small>Name, Datum, Budget</small></li>
      <li><span>Link per WhatsApp teilen</span><small>Alle tragen Namen &amp; E-Mail ein</small></li>
      <li><span>Auslosen</span><small>Jedes Los ist verschlüsselt</small></li>
    </ol>

    <form class="card" data-form="create" autocomplete="off">
      <h2>Neue Wichtelrunde</h2>
      <label for="c-name">Name der Runde</label>
      <input id="c-name" name="gname" required maxlength="60" placeholder="z. B. Familie Moser – Weihnachten ${new Date(nextXmas).getFullYear()}">
      <div class="row">
        <div><label for="c-date">Bescherung am</label><input id="c-date" name="date" type="date" value="${nextXmas}"></div>
        <div><label for="c-budget">Budget pro Geschenk</label><div class="affix"><span>CHF</span><input id="c-budget" name="budget" inputmode="decimal" placeholder="30"></div></div>
      </div>
      <label for="c-note">Nachricht an alle <span class="opt">optional</span></label>
      <textarea id="c-note" name="note" rows="3" maxlength="600" placeholder="Wir treffen uns bei Oma, Geschenke bitte eingepackt mitbringen."></textarea>
      <button class="btn primary" type="submit">Runde erstellen</button>
    </form>

    ${known.length ? `
      <section class="card quiet">
        <h2>Deine Runden auf diesem Gerät</h2>
        <ul class="known">${known.map((g) => `<li><a href="${esc(groupLink(g.gid))}">${esc(g.name)}</a></li>`).join('')}</ul>
      </section>` : ''}
  `);
}

async function createGroup(form) {
  const f = form.elements;
  const name = f.gname.value.trim();
  if (!name) return toast('Bitte gib der Runde einen Namen.', 'err');
  const key = rand(18);
  const data = {
    name,
    date: f.date.value,
    budget: f.budget.value.trim(),
    note: f.note.value.trim(),
    adminHash: await sha256(key),
    createdAt: Date.now(),
    members: {},
    results: {},
    exclusions: [],
    drawnAt: null,
    shortLink: '',
  };
  form.querySelector('button').disabled = true;
  for (let i = 0; i < 4; i++) {
    const id = `${slug(name)}-${rand(4)}`;
    try {
      await store.create(id, data);
      ls.set(`wichtel:admin:${id}`, key);
      rememberGroup(id, name);
      location.href = `${groupLink(id)}#admin=${key}&neu=1`;
      return;
    } catch (e) {
      if (e.message !== 'exists') {
        form.querySelector('button').disabled = false;
        return toast(`Speichern fehlgeschlagen: ${e.message}`, 'err');
      }
    }
  }
}

// ── Wichtelrunde ────────────────────────────────────────────────────────────
const S = { gid: null, g: null, me: null, user: null, authReady: false, authMode: 'signup', showAuth: false, synced: null, adminKey: null, isAdmin: false, plain: null, plainCt: null, plainD: null, decryptErr: false, fresh: false, confirm: null };

// Alles, was vom Konto und von der Runde abhängt, nacheinander abarbeiten (sonst entstehen doppelte Schlüssel)
let chain = Promise.resolve();
function refresh() {
  chain = chain
    .then(async () => {
      if (!S.g) return;
      await resolveMe();
      await decryptMine();
      await helpRecover();
      renderGroup();
    })
    .catch((e) => toast(`Das hat nicht geklappt: ${e.message}`, 'err'));
}

async function initGroup(id) {
  S.gid = id;
  const h = new URLSearchParams(location.hash.slice(1));
  const p = h.get('p');
  if (p && p.includes('.')) { const [mid, d] = p.split('.'); ls.set(`wichtel:me:${id}`, { mid, d }); }
  if (h.get('admin')) ls.set(`wichtel:admin:${id}`, h.get('admin'));
  S.fresh = h.get('neu') === '1';
  S.wishFor = h.get('w');
  // Geheimnisse aus der Adresszeile entfernen, damit niemand versehentlich seinen Link weiterleitet
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);

  S.adminKey = ls.get(`wichtel:admin:${id}`);
  S.authMode = ls.get('wichtel:hasAccount') ? 'login' : 'signup';
  store.auth.onChange((u) => {
    S.user = u;
    S.authReady = true;
    if (u) ls.set('wichtel:hasAccount', true);
    refresh();
  });
  paint(`${demoBanner(store)}<p class="loading">Wichtelrunde wird geladen…</p>`);

  store.watch(id, async (g, err) => {
    if (err) return paint(`<section class="card"><h2>Verbindung fehlgeschlagen</h2><p>${esc(err.message)}</p></section>`);
    if (!g) return paint(`${demoBanner(store)}<section class="card"><h2>Diese Wichtelrunde gibt es nicht</h2><p>Prüfe den Link oder frag die Person, die dich eingeladen hat.</p><a class="btn" href="${esc(BASE)}">Eigene Runde erstellen</a></section>`);
    S.g = g;
    S.isAdmin = !!S.adminKey && (await sha256(S.adminKey)) === g.adminHash;
    if (S.isAdmin) rememberGroup(id, g.name);
    refresh();
  });
}

// Wer bin ich in dieser Runde? Mit Konto: Eintrag mit meiner uid bzw. E-Mail, Schlüssel aus keys/{uid}.
// Ohne Konto: alter persönlicher Link, der in diesem Browser gespeichert ist.
async function resolveMe() {
  const g = S.g;
  const u = S.user;
  let me = ls.get(`wichtel:me:${S.gid}`);
  if (me && !g.members?.[me.mid]) { ls.del(`wichtel:me:${S.gid}`); me = null; }
  if (u) {
    const entries = Object.entries(g.members || {});
    const hit = entries.find(([, m]) => m.uid === u.uid) || entries.find(([, m]) => !m.uid && m.email === u.email);
    if (!hit) me = null;
    else {
      const [mid, m] = hit;
      if (S.synced !== `${mid}:${m.pub.x}`) {
        const patch = {};
        let x = m.pub.x;
        const k = await store.getKey(u.uid, S.gid);
        if (k && k.mid === mid && k.x === x) me = { mid, d: k.d };
        else if (!k && me?.mid === mid) await store.setKey(u.uid, S.gid, { mid, d: me.d, x }); // alten Link ins Konto übernehmen
        else {
          // Kein passender Schlüssel (Link verloren): neuen erzeugen. Nach der Auslosung braucht es dann eine neue Auslosung.
          const { pub, secret } = await newKeyPair();
          await store.setKey(u.uid, S.gid, { mid, d: secret, x: pub.x });
          me = { mid, d: secret };
          x = pub.x;
          patch[`members.${mid}.pub`] = pub;
          if (g.drawnAt && !g.mailedAt) patch[`members.${mid}.relinkedAt`] = Date.now();
        }
        if (m.uid !== u.uid) patch[`members.${mid}.uid`] = u.uid;
        S.synced = `${mid}:${x}`;
        ls.set(`wichtel:me:${S.gid}`, me);
        if (Object.keys(patch).length) await store.update(S.gid, patch);
      }
    }
  }
  S.me = me;
  if (me) { S.showAuth = false; rememberGroup(S.gid, g.name); }
}

// Los verloren: Schlüssel wurde nach der Auslosung ersetzt (nur bei Auslosung ohne E-Mail)
const recoverCount = (g, id) => Math.min((g.recover?.[id] || []).length, Object.keys(g.results || {}).length - 1);
const recoverDone = (g, id) => recoverCount(g, id) >= Object.keys(g.results || {}).length - 1;
const isLost = (g, id) => !!(g.drawnAt && !g.mailedAt && g.results?.[id] && g.members[id]?.relinkedAt > g.drawnAt);

async function decryptMine() {
  S.recovering = null;
  if (S.me && isLost(S.g, S.me.mid)) return recoverMine();
  const box = S.me && S.g.results?.[S.me.mid];
  if (!box) { S.plain = null; S.plainCt = null; S.decryptErr = false; return; }
  if (S.plainCt === box.ct && S.plainD === S.me.d) return;
  S.plainD = S.me.d;
  try {
    S.plain = await openBox(box, S.g.members[S.me.mid].pub, S.me.d);
    S.decryptErr = false;
  } catch {
    S.plain = null;
    S.decryptErr = true;
  }
  S.plainCt = box.ct;
}

// Wiederherstellung: Alle anderen schicken (verschlüsselt, ohne Absender) an die verlorene Person,
// wen sie selbst beschenken. Jede Person wird genau einmal beschenkt – wer übrig bleibt, ist ihr Wichtel.
async function recoverMine() {
  const g = S.g;
  const me = S.me;
  const pub = g.members[me.mid].pub;
  const taken = new Set();
  for (const box of g.recover?.[me.mid] || []) {
    try { taken.add(await openBox(box, pub, me.d)); } catch {} // Beiträge für einen älteren Schlüssel ignorieren
  }
  const ids = Object.keys(g.results);
  const left = ids.filter((id) => id !== me.mid && !taken.has(id));
  S.decryptErr = false;
  if (left.length === 1 && g.members[left[0]]) {
    S.plain = left[0];
    S.plainCt = `rec:${g.drawnAt}:${pub.x}`;
  } else {
    S.plain = null;
    S.plainCt = null;
    S.recovering = { have: Math.min(taken.size, ids.length - 1), need: ids.length - 1 };
  }
}

async function helpRecover() {
  const g = S.g;
  if (!S.me || !S.plain || isLost(g, S.me.mid)) return;
  for (const id of Object.keys(g.results || {})) {
    if (id === S.me.mid || !isLost(g, id)) continue;
    const flag = `wichtel:helped:${S.gid}:${g.drawnAt}:${S.me.mid}:${id}:${g.members[id].pub.x}`;
    if (ls.get(flag)) continue;
    ls.set(flag, true);
    await store.update(S.gid, { [`recover.${id}`]: store.union(await sealFor(g.members[id].pub, S.plain)) });
  }
}

// Gästeliste ↔ Anmeldungen: zuerst über guestId, sonst über den gleichen Namen
// (so werden auch Personen erkannt, die sich vor dem Anlegen der Liste angemeldet haben)
function guestMatches(g) {
  const members = Object.entries(g.members || {});
  const norm = (s) => String(s).trim().toLowerCase();
  const used = new Set();
  const map = {};
  for (const gu of g.guests || []) {
    const hit = members.find(([, m]) => m.guestId === gu.id);
    if (hit) { map[gu.id] = hit[0]; used.add(hit[0]); }
  }
  for (const gu of g.guests || []) {
    if (map[gu.id]) continue;
    const hit = members.find(([id, m]) => !used.has(id) && !m.guestId && norm(m.name) === norm(gu.name));
    if (hit) { map[gu.id] = hit[0]; used.add(hit[0]); }
  }
  return map;
}

function syncJoin() {
  const sel = document.getElementById('j-guest');
  const wrap = document.getElementById('j-name-wrap');
  if (sel && wrap) wrap.hidden = sel.value !== 'other';
}

function renderGroup() {
  const g = S.g;
  const members = Object.entries(g.members || {}).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
  const drawn = !!g.drawnAt;
  const guests = g.guests || [];
  const match = guestMatches(g);
  const claimed = guests.filter((gu) => match[gu.id]).length;
  document.title = `${g.name} · Wichteln`;
  paint(`
    ${demoBanner(store)}
    <header class="group-head">
      <p class="eyebrow">${drawn ? 'Ausgelost' : 'Anmeldung offen'}</p>
      <h1>${esc(g.name)}</h1>
      <dl class="facts">
        ${g.date ? `<div><dt>Bescherung</dt><dd>${esc(fmtDate(g.date))}</dd></div>` : ''}
        ${g.budget ? `<div><dt>Budget</dt><dd class="num">CHF ${esc(g.budget)}</dd></div>` : ''}
        <div><dt>Dabei</dt><dd class="num">${guests.length ? `${claimed} von ${guests.length} angemeldet` : `${members.length} ${members.length === 1 ? 'Person' : 'Personen'}`}</dd></div>
      </dl>
      ${g.note ? `<p class="note">${nl2br(g.note)}</p>` : ''}
    </header>
    ${S.isAdmin && S.fresh ? freshHtml() : ''}
    ${S.wishFor && g.members?.[S.wishFor] ? wishCardHtml(g.members[S.wishFor]) : ''}
    ${S.me ? `${S.showAuth && !S.user ? authHtml(drawn) : ''}${meHtml(g, drawn)}`
      : !S.authReady ? ''
      : !S.user ? authHtml(drawn)
      : drawn ? notInRoundHtml()
      : joinHtml(g, match)}
    ${membersHtml(g, members, match)}
    ${S.isAdmin ? adminHtml(g, members, drawn, match) : ''}
    <footer class="foot"><a href="${esc(BASE)}">Eigene Wichtelrunde erstellen</a></footer>
  `);
  syncJoin();
}

function wishCardHtml(r) {
  return `
    <section class="card wishcard">
      <p class="eyebrow">Wunschzettel</p>
      <h2>${esc(r.name)}</h2>
      ${r.wish ? `<p>${nl2br(r.wish)}</p>` : '<p class="muted">Noch keine Wünsche eingetragen. Schau später nochmals vorbei.</p>'}
      <p class="hint">Hier siehst du immer den aktuellen Stand.</p>
    </section>`;
}

function freshHtml() {
  return `
    <section class="card callout">
      <h2>Deine Runde steht</h2>
      <p>Speichere zuerst deinen <strong>Admin-Link</strong>. Nur damit kannst du später auf einem anderen Gerät auslosen und Personen verwalten.</p>
      <div class="linkbox"><input id="adm-link-fresh" readonly value="${esc(adminLink(S.gid, S.adminKey))}"><button class="btn" data-act="copy" data-text="${esc(adminLink(S.gid, S.adminKey))}">Kopieren</button></div>
      <p class="hint">Danach unten bei <em>Organisation</em> den Einladungslink per WhatsApp teilen. Wenn du selbst mitmachst, melde dich gleich hier an.</p>
      <button class="btn ghost" data-act="dismiss-fresh">Erledigt</button>
    </section>`;
}

function joinHtml(g, match) {
  const guests = g.guests || [];
  const open = guests.filter((gu) => !match[gu.id]);
  return `
    <form class="card" data-form="join" autocomplete="on">
      <h2>Trag dich ein</h2>
      <p class="sub">Nach der Auslosung erfährst du hier, wen du beschenkst.</p>
      ${guests.length ? `
      <label for="j-guest">Wer bist du?</label>
      <select id="j-guest" name="guest">
        <option value="">Bitte wählen…</option>
        ${open.map((gu) => `<option value="${gu.id}">${esc(gu.name)}</option>`).join('')}
        <option value="other">Ich stehe nicht auf der Liste</option>
      </select>` : ''}
      <div id="j-name-wrap" class="field"${guests.length ? ' hidden' : ''}>
        <label for="j-name">Dein Name</label>
        <input id="j-name" name="who" maxlength="40" autocomplete="given-name" placeholder="Vorname">
      </div>
      <p class="hint">Angemeldet als <strong>${esc(S.user.email)}</strong></p>
      <label for="j-wish">Dein Wunschzettel <span class="opt">optional</span></label>
      <textarea id="j-wish" name="wish" rows="3" maxlength="800" placeholder="Bücher von Martin Suter, warme Socken (Grösse 39), etwas Selbstgemachtes"></textarea>
      <p class="hint">Den Wunschzettel sieht nur die Person, die dich zieht. Du kannst ihn später noch ändern.</p>
      <button class="btn primary" type="submit">Anmelden</button>
    </form>`;
}

function authHtml(drawn) {
  const signup = S.authMode === 'signup';
  return `
    <form class="card" data-form="auth" autocomplete="on">
      <h2>${signup ? (drawn ? 'Konto erstellen' : 'Mach mit') : 'Anmelden'}</h2>
      <p class="sub">${signup
        ? `Erstelle ein Konto mit deiner E-Mail und einem Passwort. Damit siehst du ${drawn ? 'dein Los' : 'nach der Auslosung dein Los'} auf jedem Handy und Computer.${Object.keys(S.g.members || {}).length ? ' Schon eingetragen? Nimm die gleiche E-Mail wie bei der Anmeldung.' : ''}`
        : `Mit deiner E-Mail und deinem Passwort.${drawn ? (S.g.mailedAt ? ' Danach kannst du deinen eigenen Wunschzettel bearbeiten. Deinen Wichtel hast du per E-Mail bekommen.' : ' Danach siehst du dein Los.') : ''}`}</p>
      <label for="a-email">E-Mail</label>
      <input id="a-email" name="email" type="email" required autocomplete="email" placeholder="name@beispiel.ch">
      <label for="a-pass">Passwort${signup ? ' <span class="opt">mindestens 6 Zeichen</span>' : ''}</label>
      <input id="a-pass" name="password" type="password" required minlength="6" autocomplete="${signup ? 'new-password' : 'current-password'}">
      <button class="btn primary" type="submit">${signup ? 'Konto erstellen' : 'Anmelden'}</button>
      <p class="switch">${signup
        ? 'Schon ein Konto? <button type="button" class="link-btn" data-act="auth-mode" data-mode="login">Anmelden</button>'
        : 'Neu hier? <button type="button" class="link-btn" data-act="auth-mode" data-mode="signup">Konto erstellen</button> · <button type="button" class="link-btn" data-act="reset-pw">Passwort vergessen?</button>'}</p>
    </form>`;
}

function notInRoundHtml() {
  return `
    <section class="card">
      <h2>Die Lose sind schon gezogen</h2>
      <p>Mit <strong>${esc(S.user.email)}</strong> ist in dieser Runde niemand eingetragen. Wenn du dich mit einer anderen E-Mail eingetragen hast, melde dich damit an.</p>
      <button class="btn" data-act="logout">Abmelden</button>
    </section>`;
}

function personalLinkHtml(g, me, prominent) {
  const link = personalLink(S.gid, me);
  const text = `Mein persönlicher Wichtel-Link für „${g.name}“ (nicht weitergeben):\n${link}`;
  const email = g.members[me.mid].email;
  const inner = `
      <p class="sub">Mit diesem Link siehst du nach der Auslosung deinen Wichtel, auch auf einem anderen Gerät. Er gehört nur dir. Bitte nicht in den Familien-Chat schicken.</p>
      <div class="linkbox"><input id="me-link" readonly value="${esc(link)}"><button class="btn" data-act="copy" data-text="${esc(link)}">Kopieren</button></div>
      <div class="actions">
        ${emailjsConfig ? '' : `<a class="btn" href="${esc(mailLink({ to: email, subject: `Mein Wichtel-Link: ${g.name}`, body: text }))}">An mich mailen</a>`}
        <a class="btn" href="${esc(waLink(text))}" target="_blank" rel="noopener">An mich per WhatsApp</a>
      </div>`;
  return prominent
    ? `<div class="keep">${inner}</div>`
    : `<details id="d-mylink" class="keep-fold"><summary>Mein persönlicher Link</summary>${inner}</details>`;
}

function meHtml(g, drawn) {
  const m = g.members[S.me.mid];
  let draw = '';
  if (drawn && S.plain && g.members[S.plain]) {
    const r = g.members[S.plain];
    const revealed = ls.get(`wichtel:seen:${S.gid}:${S.plainCt}`, false);
    draw = revealed
      ? `<div class="lot open" aria-live="polite">
           <p class="eyebrow">Du beschenkst</p>
           <p class="lot-name">${esc(r.name)}</p>
           <div class="wish"><h3>Wunschzettel von ${esc(r.name)}</h3>${r.wish ? `<p>${nl2br(r.wish)}</p>` : '<p class="muted">Noch keine Wünsche eingetragen. Schau später nochmals vorbei.</p>'}</div>
           ${g.budget ? `<p class="hint">Budget: CHF ${esc(g.budget)}${g.date ? ` · Bescherung ${esc(fmtDate(g.date))}` : ''}</p>` : ''}
         </div>`
      : `<button class="lot closed" data-act="reveal"><span class="fold">Dein Los</span><span class="tap">Antippen zum Aufdecken</span></button>`;
  } else if (drawn && g.mailedAt) {
    draw = `<div class="card warn"><p>Deinen Wichtel hast du per E-Mail bekommen. Schau in deinem Postfach nach „Dein Wichtel“, auch im Spam-Ordner.</p></div>`;
  } else if (drawn && m.relinkedAt > g.drawnAt) {
    draw = S.recovering
      ? `<div class="card warn"><p><strong>Dein Los wird wiederhergestellt.</strong> ${S.recovering.have} von ${S.recovering.need} anderen haben die Wichtel-Seite schon geöffnet. Sobald alle anderen einmal auf der Seite waren, erscheint hier dein Wichtel. Nur du kannst ihn sehen.</p></div>`
      : `<div class="card warn"><p>Dein Konto ist eingerichtet. Dein Los erscheint hier, sobald die Organisation neu ausgelost hat.</p></div>`;
  } else if (drawn && S.decryptErr) {
    draw = `<div class="card warn"><p>Dein Los liess sich nicht öffnen. Bitte die Organisation, neu auszulosen.</p></div>`;
  } else if (drawn) {
    draw = `<div class="card warn"><p>Du hast dich nach der Auslosung angemeldet. Bitte die Organisatorin oder den Organisator, nochmals auszulosen.</p></div>`;
  }
  return `
    <section class="card me">
      <div class="me-head">
        <h2>${drawn ? `Hallo ${esc(m.name)}` : `Du bist dabei, ${esc(m.name)}`}</h2>
        <button class="link-btn" data-act="logout">${S.user ? 'Abmelden' : `Nicht ${esc(m.name)}?`}</button>
      </div>
      ${S.user ? `<p class="hint">Angemeldet als ${esc(S.user.email)}</p>` : ''}
      ${drawn ? draw : `<p class="waiting">Die Lose sind noch nicht gezogen. Du bekommst Bescheid, sobald es so weit ist.</p>`}
      <form data-form="wish" class="wish-form">
        <label for="w-wish">Dein Wunschzettel</label>
        <textarea id="w-wish" name="wish" rows="3" maxlength="800" placeholder="Was würde dich freuen?">${esc(m.wish || '')}</textarea>
        <button class="btn" type="submit">Wunschzettel speichern</button>
      </form>
      ${S.user ? '' : `
      <p class="hint">Tipp: <button class="link-btn inline-link" data-act="want-account">Konto mit deiner E-Mail erstellen</button>, dann siehst du dein Los auf jedem Gerät, ohne Link.</p>
      ${personalLinkHtml(g, S.me, false)}`}
    </section>`;
}

function membersHtml(g, members, match) {
  const guests = g.guests || [];
  if (!members.length && !guests.length) return `<section class="card quiet"><h2>Noch niemand angemeldet</h2><p class="muted">Sobald sich jemand einträgt, erscheint der Name hier.</p></section>`;
  const chip = (name, mid) => {
    const self = mid && S.me?.mid === mid;
    return `<li class="${mid ? '' : 'pending'}${self ? ' self' : ''}">${esc(name)}${self ? ' <small>(du)</small>' : mid ? '' : ' <small>offen</small>'}</li>`;
  };
  const matched = new Set(Object.values(match));
  const extras = members.filter(([id]) => !matched.has(id));
  const open = guests.filter((gu) => !match[gu.id]).length;
  return `
    <section class="card quiet">
      <h2>Wer ist dabei</h2>
      ${guests.length && !g.drawnAt ? `<p class="sub">${open ? `Noch ${open} ${open === 1 ? 'Person' : 'Personen'} offen.` : 'Alle auf der Liste sind angemeldet.'}</p>` : ''}
      <ul class="people">
        ${guests.map((gu) => chip(gu.name, match[gu.id])).join('')}
        ${extras.map(([id, m]) => chip(m.name, id)).join('')}
      </ul>
    </section>`;
}

function guestsAdminHtml(g, drawn, match, invite) {
  const guests = g.guests || [];
  const proxies = ls.get(`wichtel:proxy:${S.gid}`, {});
  const missing = guests.filter((gu) => !match[gu.id]);
  const remind = `🎁 ${g.name}: Noch nicht angemeldet ${missing.length === 1 ? 'ist' : 'sind'} ${missing.map((gu) => gu.name).join(', ')}. Bitte hier eintragen:\n${invite}`;
  const row = (gu) => {
    const mid = match[gu.id];
    const m = mid && g.members[mid];
    const proxy = mid && proxies[mid];
    let actions = '';
    if (proxy) {
      const link = personalLink(S.gid, { mid, d: proxy });
      const text = `Hallo ${gu.name}, ich habe dich für „${g.name}“ angemeldet. Das ist dein persönlicher Wichtel-Link (nicht weitergeben). Nach der Auslosung siehst du dort, wen du beschenkst:\n${link}`;
      actions = `<span class="row-actions"><button class="link-btn" data-act="copy" data-text="${esc(link)}">Link kopieren</button><a class="link-btn" href="${esc(waLink(text))}" target="_blank" rel="noopener">Per WhatsApp</a></span>`;
    } else if (!mid && !drawn) {
      actions = `<span class="row-actions"><button class="link-btn" data-act="ask-behalf" data-guest="${gu.id}">Für ${esc(gu.name)} anmelden</button><button class="link-btn" data-act="del-guest" data-guest="${gu.id}" aria-label="${esc(gu.name)} von der Liste nehmen">Entfernen</button></span>`;
    }
    const form = S.confirm === `behalf:${gu.id}` ? `
      <form data-form="behalf" data-guest="${gu.id}" class="behalf">
        <p class="sub">Für Personen ohne Handy oder WhatsApp. Du bekommst den persönlichen Link und gibst ihn weiter.</p>
        <label for="b-email">E-Mail von ${esc(gu.name)} <span class="opt">optional</span></label>
        <input id="b-email" name="email" type="email" placeholder="name@beispiel.ch">
        <label for="b-wish">Wunschzettel <span class="opt">optional</span></label>
        <textarea id="b-wish" name="wish" rows="2" maxlength="800"></textarea>
        <div class="actions"><button class="btn primary" type="submit">${esc(gu.name)} anmelden</button><button class="btn ghost" data-act="cancel">Abbrechen</button></div>
      </form>` : '';
    return `<li><span class="who">${esc(gu.name)}</span><span class="mail">${m ? (proxy ? 'von dir angemeldet' : `angemeldet${m.email ? ` · ${esc(m.email)}` : ''}`) : 'noch nicht angemeldet'}</span>${actions}${form}</li>`;
  };
  return `
      <p class="sub">Wer an Weihnachten dabei ist. Alle wählen bei der Anmeldung ihren Namen, und du siehst, wer noch fehlt.</p>
      ${guests.length ? `<ul class="roster guests">${guests.map(row).join('')}</ul>` : ''}
      ${drawn ? '' : `
      <form data-form="guests" class="guest-add">
        <label for="g-names">Namen hinzufügen <span class="opt">einer pro Zeile</span></label>
        <textarea id="g-names" name="names" rows="3" placeholder="Oma Rosmarie&#10;Opa Walter&#10;Anna"></textarea>
        <button class="btn" type="submit">Zur Gästeliste hinzufügen</button>
      </form>`}
      ${missing.length && !drawn && guests.length > missing.length ? `<div class="actions"><a class="btn wa" href="${esc(waLink(remind))}" target="_blank" rel="noopener">Fehlende per WhatsApp erinnern</a></div>` : ''}`;
}

function participantRow(g, id, m, drawn) {
  const proxy = ls.get(`wichtel:proxy:${S.gid}`, {})[id];
  const own = S.me?.mid === id;
  let actions;
  if (S.confirm === `rm:${id}`) {
    actions = `<span class="confirm">Entfernen? <button class="link-btn danger" data-act="remove" data-mid="${id}">Ja</button> <button class="link-btn" data-act="cancel">Nein</button></span>`;
  } else {
    const link = proxy && personalLink(S.gid, { mid: id, d: proxy });
    const text = link && `Hallo ${m.name}, hier ist dein persönlicher Wichtel-Link für „${g.name}“ (nicht weitergeben). Dort siehst du${drawn ? '' : ' nach der Auslosung'}, wen du beschenkst:\n${link}`;
    actions = `<span class="row-actions">
      ${link ? `<button class="link-btn" data-act="copy" data-text="${esc(link)}">Link kopieren</button><a class="link-btn" href="${esc(waLink(text))}" target="_blank" rel="noopener">Per WhatsApp</a>` : ''}
      ${own || m.uid ? '' : `<button class="link-btn" data-act="ask-relink" data-mid="${id}">Neuer Link</button>`}
      ${drawn ? '' : `<button class="link-btn" data-act="ask-remove" data-mid="${id}" aria-label="${esc(m.name)} entfernen">Entfernen</button>`}
    </span>`;
  }
  const confirm = S.confirm === `relink:${id}` ? `
    <div class="behalf">
      <p>Neuen persönlichen Link für <strong>${esc(m.name)}</strong> erstellen? Der alte Link funktioniert danach nicht mehr. Weil der neue Link bei dir entsteht, könntest du damit auch das Los von ${esc(m.name)} sehen.</p>
      ${drawn ? `<p class="warn-line">Die Lose sind schon gezogen. Das Los von ${esc(m.name)} lässt sich mit dem neuen Link erst nach einer <strong>neuen Auslosung</strong> öffnen. Dabei bekommen alle eine neue Person. Erstelle zuerst alle nötigen neuen Links und lose dann einmal neu aus.</p>` : ''}
      <div class="actions"><button class="btn primary" data-act="relink" data-mid="${id}">Neuen Link erstellen</button><button class="btn ghost" data-act="cancel">Abbrechen</button></div>
    </div>` : '';
  return `<li><span class="who">${esc(m.name)}${own ? ' <small>(du)</small>' : ''}</span><span class="mail">${esc(m.email || 'ohne E-Mail')}${m.uid ? ' · mit Konto' : ''}${isLost(g, id) ? (recoverDone(g, id) ? ' · Los wiederhergestellt' : ` · <strong class="warn-text">Los wird wiederhergestellt (${recoverCount(g, id)} von ${Object.keys(g.results).length - 1})</strong>`) : ''}</span>${actions}${confirm}</li>`;
}

function adminHtml(g, members, drawn, match) {
  const invite = g.shortLink || groupLink(S.gid);
  const inviteText = `🎁 Wichteln: ${g.name}\n${g.date ? `Bescherung: ${fmtDate(g.date)}\n` : ''}${g.budget ? `Budget: CHF ${g.budget}\n` : ''}\nErstelle hier mit deiner E-Mail ein Konto und trag dich ein. Nach der Auslosung siehst du, wen du beschenkst:\n${invite}`;
  const doneText = `🎁 ${g.name}: Die Lose sind gezogen!\nMelde dich mit deiner E-Mail und deinem Passwort an, dann siehst du, wen du beschenkst. Noch kein Konto? Erstelle eines mit der E-Mail, mit der du dich eingetragen hast:\n${invite}`;
  const name = (id) => esc(g.members[id]?.name ?? '?');
  const excl = (g.exclusions || []).filter(([a, b]) => g.members[a] && g.members[b]);
  const opts = members.map(([id, m]) => `<option value="${id}">${esc(m.name)}</option>`).join('');
  const emails = members.map(([, m]) => m.email).filter(Boolean);
  const confirmDraw = S.confirm === 'redraw';
  const missing = (g.guests || []).filter((gu) => !match[gu.id]);
  let n = 0;
  const step = (t) => `${++n} · ${t}`;
  return `
    <section class="card admin">
      <p class="eyebrow">Nur für dich sichtbar</p>
      <h2>Organisation</h2>

      <h3>${step('Einladen')}</h3>
      <div class="linkbox"><input id="inv-link" readonly value="${esc(invite)}"><button class="btn" data-act="copy" data-text="${esc(invite)}">Kopieren</button></div>
      <div class="actions"><a class="btn wa" href="${esc(waLink(inviteText))}" target="_blank" rel="noopener">Per WhatsApp teilen</a></div>
      <details id="d-short" class="fold">
        <summary>Kurzen Link verwenden (Bitly)</summary>
        <p class="sub">Erstelle auf <a href="https://bitly.com/" target="_blank" rel="noopener">bitly.com</a> einen kostenlosen Kurzlink für <span class="mono">${esc(groupLink(S.gid))}</span> und füge ihn hier ein. WhatsApp-Nachrichten verwenden dann den Kurzlink.</p>
        <form data-form="short" class="inline">
          <input id="s-link" name="short" type="url" placeholder="https://bit.ly/wichteln-moser" value="${esc(g.shortLink || '')}">
          <button class="btn" type="submit">Speichern</button>
        </form>
      </details>

      <h3>${step('Gästeliste')} ${(g.guests || []).length ? `<span class="count">${(g.guests || []).length - missing.length}/${(g.guests || []).length}</span>` : '<span class="opt">optional</span>'}</h3>
      ${guestsAdminHtml(g, drawn, match, invite)}

      <h3>${step('Teilnehmende')} <span class="count">${members.length}</span></h3>
      ${members.length ? `<p class="sub">Hat jemand den persönlichen Link verloren? Mit <em>Neuer Link</em> erstellst du einen neuen und schickst ihn weiter.</p>
      <ul class="roster">${members.map(([id, m]) => participantRow(g, id, m, drawn)).join('')}</ul>`
        : '<p class="muted">Noch niemand. Teile den Einladungslink.</p>'}

      ${members.length >= 2 && !drawn ? `
      <h3>${step('Ausschlüsse')} <span class="opt">optional</span></h3>
      <p class="sub">Paare, die sich nicht gegenseitig ziehen sollen, zum Beispiel Ehepaare.</p>
      <form data-form="excl" class="inline excl">
        <select id="x-a" name="a" aria-label="Person A">${opts}</select>
        <span aria-hidden="true">↔</span>
        <select id="x-b" name="b" aria-label="Person B">${opts}</select>
        <button class="btn" type="submit">Hinzufügen</button>
      </form>` : ''}
      ${excl.length ? `<ul class="chips">${excl.map(([a, b], i) => `<li>${name(a)} ↔ ${name(b)}${drawn ? '' : ` <button class="link-btn" data-act="del-excl" data-i="${i}" aria-label="Ausschluss entfernen">✕</button>`}</li>`).join('')}</ul>` : ''}

      <h3>${step('Auslosen')}</h3>
      ${drawn ? `
        <p class="ok-line">Ausgelost am ${new Date(g.drawnAt).toLocaleString('de-CH', { dateStyle: 'medium', timeStyle: 'short' })}. Alle können jetzt ihr Los öffnen.</p>
        ${members.some(([id]) => isLost(g, id) && !recoverDone(g, id)) ? `<p class="warn-line">Los wird wiederhergestellt für ${members.filter(([id]) => isLost(g, id) && !recoverDone(g, id)).map(([, m]) => esc(m.name)).join(', ')}. Bitte alle anderen, die Wichtel-Seite einmal zu öffnen, so wie sie ihr eigenes Los sehen (gleiches Handy oder mit Konto). Danach erscheint der Wichtel automatisch, nur für die betroffene Person. Eine neue Auslosung ist nicht nötig.</p>` : ''}
        <div class="actions">
          <a class="btn wa" href="${esc(waLink(doneText))}" target="_blank" rel="noopener">Per WhatsApp Bescheid geben</a>
          ${emailjsConfig
            ? `<button class="btn" data-act="notify">Alle per E-Mail informieren</button>`
            : `<a class="btn" href="${esc(mailLink({ bcc: emails.join(','), subject: `🎁 ${g.name}: Die Lose sind gezogen`, body: doneText }))}">Alle per E-Mail informieren</a>`}
        </div>
        ${confirmDraw
          ? `<div class="confirm-box"><p>Neu auslosen macht alle bisherigen Lose ungültig. Wer schon nachgeschaut hat, bekommt eine neue Person.</p>${emailjsConfig ? `<label class="check" for="d-mail"><input type="checkbox" id="d-mail" checked> Allen ihr Los per E-Mail schicken <span class="opt">mit Name und Wunschzettel</span></label>
          <label for="d-note">Begrüssung in der E-Mail <span class="opt">kannst du anpassen</span></label>
          <textarea id="d-note" rows="5" maxlength="1000">${esc(MAIL_NOTE)}</textarea>` : ''}<div class="actions"><button class="btn danger" data-act="draw">Ja, neu auslosen</button><button class="btn ghost" data-act="cancel">Abbrechen</button></div></div>`
          : `<button class="link-btn" data-act="ask-redraw">Neu auslosen (z. B. weil jemand dazugekommen ist)</button>`}
        <button class="link-btn" data-act="reopen">Anmeldung wieder öffnen</button>`
      : `
        <p class="sub">${members.length < 3 ? `Es braucht mindestens 3 Personen. Noch ${3 - members.length}.` : 'Danach ist keine Anmeldung mehr möglich. Die Zuteilung ist für jede Person einzeln verschlüsselt.'}</p>
        ${S.confirm === 'draw-missing'
          ? `<div class="confirm-box"><p>Noch nicht angemeldet: <strong>${missing.map((gu) => esc(gu.name)).join(', ')}</strong>. Wer jetzt fehlt, bekommt kein Los. Später dazunehmen geht nur mit einer neuen Auslosung für alle.</p>${emailjsConfig ? `<label class="check" for="d-mail"><input type="checkbox" id="d-mail" checked> Allen ihr Los per E-Mail schicken <span class="opt">mit Name und Wunschzettel</span></label>
          <label for="d-note">Begrüssung in der E-Mail <span class="opt">kannst du anpassen</span></label>
          <textarea id="d-note" rows="5" maxlength="1000">${esc(MAIL_NOTE)}</textarea>` : ''}<div class="actions"><button class="btn danger" data-act="draw">Trotzdem auslosen</button><button class="btn ghost" data-act="cancel">Abbrechen</button></div></div>`
          : `${missing.length ? '' : `${emailjsConfig ? `<label class="check" for="d-mail"><input type="checkbox" id="d-mail" checked> Allen ihr Los per E-Mail schicken <span class="opt">mit Name und Wunschzettel</span></label>
          <label for="d-note">Begrüssung in der E-Mail <span class="opt">kannst du anpassen</span></label>
          <textarea id="d-note" rows="5" maxlength="1000">${esc(MAIL_NOTE)}</textarea>` : ''}`}<button class="btn primary" data-act="${missing.length ? 'ask-draw' : 'draw'}" ${members.length < 3 ? 'disabled' : ''}>Lose ziehen</button>`}`}

      <details id="d-admin" class="fold">
        <summary>Mein Admin-Link</summary>
        <p class="sub">Damit verwaltest du die Runde auch auf einem anderen Gerät. Nicht weitergeben.</p>
        <div class="linkbox"><input id="adm-link" readonly value="${esc(adminLink(S.gid, S.adminKey))}"><button class="btn" data-act="copy" data-text="${esc(adminLink(S.gid, S.adminKey))}">Kopieren</button></div>
      </details>
    </section>`;
}

// ── Aktionen ────────────────────────────────────────────────────────────────
async function join(form) {
  const f = form.elements;
  const pick = f.guest?.value;
  let name = f.who.value.trim();
  let guestId = null;
  if (f.guest && !pick) return toast('Bitte wähle deinen Namen aus der Liste.', 'err');
  if (pick && pick !== 'other') {
    const gu = (S.g.guests || []).find((x) => x.id === pick);
    if (!gu || guestMatches(S.g)[gu.id]) return toast('Diese Person ist schon angemeldet.', 'err');
    name = gu.name;
    guestId = gu.id;
  }
  const u = S.user;
  const email = u.email;
  const wish = f.wish.value.trim();
  if (!name) return toast('Bitte gib deinen Namen ein.', 'err');
  if (S.g.drawnAt) return toast('Die Lose sind schon gezogen.', 'err');
  if (Object.values(S.g.members).some((m) => m.email === email)) return toast('Mit dieser E-Mail ist schon jemand eingetragen.', 'err');
  form.querySelector('button[type=submit]').disabled = true;
  const { pub, secret } = await newKeyPair();
  const mid = rand(10);
  try {
    await store.setKey(u.uid, S.gid, { mid, d: secret, x: pub.x });
    S.synced = `${mid}:${pub.x}`;
    ls.set(`wichtel:me:${S.gid}`, { mid, d: secret });
    await store.update(S.gid, { [`members.${mid}`]: { name, email, wish, pub, joinedAt: Date.now(), guestId, uid: u.uid } });
  } catch (e) {
    form.querySelector('button[type=submit]').disabled = false;
    return toast(`Eintragen fehlgeschlagen: ${e.message}`, 'err');
  }
  toast(`Du bist dabei, ${name}.`);
}

const AUTH_ERRORS = {
  'auth/email-already-in-use': 'Für diese E-Mail gibt es schon ein Konto. Melde dich mit deinem Passwort an.',
  'auth/invalid-credential': 'E-Mail oder Passwort stimmt nicht.',
  'auth/wrong-password': 'E-Mail oder Passwort stimmt nicht.',
  'auth/user-not-found': 'E-Mail oder Passwort stimmt nicht.',
  'auth/invalid-email': 'Diese E-Mail-Adresse sieht nicht richtig aus.',
  'auth/weak-password': 'Das Passwort braucht mindestens 6 Zeichen.',
  'auth/missing-password': 'Bitte gib ein Passwort ein.',
  'auth/too-many-requests': 'Zu viele Versuche. Warte ein paar Minuten und versuche es nochmals.',
  'auth/network-request-failed': 'Keine Verbindung. Prüfe dein Internet.',
  'auth/operation-not-allowed': 'Die Anmeldung mit E-Mail ist in Firebase noch nicht eingeschaltet.',
  'auth/configuration-not-found': 'Die Anmeldung mit E-Mail ist in Firebase noch nicht eingeschaltet.',
};
const authError = (e) => AUTH_ERRORS[e.code] || `Das hat nicht geklappt: ${e.message}`;

async function authSubmit(form) {
  const email = form.elements.email.value.trim().toLowerCase();
  const pw = form.elements.password.value;
  if (!isEmail(email)) return toast('Diese E-Mail-Adresse sieht nicht richtig aus.', 'err');
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    if (S.authMode === 'signup') await store.auth.signUp(email, pw);
    else await store.auth.signIn(email, pw);
  } catch (e) {
    btn.disabled = false;
    if (e.code === 'auth/email-already-in-use') { S.authMode = 'login'; renderGroup(); }
    toast(authError(e), 'err');
  }
}

async function draw() {
  const g = S.g;
  const ids = Object.keys(g.members);
  if (ids.length < 3) return toast('Es braucht mindestens 3 Personen.', 'err');
  const map = derange(ids, g.exclusions || []);
  if (!map) return toast('Mit diesen Ausschlüssen geht keine Auslosung auf. Entferne einen Ausschluss.', 'err');
  const results = {};
  for (const giver of ids) results[giver] = await sealFor(g.members[giver].pub, map[giver]);
  const withMail = !!emailjsConfig && !!document.getElementById('d-mail')?.checked;
  const note = document.getElementById('d-note')?.value.trim() ?? MAIL_NOTE;
  S.confirm = null;
  await store.update(S.gid, { results, drawnAt: Date.now(), mailedAt: withMail ? Date.now() : null });
  if (!withMail) return toast('Die Lose sind gezogen.');
  // Die Zuteilung existiert nur jetzt in diesem Browser: direkt verschicken, nichts anzeigen
  const givers = ids.filter((id) => g.members[id].email);
  const failed = [];
  for (const [i, giver] of givers.entries()) {
    toast(`Die Lose sind gezogen. E-Mails werden verschickt… ${i + 1} von ${givers.length}`);
    const m = g.members[giver];
    const r = g.members[map[giver]];
    const mail = drawMail(g, m, r, map[giver], note);
    const ok = await sendMail(m.email, m.name, `🎁 ${g.name}: Dein Wichtel`, mail.text, mail.html);
    if (!ok) failed.push(m.name);
    if (i < givers.length - 1) await new Promise((res) => setTimeout(res, 1100)); // EmailJS: höchstens 1 Mail pro Sekunde
  }
  const noMail = ids.length - givers.length;
  toast(failed.length
    ? `${givers.length - failed.length} von ${givers.length} E-Mails verschickt. Nicht angekommen: ${failed.join(', ')}. Sie sehen ihr Los auf der Wichtel-Seite.`
    : `Alle ${givers.length} E-Mails verschickt.${noMail ? ` ${noMail} ohne E-Mail sehen ihr Los nur auf der Seite.` : ''}`, failed.length ? 'err' : 'ok');
}

async function notifyAll() {
  const g = S.g;
  const invite = g.shortLink || groupLink(S.gid);
  let ok = 0;
  const all = Object.values(g.members).filter((m) => m.email);
  for (const m of all) {
    if (await sendMail(m.email, m.name, `🎁 ${g.name}: Die Lose sind gezogen`,
      `Hallo ${m.name}\n\nDie Lose für „${g.name}“ sind gezogen. Melde dich mit deiner E-Mail an, um zu sehen, wen du beschenkst:\n${invite}`)) ok++;
  }
  toast(`${ok} von ${all.length} E-Mails verschickt.`, ok === all.length ? 'ok' : 'err');
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert.'); }
  catch { toast('Kopieren nicht möglich. Bitte den Link markieren und kopieren.', 'err'); }
}

const actions = {
  copy: (el) => copy(el.dataset.text),
  reveal: () => { ls.set(`wichtel:seen:${S.gid}:${S.plainCt}`, true); renderGroup(); },
  logout: async () => {
    ls.del(`wichtel:me:${S.gid}`);
    S.me = null;
    S.synced = null;
    S.authMode = 'login';
    if (S.user) await store.auth.signOut();
    else renderGroup();
  },
  'auth-mode': (el) => { S.authMode = el.dataset.mode; renderGroup(); document.getElementById('a-email')?.focus(); },
  'want-account': () => { S.authMode = 'signup'; S.showAuth = true; renderGroup(); document.getElementById('a-email')?.focus(); },
  'reset-pw': async () => {
    const email = document.getElementById('a-email')?.value.trim().toLowerCase();
    if (!isEmail(email || '')) return toast('Gib oben zuerst deine E-Mail ein.', 'err');
    try { await store.auth.reset(email); toast(`Falls es für ${email} ein Konto gibt, ist eine E-Mail zum Zurücksetzen unterwegs. Schau auch im Spam-Ordner.`); }
    catch (e) { toast(authError(e), 'err'); }
  },
  'dismiss-fresh': () => { S.fresh = false; renderGroup(); },
  'ask-remove': (el) => { S.confirm = `rm:${el.dataset.mid}`; renderGroup(); },
  'ask-relink': (el) => { S.confirm = `relink:${el.dataset.mid}`; renderGroup(); },
  relink: async (el) => {
    const mid = el.dataset.mid;
    const m = S.g.members[mid];
    const { pub, secret } = await newKeyPair();
    const proxies = ls.get(`wichtel:proxy:${S.gid}`, {});
    proxies[mid] = secret;
    ls.set(`wichtel:proxy:${S.gid}`, proxies);
    S.confirm = null;
    await store.update(S.gid, { [`members.${mid}.pub`]: pub, [`members.${mid}.relinkedAt`]: Date.now() });
    const link = personalLink(S.gid, { mid, d: secret });
    const sent = m.email && await sendMail(m.email, m.name, `Dein neuer Wichtel-Link: ${S.g.name}`,
      `Hallo ${m.name}\n\nHier ist dein neuer persönlicher Link für „${S.g.name}“ (nicht weitergeben):\n${link}`);
    toast(sent ? `Neuer Link für ${m.name} ist per E-Mail unterwegs.` : `Neuer Link für ${m.name} erstellt. Schick ihn per WhatsApp oder kopiere ihn.`);
  },
  'ask-redraw': () => { S.confirm = 'redraw'; renderGroup(); },
  'ask-draw': () => { S.confirm = 'draw-missing'; renderGroup(); },
  'ask-behalf': (el) => { S.confirm = `behalf:${el.dataset.guest}`; renderGroup(); document.getElementById('b-email')?.focus(); },
  'del-guest': async (el) => {
    await store.update(S.gid, { guests: (S.g.guests || []).filter((gu) => gu.id !== el.dataset.guest) });
  },
  cancel: () => { S.confirm = null; renderGroup(); },
  remove: async (el) => {
    const mid = el.dataset.mid;
    S.confirm = null;
    await store.update(S.gid, {
      [`members.${mid}`]: store.DEL,
      exclusions: (S.g.exclusions || []).filter((p) => !p.includes(mid)),
    });
    toast('Entfernt.');
  },
  'del-excl': async (el) => {
    const list = (S.g.exclusions || []).filter(([a, b]) => S.g.members[a] && S.g.members[b]);
    list.splice(Number(el.dataset.i), 1);
    await store.update(S.gid, { exclusions: list });
  },
  draw: () => draw(),
  notify: () => notifyAll(),
  reopen: async () => { await store.update(S.gid, { drawnAt: null, results: {} }); toast('Anmeldung ist wieder offen. Lose später neu ziehen.'); },
};

const forms = {
  create: createGroup,
  join,
  auth: authSubmit,
  wish: async (form) => {
    await store.update(S.gid, { [`members.${S.me.mid}.wish`]: form.elements.wish.value.trim() });
    toast('Wunschzettel gespeichert.');
  },
  short: async (form) => {
    const v = form.elements.short.value.trim();
    if (v && !/^https?:\/\//.test(v)) return toast('Bitte den ganzen Link mit https:// einfügen.', 'err');
    await store.update(S.gid, { shortLink: v });
    toast(v ? 'Kurzlink gespeichert.' : 'Kurzlink entfernt.');
  },
  guests: async (form) => {
    const list = S.g.guests || [];
    const have = new Set(list.map((gu) => gu.name.toLowerCase()));
    const add = [];
    for (const raw of form.elements.names.value.split(/[\n,;]+/)) {
      const name = raw.trim().slice(0, 40);
      if (!name || have.has(name.toLowerCase())) continue;
      have.add(name.toLowerCase());
      add.push({ id: rand(6), name });
    }
    if (!add.length) return toast('Keine neuen Namen gefunden.', 'err');
    if (list.length + add.length > 100) return toast('Die Gästeliste kann höchstens 100 Namen haben.', 'err');
    await store.update(S.gid, { guests: [...list, ...add] });
    document.getElementById('g-names').value = '';
    toast(`${add.length} ${add.length === 1 ? 'Name' : 'Namen'} hinzugefügt.`);
  },
  behalf: async (form) => {
    const gu = (S.g.guests || []).find((x) => x.id === form.dataset.guest);
    if (!gu || guestMatches(S.g)[gu.id]) return toast('Diese Person ist schon angemeldet.', 'err');
    if (S.g.drawnAt) return toast('Die Lose sind schon gezogen.', 'err');
    const email = form.elements.email.value.trim().toLowerCase();
    if (email && !isEmail(email)) return toast('Diese E-Mail-Adresse sieht nicht richtig aus.', 'err');
    if (email && Object.values(S.g.members).some((m) => m.email === email)) return toast('Diese E-Mail ist schon angemeldet.', 'err');
    const { pub, secret } = await newKeyPair();
    const mid = rand(10);
    // Den geheimen Schlüssel behält dein Browser, damit du den Link weitergeben kannst
    const proxies = ls.get(`wichtel:proxy:${S.gid}`, {});
    proxies[mid] = secret;
    ls.set(`wichtel:proxy:${S.gid}`, proxies);
    S.confirm = null;
    await store.update(S.gid, {
      [`members.${mid}`]: { name: gu.name, email, wish: form.elements.wish.value.trim(), pub, joinedAt: Date.now(), guestId: gu.id, byAdmin: true },
    });
    const sent = email && await sendMail(email, gu.name, `Du bist dabei: ${S.g.name}`,
      `Hallo ${gu.name}\n\nDu wurdest für „${S.g.name}“ angemeldet.${S.g.date ? `\nBescherung: ${fmtDate(S.g.date)}` : ''}${S.g.budget ? `\nBudget: CHF ${S.g.budget}` : ''}\n\nDein persönlicher Link (nicht weitergeben). Nach der Auslosung siehst du dort, wen du beschenkst:\n${personalLink(S.gid, { mid, d: secret })}`);
    toast(sent ? `${gu.name} ist angemeldet und hat den Link per E-Mail bekommen.` : `${gu.name} ist angemeldet. Gib den persönlichen Link weiter.`);
  },
  excl: async (form) => {
    const a = form.elements.a.value, b = form.elements.b.value;
    if (a === b) return toast('Bitte zwei verschiedene Personen wählen.', 'err');
    const list = S.g.exclusions || [];
    if (list.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) return toast('Diesen Ausschluss gibt es schon.', 'err');
    await store.update(S.gid, { exclusions: [...list, [a, b]] });
  },
};

app.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  e.preventDefault();
  try { await actions[el.dataset.act]?.(el); } catch (err) { toast(`Das hat nicht geklappt: ${err.message}`, 'err'); }
});
app.addEventListener('change', (e) => { if (e.target.id === 'j-guest') syncJoin(); });
app.addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await forms[e.target.dataset.form]?.(e.target); } catch (err) { toast(`Das hat nicht geklappt: ${err.message}`, 'err'); }
});

// ── Start ───────────────────────────────────────────────────────────────────
const gid = new URLSearchParams(location.search).get('g');
if (!gid) renderHome();
else initGroup(gid);
// Persönlicher Link in einem schon offenen Tab geöffnet → neu laden, damit er übernommen wird
window.addEventListener('hashchange', () => location.hash && location.reload());
