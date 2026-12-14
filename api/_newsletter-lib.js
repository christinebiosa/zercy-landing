// Gemeinsame Bausteine für den Zercy-Newsletter ("Zercy Pick").
// Wird von api/newsletter-signup.js und api/newsletter.js importiert (Edge Runtime).
// Der Unterstrich im Dateinamen sorgt dafür, dass Vercel daraus KEINE eigene Function baut.
//
// Zustand eines Kontakts liegt komplett in Resend (kein eigener Speicher):
//   unsubscribed=true  + last_name "<lang>|pending"  -> angemeldet, Bestätigungslink noch nicht geklickt
//   unsubscribed=false + last_name "<lang>|ok"       -> bestätigt, bekommt den Newsletter
//   unsubscribed=true  + last_name "<lang>|off"      -> abgemeldet
// Altkontakte ohne Tag (vor Double-Opt-in, unsubscribed=false) gelten als aktiv, Sprache = en.

export const RESEND = 'https://api.resend.com';
export const SITE = 'https://www.zercy.app';
export const FROM = 'Zercy <info@zercy.app>';
export const OWNER = 'christine.bork@biosacr.com';
export const LANGS = ['de', 'en', 'es'];

export function env() {
  return {
    key: process.env.RESEND_API_KEY,
    audience: process.env.RESEND_AUDIENCE_ID,
    secret: process.env.CRON_SECRET,
  };
}

export function mailLang(lang) {
  return LANGS.includes(lang) ? lang : 'en';
}

export function parseTag(lastName) {
  const [lang, status] = String(lastName || '').split('|');
  return { lang: LANGS.includes(lang) ? lang : null, status: status || null };
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// HMAC-Token, damit Bestätigungs- und Abmeldelinks nicht erraten werden können.
export async function token(email, purpose, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${purpose}:${String(email).trim().toLowerCase()}`));
  return [...new Uint8Array(sig)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function link(action, email, secret) {
  const t = await token(email, action, secret);
  return `${SITE}/api/newsletter?a=${action}&e=${encodeURIComponent(email)}&t=${t}`;
}

export async function resend(path, { method = 'GET', body, headers = {} } = {}) {
  const { key } = env();
  const res = await fetch(`${RESEND}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* leer */ }
  return { ok: res.ok, status: res.status, data };
}

// ── Mail-Rahmen ──────────────────────────────────────────────────────────────
const FOOT = {
  de: { why: 'Du erhältst diese E-Mail, weil du dich auf zercy.app für den Zercy Pick angemeldet hast.', privacy: 'Datenschutz', unsub: 'Abmelden' },
  en: { why: 'You are receiving this email because you signed up for the Zercy Pick at zercy.app.', privacy: 'Privacy Policy', unsub: 'Unsubscribe' },
  es: { why: 'Recibes este correo porque te suscribiste al Zercy Pick en zercy.app.', privacy: 'Privacidad', unsub: 'Darse de baja' },
};

export function shell(lang, inner, { unsubUrl = '', preheader = '' } = {}) {
  const f = FOOT[lang];
  const unsub = unsubUrl ? ` &nbsp;·&nbsp; <a href="${unsubUrl}" style="color:rgba(255,255,255,0.55);">${f.unsub}</a>` : '';
  return `<!DOCTYPE html>
<html lang="${lang}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:Inter,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#0f172a;border-radius:16px;overflow:hidden;max-width:560px;width:100%;">
        <tr><td style="padding:28px 40px 20px;text-align:center;">
          <p style="margin:0;font-family:'Plus Jakarta Sans',Arial,sans-serif;font-size:1.5rem;font-weight:800;color:#fff;">Zercy Pick</p>
        </td></tr>
        <tr><td style="background:#fff;padding:32px 40px;">${inner}</td></tr>
        <tr><td style="padding:20px 40px;text-align:center;">
          <p style="margin:0;color:rgba(255,255,255,0.55);font-size:0.78rem;line-height:1.6;">
            ${f.why}<br>
            <a href="${SITE}/privacy" style="color:rgba(255,255,255,0.55);">${f.privacy}</a>${unsub}
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

const P = 'margin:0 0 16px;color:#334155;line-height:1.6;font-size:0.98rem;';
const H = "margin:28px 0 10px;font-family:'Plus Jakarta Sans',Arial,sans-serif;font-size:1.08rem;font-weight:800;color:#0f172a;";
function button(url, label) {
  return `<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:8px 0 4px;">
    <a href="${url}" style="display:inline-block;background:#0ea5e9;color:#fff;padding:13px 28px;border-radius:50px;font-weight:700;font-size:0.95rem;text-decoration:none;">${esc(label)}</a>
  </td></tr></table>`;
}

// ── Bestätigungs-Mail (Double-Opt-in) ────────────────────────────────────────
const CONFIRM = {
  de: { subject: 'Bitte bestätige deine Anmeldung zum Zercy Pick', hi: 'Fast geschafft.', body: 'Bitte bestätige mit einem Klick, dass du den wöchentlichen Zercy Pick bekommen möchtest: eine Stadt, drei Hotels für jedes Budget und ein Flug-Tipp.', btn: 'Anmeldung bestätigen', ignore: 'Du hast dich nicht angemeldet? Dann ignoriere diese E-Mail einfach. Ohne Klick bekommst du nichts von uns.' },
  en: { subject: 'Please confirm your Zercy Pick subscription', hi: 'Almost there.', body: 'Please confirm with one click that you want the weekly Zercy Pick: one city, three hotels for every budget and one flight tip.', btn: 'Confirm subscription', ignore: "Didn't sign up? Just ignore this email. Without the click you won't hear from us." },
  es: { subject: 'Confirma tu suscripción al Zercy Pick', hi: 'Ya casi está.', body: 'Confirma con un clic que quieres recibir el Zercy Pick semanal: una ciudad, tres hoteles para cada presupuesto y un consejo de vuelo.', btn: 'Confirmar suscripción', ignore: '¿No te suscribiste? Ignora este correo. Sin el clic no recibirás nada de nuestra parte.' },
};
export function confirmMail(lang, confirmUrl) {
  const c = CONFIRM[lang];
  const inner = `<p style="margin:0 0 16px;font-size:1.1rem;font-weight:700;color:#0f172a;">${c.hi}</p>
    <p style="${P}">${c.body}</p>${button(confirmUrl, c.btn)}
    <p style="margin:20px 0 0;color:#64748b;line-height:1.6;font-size:0.85rem;">${c.ignore}</p>`;
  return { subject: c.subject, html: shell(lang, inner, { preheader: c.body }) };
}

// ── Willkommens-Mail (nach Bestätigung) ──────────────────────────────────────
const WELCOME = {
  de: { subject: 'Willkommen beim Zercy Pick', hi: 'Schön, dass du dabei bist.', body: 'Ab jetzt bekommst du jede Woche den Zercy Pick: eine Stadt, die es wert ist, drei Hotel-Empfehlungen für jedes Budget und einen Flug-Tipp. Kurz, konkret, ohne Füller.', btn: 'Zercy ausprobieren' },
  en: { subject: 'Welcome to the Zercy Pick', hi: 'Good to have you.', body: 'From now on you get the Zercy Pick every week: one city worth your time, three hotel picks for every budget and one flight tip. Short, specific, no filler.', btn: 'Try Zercy' },
  es: { subject: 'Te damos la bienvenida al Zercy Pick', hi: 'Qué bueno tenerte aquí.', body: 'Desde ahora recibes cada semana el Zercy Pick: una ciudad que vale la pena, tres hoteles para cada presupuesto y un consejo de vuelo. Breve, concreto, sin relleno.', btn: 'Probar Zercy' },
};
export function welcomeMail(lang, unsubUrl) {
  const c = WELCOME[lang];
  const home = lang === 'de' ? SITE : `${SITE}/${lang}`;
  const inner = `<p style="margin:0 0 16px;font-size:1.1rem;font-weight:700;color:#0f172a;">${c.hi}</p>
    <p style="${P}">${c.body}</p>${button(home, c.btn)}`;
  return { subject: c.subject, html: shell(lang, inner, { unsubUrl, preheader: c.body }) };
}

// ── Ausgabe (wöchentlicher Newsletter) aus public/newsletter/latest.json ─────
const ISSUE = {
  de: { city: 'Stadt der Woche', hotels: 'Drei Hotels für jedes Budget', guide: 'Zum ganzen Stadtteil-Guide', tip: 'Flug-Tipp der Woche', posts: 'Neu im Blog', plan: 'Reise mit Zercy planen' },
  en: { city: 'City of the week', hotels: 'Three hotels for every budget', guide: 'Read the full neighborhood guide', tip: 'Flight tip of the week', posts: 'New on the blog', plan: 'Plan your trip with Zercy' },
  es: { city: 'Ciudad de la semana', hotels: 'Tres hoteles para cada presupuesto', guide: 'Ver la guía completa por barrios', tip: 'Consejo de vuelo de la semana', posts: 'Nuevo en el blog', plan: 'Planifica tu viaje con Zercy' },
};
export function issueMail(lang, issue, unsubUrl) {
  const d = issue[lang];
  const L = ISSUE[lang];
  const home = lang === 'de' ? SITE : `${SITE}/${lang}`;
  const hotels = (d.hotels || []).map((h) => `<tr><td style="padding:10px 0;border-bottom:1px solid #e2e8f0;">
      <p style="margin:0;font-weight:700;color:#0f172a;font-size:0.98rem;">${esc(h.name)}</p>
      <p style="margin:2px 0 0;color:#0ea5e9;font-size:0.82rem;font-weight:600;">${esc(h.tag)}</p>
      <p style="margin:4px 0 0;color:#475569;font-size:0.9rem;line-height:1.5;">${esc(h.note)}</p>
    </td></tr>`).join('');
  const posts = (d.posts || []).map((p) => `<p style="margin:0 0 12px;line-height:1.5;">
      <a href="${esc(p.url)}" style="color:#0f172a;font-weight:700;text-decoration:none;font-size:0.96rem;">${esc(p.title)}</a><br>
      <span style="color:#475569;font-size:0.9rem;">${esc(p.teaser)}</span></p>`).join('');
  const inner = `
    <p style="margin:0 0 6px;color:#f97316;font-size:0.78rem;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">${L.city}</p>
    <p style="margin:0 0 14px;font-family:'Plus Jakarta Sans',Arial,sans-serif;font-size:1.5rem;font-weight:800;color:#0f172a;line-height:1.25;">${esc(d.city.name)}</p>
    ${d.city.image ? `<a href="${esc(d.city.url)}"><img src="${esc(d.city.image)}" alt="${esc(d.city.name)}" width="480" style="width:100%;max-width:480px;border-radius:12px;display:block;margin:0 0 16px;"></a>` : ''}
    <p style="${P}">${esc(d.city.blurb)}</p>
    <p style="${H}">${L.hotels}</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;">${hotels}</table>
    <p style="margin:0 0 8px;"><a href="${esc(d.city.url)}" style="color:#0ea5e9;font-weight:700;text-decoration:none;font-size:0.92rem;">${L.guide} &rsaquo;</a></p>
    <p style="${H}">${L.tip}</p>
    <p style="${P}">${esc(d.flightTip)}</p>
    ${posts ? `<p style="${H}">${L.posts}</p>${posts}` : ''}
    ${button(home, L.plan)}`;
  return { subject: d.subject, html: shell(lang, inner, { unsubUrl, preheader: d.preheader || '' }) };
}

// ── Kleine HTML-Seite für Bestätigen/Abmelden ────────────────────────────────
export function page(lang, title, text) {
  const home = lang === 'de' ? SITE : `${SITE}/${lang}`;
  const back = { de: 'Zu Zercy', en: 'Go to Zercy', es: 'Ir a Zercy' }[lang];
  return new Response(`<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | Zercy</title></head>
<body style="margin:0;background:#0f172a;font-family:Inter,Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;">
<div style="background:#fff;border-radius:16px;padding:40px;max-width:440px;margin:24px;text-align:center;">
<p style="margin:0 0 12px;font-size:1.4rem;font-weight:800;color:#0f172a;">${esc(title)}</p>
<p style="margin:0 0 24px;color:#334155;line-height:1.6;">${esc(text)}</p>
<a href="${home}" style="display:inline-block;background:#0ea5e9;color:#fff;padding:12px 26px;border-radius:50px;font-weight:700;text-decoration:none;">${back}</a>
</div></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
}
