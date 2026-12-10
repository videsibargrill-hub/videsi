// Videsi Bar & Grill — "Videsi Family" sign-up + one-time 10% codes (Cloudflare Worker, free plan)
//
// What it does
//   POST /signup   public: saves the customer, gives ONE unique code per phone number / email
//   POST /check    staff (PIN): look up a code — shows who it belongs to and if it is still valid
//   POST /redeem   staff (PIN): marks a code as used so it can never be used again
//   POST /export   staff (PIN): downloads the whole customer list as a CSV (opens in Excel)
//   POST /orders   staff (PIN): today's open bills from Clover (needs CLOVER_REST_TOKEN with Orders read)
//   POST /apply    staff (PIN): checks the code, puts the 10% discount on the chosen Clover bill, marks the code used
//
// Settings (Cloudflare → Worker → Settings):
//   KV namespace binding  CLUB      (Workers & Pages → KV → create "videsi-club" → bind it as CLUB)
//   STAFF_PIN   (Secret)  the PIN staff type on videsibarandgrill.com/redeem.html
//   SITE                  https://videsibarandgrill.com
//   OFFER_DAYS            60   (how many days a code stays valid)
//   CARD_CODES            the printed pamphlet codes, comma separated (VC-XXXXX,...). A guest who scans a card's QR
//                         signs up with that card, and the card's code becomes their one-time 10% code.
//   CLOVER_REST_TOKEN (Secret, optional)  Clover API token with Customers read + write and Orders read + write.
//                         With it, every sign-up is also saved in Clover → Customers with a note
//                         "Videsi 10% code VID-XXXXX – NOT USED", and the note changes to USED when staff redeem it.
//   MERCHANT_ID           GVS3J6RNJM581
//   CLOVER_API            https://api.clover.com
//
// Never put the PIN in the website files.

const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L — easy to read out at the counter

export default {
  async fetch(req, env) {
    const site = env.SITE || 'https://videsibarandgrill.com';
    const origin = req.headers.get('Origin') || '';
    const allowed = origin === site || origin === site.replace('https://', 'https://www.') ||
                    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    const cors = {
      'Access-Control-Allow-Origin': allowed ? origin : site,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method !== 'POST') return json({ ok: true, service: 'videsi-club' });
    if (!env.CLUB) return json({ error: 'Server not set up yet (CLUB storage missing).' }, 500);

    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    let body = {};
    try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
    const ip = req.headers.get('CF-Connecting-IP') || 'local';

    try {
      if (path === '/signup') return json(...(await signup(body, env, ip)));
      if (['/check', '/redeem', '/export', '/orders', '/apply'].includes(path)) {
        const gate = await checkPin(body.pin, env, ip);
        if (gate) return json({ error: gate }, 401);
        if (path === '/check') return json(...(await check(body, env)));
        if (path === '/redeem') return json(...(await redeem(body, env)));
        if (path === '/orders') return json(...(await openOrders(env)));
        if (path === '/apply') return json(...(await applyToOrder(body, env)));
        const csv = await exportCsv(env);
        return new Response(csv, { headers: { ...cors, 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="videsi-customers-${today()}.csv"` } });
      }
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
};

const today = () => new Date().toISOString().slice(0, 10);
const clean = (s, n = 120) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length === 10 ? d : '';
}
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(5));
  return 'VID-' + Array.from(b, x => ALPHA[x % ALPHA.length]).join('');
}
async function bump(env, key, ttl) { // simple per-IP counter
  const n = (parseInt(await env.CLUB.get(key)) || 0) + 1;
  await env.CLUB.put(key, String(n), { expirationTtl: ttl });
  return n;
}
function status(rec) {
  if (rec.usedAt) return 'used';
  if (rec.expires && rec.expires < today()) return 'expired';
  return 'valid';
}

async function signup(b, env, ip) {
  if (b.website) return [{ ok: true, code: newCode() }]; // honeypot: bots fill the hidden field
  const name = clean(b.name, 80), email = clean(b.email, 120).toLowerCase(), phone = normPhone(b.phone);
  if (name.length < 2) return [{ error: 'Please enter your name.' }, 400];
  if (!phone) return [{ error: 'Please enter a 10-digit phone number.' }, 400];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [{ error: 'Please enter a valid email.' }, 400];
  if (b.consent !== true) return [{ error: 'Please tick the box to receive your code and offers.' }, 400];

  // already signed up? give back the SAME code — one code per person
  const existing = (await env.CLUB.get('phone:' + phone)) || (await env.CLUB.get('email:' + email));
  if (existing) {
    const rec = await env.CLUB.get('code:' + existing, 'json');
    if (rec) return [{ ok: true, already: true, code: rec.code, expires: rec.expires, status: status(rec), name: rec.name }];
  }
  if ((await bump(env, 'rl:' + ip, 3600)) > 8) return [{ error: 'Too many sign-ups from this connection. Please try later.' }, 429];

  let code;
  if (b.card) {
    const card = codeKey(b.card);
    if (!isCard(env, card)) return [{ error: 'This card code is not valid. Please check the code on your card.' }, 400];
    if (await env.CLUB.get('code:' + card)) return [{ error: 'This card has already been used to sign up. Ask our staff for a new card.' }, 409];
    code = card;
  } else {
    for (let i = 0; i < 6; i++) { code = newCode(); if (!(await env.CLUB.get('code:' + code))) break; }
  }
  const days = parseInt(env.OFFER_DAYS) || 60;
  const rec = {
    code, name, phone, email,
    event: clean(b.event, 40), eventDate: clean(b.eventDate, 20), guests: clean(b.guests, 10),
    source: clean(b.source, 40) || 'website',
    created: new Date().toISOString(),
    expires: new Date(Date.now() + days * 864e5).toISOString().slice(0, 10),
    consent: true, usedAt: '', usedBy: '', orderTotal: '',
  };
  if (b.card) rec.source = 'catering card';
  rec.cloverId = await cloverUpsert(env, rec);
  await save(env, rec);
  await env.CLUB.put('phone:' + phone, code);
  await env.CLUB.put('email:' + email, code);
  return [{ ok: true, code, expires: rec.expires, name }];
}

async function save(env, rec) {
  // the record also rides along as metadata so the CSV export needs one list call per 1000 people
  const meta = { ...rec }; delete meta.consent;
  let m = JSON.stringify(meta);
  if (m.length > 1000) { meta.email = meta.email.slice(0, 60); meta.name = meta.name.slice(0, 40); }
  await env.CLUB.put('code:' + rec.code, JSON.stringify(rec), { metadata: meta });
}

async function checkPin(pin, env, ip) {
  if (!env.STAFF_PIN) return 'Staff PIN not set on the server.';
  const fails = parseInt(await env.CLUB.get('pinfail:' + ip)) || 0;
  if (fails >= 10) return 'Too many wrong PINs. Try again in an hour.';
  if (String(pin || '') !== String(env.STAFF_PIN)) { await bump(env, 'pinfail:' + ip, 3600); return 'Wrong PIN.'; }
  return '';
}
function codeKey(c) {
  let s = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('VC')) return 'VC-' + s.slice(2);
  if (s.startsWith('VID')) s = s.slice(3);
  return 'VID-' + s;
}
function isCard(env, code) {
  return String(env.CARD_CODES || '').toUpperCase().split(/[\s,]+/).includes(code);
}
async function check(b, env) {
  const key = codeKey(b.code);
  const rec = await env.CLUB.get('code:' + key, 'json');
  if (!rec && isCard(env, key)) return [{ found: false, card: true, error: 'This card is not signed up yet. Ask the guest to scan the QR on the card and sign up (30 seconds), then check again.' }, 404];
  if (!rec) return [{ found: false, error: 'Code not found. Check the letters with the customer.' }, 404];
  return [{ found: true, status: status(rec), rec }];
}
async function redeem(b, env) {
  const rec = await env.CLUB.get('code:' + codeKey(b.code), 'json');
  if (!rec) return [{ error: 'Code not found.' }, 404];
  const st = status(rec);
  if (st !== 'valid') return [{ error: st === 'used' ? `Already used on ${rec.usedAt.slice(0, 10)}.` : `Expired on ${rec.expires}.`, status: st, rec }, 409];
  rec.usedAt = new Date().toISOString();
  rec.usedBy = clean(b.staff, 40);
  rec.orderTotal = clean(b.orderTotal, 12);
  if (!rec.cloverId) rec.cloverId = await cloverUpsert(env, rec); // signed up before Clover was linked
  else await cloverNote(env, rec.cloverId, noteFor(rec));
  await save(env, rec);
  return [{ ok: true, status: 'used', rec }];
}
async function exportCsv(env) {
  const cols = ['name', 'phone', 'email', 'code', 'cloverId', 'orderId', 'event', 'eventDate', 'guests', 'source', 'created', 'expires', 'usedAt', 'usedBy', 'orderTotal'];
  const rows = [cols.join(',')];
  let cursor;
  do {
    const page = await env.CLUB.list({ prefix: 'code:', cursor });
    for (const k of page.keys) {
      const r = k.metadata || (await env.CLUB.get(k.name, 'json')) || {};
      rows.push(cols.map(c => {
        let v = String(r[c] ?? '');
        if (/^[=+\-@]/.test(v)) v = "'" + v; // keep Excel from running formulas
        return '"' + v.replace(/"/g, '""') + '"';
      }).join(','));
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return '﻿' + rows.join('\r\n');
}

// ---------- Clover Customers (optional: only when CLOVER_REST_TOKEN is set) ----------
function noteFor(rec) {
  const d = s => new Date(s).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Toronto' });
  return rec.usedAt
    ? `Videsi 10% code ${rec.code} – USED ${d(rec.usedAt)}${rec.usedBy ? ' by ' + rec.usedBy : ''}`
    : `Videsi 10% code ${rec.code} – NOT USED (valid until ${rec.expires})`;
}
async function clover(env, path, method = 'GET', body) {
  const base = (env.CLOVER_API || 'https://api.clover.com') + '/v3/merchants/' + (env.MERCHANT_ID || 'GVS3J6RNJM581');
  const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + env.CLOVER_REST_TOKEN,
    'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error('clover ' + r.status);
  return r.status === 204 ? {} : r.json();
}
async function cloverNote(env, id, note) {
  if (!env.CLOVER_REST_TOKEN || !id) return;
  try {
    // keep any note staff already wrote; replace only our own line
    let old = '';
    try { old = ((await clover(env, `/customers/${id}?expand=metadata`)).metadata || {}).note || ''; } catch {}
    const kept = old.split('\n').filter(l => l && !l.startsWith('Videsi 10% code')).join('\n');
    await clover(env, `/customers/${id}/metadata`, 'POST', { note: (note + (kept ? '\n' + kept : '')).slice(0, 2000) });
  } catch {}
}
async function cloverUpsert(env, rec) {
  if (!env.CLOVER_REST_TOKEN) return '';
  try {
    let id = '';
    try {
      const found = await clover(env, `/customers?filter=${encodeURIComponent('phoneNumber=' + rec.phone)}&limit=1`);
      id = (found.elements && found.elements[0] && found.elements[0].id) || '';
    } catch {}
    if (!id) {
      const parts = rec.name.split(/\s+/);
      const c = await clover(env, '/customers', 'POST', {
        firstName: parts[0].slice(0, 64), lastName: parts.slice(1).join(' ').slice(0, 64),
        emailAddresses: [{ emailAddress: rec.email }], phoneNumbers: [{ phoneNumber: rec.phone }],
      });
      id = c.id || '';
    }
    await cloverNote(env, id, noteFor(rec));
    return id;
  } catch { return ''; }
}

// ---------- Put the 10% straight onto an open Clover bill ----------
async function openOrders(env) {
  if (!env.CLOVER_REST_TOKEN) return [{ error: 'Clover is not connected yet.' }, 400];
  const since = Date.now() - 16 * 3600e3; // bills opened in the last 16 hours
  const q = `/orders?filter=${encodeURIComponent('state=open')}&filter=${encodeURIComponent('createdTime>' + since)}` +
            `&expand=employee&orderBy=${encodeURIComponent('createdTime DESC')}&limit=40`;
  let r;
  try { r = await clover(env, q); } catch (e) { return [{ error: 'Could not reach Clover (' + e.message + ').' }, 502]; }
  const orders = (r.elements || []).map(o => ({
    id: o.id, title: o.title || '', note: (o.note || '').slice(0, 60), total: o.total || 0,
    created: o.createdTime, server: (o.employee && o.employee.name) || '',
  }));
  return [{ orders }];
}
async function applyToOrder(b, env) {
  if (!env.CLOVER_REST_TOKEN) return [{ error: 'Clover is not connected yet.' }, 400];
  const rec = await env.CLUB.get('code:' + codeKey(b.code), 'json');
  if (!rec) return [{ error: 'Code not found.' }, 404];
  const st = status(rec);
  if (st !== 'valid') return [{ error: st === 'used' ? `Already used on ${rec.usedAt.slice(0, 10)}.` : `Expired on ${rec.expires}.`, status: st, rec }, 409];
  const orderId = String(b.orderId || '').replace(/[^A-Z0-9]/gi, '');
  if (!orderId) return [{ error: 'Pick a bill first.' }, 400];
  let order;
  try { order = await clover(env, `/orders/${orderId}?expand=discounts`); } catch { return [{ error: 'That bill was not found in Clover.' }, 404]; }
  if (order.state && order.state !== 'open') return [{ error: 'That bill is already paid or closed.' }, 409];
  if ((order.discounts && order.discounts.elements || []).some(d => /Videsi 10%/.test(d.name || '')))
    return [{ error: 'This bill already has a Videsi 10% discount.' }, 409];
  try { await clover(env, `/orders/${orderId}/discounts`, 'POST', { name: `Videsi 10% ${rec.code}`, percentage: 10 }); }
  catch (e) { return [{ error: 'Clover did not accept the discount (' + e.message + '). Nothing was used — add it on the POS instead.' }, 502]; }
  rec.usedAt = new Date().toISOString();
  rec.usedBy = clean(b.staff, 40);
  rec.orderId = orderId;
  rec.orderTotal = order.total ? (order.total / 100).toFixed(2) : '';
  try { await clover(env, `/orders/${orderId}`, 'POST', { note: ((order.note ? order.note + ' | ' : '') + `Videsi 10% code ${rec.code} (${rec.name})`).slice(0, 255) }); } catch {}
  if (!rec.cloverId) rec.cloverId = await cloverUpsert(env, rec); else await cloverNote(env, rec.cloverId, noteFor(rec));
  await save(env, rec);
  return [{ ok: true, status: 'used', rec }];
}
