// Zercy-Newsletter: Bestätigen, Abmelden, Versand. Edge Runtime (zählt nicht gegen das 12-Functions-Limit).
//
// Öffentlich (signierter Link aus der Mail):
//   GET  /api/newsletter?a=confirm&e=<mail>&t=<token>   -> Anmeldung bestätigen
//   GET|POST /api/newsletter?a=unsub&e=<mail>&t=<token> -> abmelden (POST = One-Click aus dem Mailprogramm)
//
// Geschützt (Authorization: Bearer CRON_SECRET; der Vercel-Cron schickt das automatisch):
//   a=send     -> verschickt public/newsletter/latest.json an alle aktiven Kontakte,
//                 aber NUR wenn issue.sendDate == heute (UTC). &force=1 übergeht das Datum.
//   a=preview  -> schickt die aktuelle Ausgabe in allen 3 Sprachen NUR an Christine.
//   a=stats    -> Zahlen + Liste der Kontakte.
//   a=tag&e=<mail>&lang=<de|en|es> -> Sprache eines Altkontakts setzen.
//
// Der Cron (vercel.json, montags) ruft ohne Parameter auf -> a=send.
import { env, mailLang, parseTag, token, link, resend, welcomeMail, issueMail, page, FROM, OWNER, SITE } from './_newsletter-lib.js';

export const config = { runtime: 'edge' };

const json = (obj, status = 200) => new Response(JSON.stringify(obj, null, 2), { status, headers: { 'Content-Type': 'application/json' } });

const TXT = {
  confirmed: { de: ['Anmeldung bestätigt', 'Danke. Der nächste Zercy Pick landet in deinem Postfach.'], en: ['Subscription confirmed', 'Thanks. The next Zercy Pick will land in your inbox.'], es: ['Suscripción confirmada', 'Gracias. El próximo Zercy Pick llegará a tu correo.'] },
  unsub: { de: ['Du bist abgemeldet', 'Du bekommst keinen Zercy Pick mehr. Schade, aber völlig in Ordnung.'], en: ['You are unsubscribed', "You won't receive the Zercy Pick anymore. Sorry to see you go."], es: ['Te has dado de baja', 'Ya no recibirás el Zercy Pick. Gracias por haber estado.'] },
  bad: { de: ['Link ungültig', 'Dieser Link ist nicht gültig. Melde dich bitte einfach noch einmal an.'], en: ['Invalid link', 'This link is not valid. Please just sign up again.'], es: ['Enlace no válido', 'Este enlace no es válido. Vuelve a suscribirte, por favor.'] },
};

async function allContacts(audience) {
  const r = await resend(`/audiences/${audience}/contacts`);
  return r.ok ? (r.data?.data || []) : null;
}

export default async function handler(req) {
  const url = new URL(req.url);
  const a = url.searchParams.get('a') || 'send';
  const { key, audience, secret } = env();
  if (!key || !audience || !secret) return json({ error: 'Not configured' }, 500);
  const base = `/audiences/${audience}/contacts`;

  // ── Öffentliche Links ──────────────────────────────────────────────────────
  if (a === 'confirm' || a === 'unsub') {
    const email = String(url.searchParams.get('e') || '').trim().toLowerCase();
    const t = url.searchParams.get('t') || '';
    const found = email ? await resend(`${base}/${encodeURIComponent(email)}`) : { ok: false };
    const tag = parseTag(found.data?.last_name);
    const lang = tag.lang || 'en';
    if (!email || t !== (await token(email, a, secret)) || !found.ok || !found.data?.id) {
      return page(lang, ...TXT.bad[lang]);
    }
    if (a === 'unsub') {
      await resend(`${base}/${found.data.id}`, { method: 'PATCH', body: { unsubscribed: true, last_name: `${lang}|off` } });
      return page(lang, ...TXT.unsub[lang]);
    }
    // confirm: nur beim ersten Klick Willkommens-Mail + Benachrichtigung
    if (found.data.unsubscribed !== false) {
      if (tag.status === 'off') return page(lang, ...TXT.bad[lang]); // abgemeldet bleibt abgemeldet, neu anmelden
      await resend(`${base}/${found.data.id}`, { method: 'PATCH', body: { unsubscribed: false, last_name: `${lang}|ok` } });
      const unsubUrl = await link('unsub', email, secret);
      const mail = welcomeMail(lang, unsubUrl);
      await resend('/emails', { method: 'POST', body: { from: FROM, to: [email], subject: mail.subject, html: mail.html, headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } });
      await resend('/emails', { method: 'POST', body: { from: FROM, to: [OWNER], subject: `Neue bestätigte Anmeldung: ${email}`, text: `Bestätigte Newsletter-Anmeldung auf zercy.app\n\nE-Mail: ${email}\nSprache: ${lang}\n` } });
    }
    return page(lang, ...TXT.confirmed[lang]);
  }

  // ── Geschützte Aktionen ────────────────────────────────────────────────────
  if ((req.headers.get('authorization') || '') !== `Bearer ${secret}`) return new Response('Unauthorized', { status: 401 });

  if (a === 'stats') {
    const list = await allContacts(audience);
    if (!list) return json({ error: 'Resend list failed' }, 502);
    const rows = list.map((c) => ({ email: c.email, created: c.created_at, unsubscribed: c.unsubscribed, ...parseTag(c.last_name) }));
    return json({ total: rows.length, active: rows.filter((r) => !r.unsubscribed).length, pending: rows.filter((r) => r.status === 'pending').length, off: rows.filter((r) => r.status === 'off').length, contacts: rows });
  }

  if (a === 'tag') {
    const email = String(url.searchParams.get('e') || '').trim().toLowerCase();
    const lang = mailLang(url.searchParams.get('lang'));
    const found = await resend(`${base}/${encodeURIComponent(email)}`);
    if (!found.ok || !found.data?.id) return json({ error: 'not found' }, 404);
    const status = found.data.unsubscribed ? (parseTag(found.data.last_name).status || 'off') : 'ok';
    const upd = await resend(`${base}/${found.data.id}`, { method: 'PATCH', body: { last_name: `${lang}|${status}` } });
    return json({ ok: upd.ok, email, tag: `${lang}|${status}` }, upd.ok ? 200 : 502);
  }

  // Ausgabe laden (statische Datei, wird mit der Seite deployt)
  const issueRes = await fetch(`${SITE}/newsletter/latest.json?ts=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' } });
  if (!issueRes.ok) return json({ sent: 0, reason: 'no issue file' });
  const issue = await issueRes.json();
  for (const l of ['de', 'en', 'es']) if (!issue[l]?.subject || !issue[l]?.city) return json({ error: `issue incomplete: ${l}` }, 500);

  if (a === 'preview') {
    const unsubUrl = await link('unsub', OWNER, secret);
    const out = [];
    for (const l of ['de', 'en', 'es']) {
      const mail = issueMail(l, issue, unsubUrl);
      const r = await resend('/emails', { method: 'POST', body: { from: FROM, to: [OWNER], subject: `[Vorschau ${l.toUpperCase()}] ${mail.subject}`, html: mail.html } });
      out.push({ lang: l, ok: r.ok, status: r.status });
      await new Promise((res) => setTimeout(res, 700)); // Resend: max. 2 Anfragen pro Sekunde
    }
    return json({ preview: issue.id, to: OWNER, out });
  }

  if (a === 'send') {
    const today = new Date().toISOString().slice(0, 10);
    if (issue.sendDate !== today && url.searchParams.get('force') !== '1') {
      return json({ sent: 0, reason: `issue ${issue.id} is dated ${issue.sendDate}, today is ${today}` });
    }
    const list = await allContacts(audience);
    if (!list) return json({ error: 'Resend list failed' }, 502);
    const active = list.filter((c) => c.unsubscribed === false);
    const mails = [];
    for (const c of active) {
      const lang = parseTag(c.last_name).lang || 'en';
      const unsubUrl = await link('unsub', c.email, secret);
      const mail = issueMail(lang, issue, unsubUrl);
      mails.push({ from: FROM, to: [c.email], subject: mail.subject, html: mail.html, headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
    }
    const results = [];
    for (let i = 0; i < mails.length; i += 100) {
      // Idempotency-Key: dieselbe Ausgabe geht innerhalb von 24 h nicht doppelt raus, auch wenn der Aufruf wiederholt wird.
      const r = await resend('/emails/batch', { method: 'POST', body: mails.slice(i, i + 100), headers: { 'Idempotency-Key': `zercy-pick-${issue.id}-${i}` } });
      results.push({ chunk: i, ok: r.ok, status: r.status, error: r.ok ? undefined : r.data });
    }
    const ok = results.every((r) => r.ok);
    await resend('/emails', { method: 'POST', body: { from: FROM, to: [OWNER], subject: `Zercy Pick ${issue.id}: ${ok ? 'verschickt' : 'FEHLER'} (${active.length} Empfänger)`, text: `Ausgabe ${issue.id}\nEmpfänger: ${active.length}\n${JSON.stringify(results, null, 2)}\n` } });
    return json({ issue: issue.id, recipients: active.length, results }, ok ? 200 : 502);
  }

  return json({ error: 'unknown action' }, 400);
}
