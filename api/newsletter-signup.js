// Newsletter-Anmeldung mit Double-Opt-in.
// Ablauf: Formular -> Kontakt wird als "pending" (unsubscribed=true) in Resend angelegt
// -> Bestätigungs-Mail mit signiertem Link -> Klick landet in api/newsletter.js (a=confirm)
// -> erst dann aktiv + Willkommens-Mail + Benachrichtigung an Christine.
import { env, mailLang, parseTag, link, resend, confirmMail, FROM } from './_newsletter-lib.js';

export const config = { runtime: 'edge' };

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export default async function handler(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      headers: {
        'Access-Control-Allow-Origin': 'https://www.zercy.app',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  // Nur das eigene Formular darf anmelden (hält Skripte ab, die die API direkt beschießen).
  const origin = req.headers.get('origin') || req.headers.get('referer') || '';
  if (!/^https:\/\/([a-z0-9-]+\.)?zercy\.app(\/|$)/i.test(origin)) return json({ error: 'Forbidden' }, 403);

  let body;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const email = String(body.email || '').trim().toLowerCase();
  const formLang = String(body.lang || 'de').slice(0, 2);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) return json({ error: 'Invalid email' }, 400);

  const { key, audience, secret } = env();
  if (!key || !audience || !secret) return json({ error: 'Not configured' }, 500);

  const lang = mailLang(formLang);
  const base = `/audiences/${audience}/contacts`;

  // Schon bestätigt? Dann nichts ändern (sonst würde eine Neuanmeldung den Kontakt deaktivieren).
  const existing = await resend(`${base}/${encodeURIComponent(email)}`);
  if (existing.ok && existing.data && existing.data.unsubscribed === false) return json({ success: true });

  const tag = `${lang}|pending`;
  if (existing.ok && existing.data?.id) {
    const upd = await resend(`${base}/${existing.data.id}`, { method: 'PATCH', body: { unsubscribed: true, last_name: tag } });
    if (!upd.ok) return json({ error: 'Subscription failed' }, 500);
  } else {
    const created = await resend(base, { method: 'POST', body: { email, unsubscribed: true, last_name: tag } });
    if (!created.ok && created.status !== 422 && created.status !== 409) return json({ error: 'Subscription failed' }, 500);
  }

  const mail = confirmMail(lang, await link('confirm', email, secret));
  const sent = await resend('/emails', { method: 'POST', body: { from: FROM, to: [email], subject: mail.subject, html: mail.html } });
  if (!sent.ok) return json({ error: 'Mail failed' }, 500);

  return json({ success: true, pending: true });
}

// Hilfsexport nur für Tests.
export const _internal = { parseTag };
