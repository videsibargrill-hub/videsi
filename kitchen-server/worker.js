// Videsi Kitchen — supplies & inventory server (Cloudflare Worker + D1)
// Powers https://videsibarandgrill.com/kitchen.html
//
// What it does
//   - Each cook logs in with their own PIN (so every request shows who asked).
//   - Anyone requests supplies -> live shopping list -> Executive chef taps "Bought" (qty + price) -> done.
//   - Shelf life per item -> reminders to check if bought stock is still good; thrown-out stock is costed as waste.
//   - Daily stock counts -> usage per day, days of stock left, reorder suggestions.
//   - Spend reports by item / category / supplier for kitchen costing. CSV export.
//   - AI (Claude Haiku): type an order in any words (English / Hindi / Gujarati mix) and it fills the list;
//     ask questions like "what are we running low on?" or "how much did we spend on paneer this month?".
//
// Bindings / variables (Worker -> Settings):
//   DB                 D1 database binding (database "videsi-kitchen"). Tables are created automatically.
//   OWNER_PIN          (Secret) owner/manager PIN. First login with it creates the "Owner" account.
//   PIN_SALT           (Secret, optional) leave unset: a random one is created and kept in the database.
//   ANTHROPIC_API_KEY  (Secret, optional) enables the AI features. Without it, everything else still works.
//   SITE               (Text) https://videsibarandgrill.com
//   AI_DAILY_CAP       (Text, optional) default 200 AI calls per day.

const MODEL = 'claude-haiku-5-5';
const ROLES = ['cook', 'chef', 'manager'];
const RANK = { cook: 1, chef: 2, manager: 3 };
const SESSION_DAYS = 30;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'cook', pin_hash TEXT UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, email TEXT, notes TEXT, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT, unit TEXT, supplier_id INTEGER, par REAL DEFAULT 0, last_price REAL, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, qty REAL NOT NULL, note TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, created_by INTEGER, approved_at INTEGER, approved_by INTEGER, ordered_at INTEGER, ordered_by INTEGER, supplier_id INTEGER, received_at INTEGER, received_by INTEGER, received_qty REAL, unit_price REAL, cancelled_at INTEGER, cancelled_by INTEGER)`,
  `CREATE INDEX IF NOT EXISTS orders_status ON orders(status)`,
  `CREATE INDEX IF NOT EXISTS orders_item ON orders(item_id, received_at)`,
  `CREATE TABLE IF NOT EXISTS counts (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, qty REAL NOT NULL, counted_at INTEGER NOT NULL, counted_by INTEGER)`,
  `CREATE INDEX IF NOT EXISTS counts_item ON counts(item_id, counted_at)`,
  `CREATE TABLE IF NOT EXISTS throttle (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id INTEGER, created_at INTEGER)`,
];

// A starting list for a Punjabi + Desi Chinese kitchen. The manager edits it (units, par levels, suppliers) in the app.
// Default shelf life in days per category (edit per item in the app). null = no freshness reminder.
const SHELF = { Vegetables: 5, Dairy: 7, Meat: 2, 'Dry goods': 180, Spices: 365, 'Sauces & oil': 180, Packaging: null, Cleaning: null };
const SHELF_ITEM = { 'Cilantro (bunch)': 3, 'Mint (bunch)': 3, 'Spring onion (bunch)': 3, 'Green chilli': 7, 'Mushroom': 4, 'Onion': 21, 'Potato': 21, 'Garlic (peeled)': 7, 'Ginger': 14, 'Lemon': 14, 'Carrot': 14, 'Cabbage': 10, 'Paneer': 5, 'Heavy cream (L)': 7, 'Milk (L)': 6, 'Yogurt / dahi': 10, 'Butter': 30, 'Ghee': 180, 'Cheese (shredded)': 14, 'Eggs (tray)': 21, 'Fish': 2, 'Shrimp': 2, 'Ginger-garlic paste': 14 };
const STARTER = [
  ['Vegetables', 'kg', ['Onion', 'Tomato', 'Potato', 'Ginger', 'Garlic (peeled)', 'Green chilli', 'Cilantro (bunch)', 'Capsicum / bell pepper', 'Cabbage', 'Carrot', 'Cauliflower', 'Spring onion (bunch)', 'Lemon', 'Mint (bunch)', 'Mushroom', 'Cucumber', 'Beans']],
  ['Dairy', 'kg', ['Paneer', 'Butter', 'Yogurt / dahi', 'Heavy cream (L)', 'Milk (L)', 'Ghee', 'Cheese (shredded)']],
  ['Meat', 'kg', ['Chicken boneless', 'Chicken bone-in', 'Chicken wings', 'Goat / mutton', 'Fish', 'Shrimp', 'Eggs (tray)']],
  ['Dry goods', 'kg', ['Basmati rice', 'Atta (wheat flour)', 'Maida (all-purpose flour)', 'Besan (gram flour)', 'Cornstarch', 'Sugar', 'Salt', 'Toor dal', 'Chana dal', 'Rajma', 'Chole (chickpeas)', 'Urad dal (whole)', 'Hakka noodles', 'Cashews', 'Poha', 'Sooji / rava']],
  ['Spices', 'kg', ['Red chilli powder', 'Kashmiri chilli powder', 'Turmeric', 'Coriander powder', 'Cumin seeds', 'Garam masala', 'Kasuri methi', 'Chaat masala', 'Black pepper', 'Tandoori masala', 'Biryani masala', 'Bay leaves', 'Cardamom', 'Whole red chilli']],
  ['Sauces & oil', 'bottle', ['Cooking oil (jug)', 'Soy sauce', 'Green chilli sauce', 'Red chilli sauce', 'Vinegar', 'Schezwan sauce', 'Ketchup', 'Tomato puree (can)', 'Ginger-garlic paste']],
  ['Packaging', 'case', ['Takeout containers (small)', 'Takeout containers (large)', 'Foil trays', 'Takeout bags', 'Gloves (box)', 'Napkins', 'Cling wrap', 'Foil roll']],
  ['Cleaning', 'unit', ['Dish soap', 'Sanitizer', 'Garbage bags (case)', 'Paper towel (case)']],
];

export default {
  // Every minute: forward new Videsi Orders alerts (bookings, website orders, calls, inquiries) to WhatsApp.
  async scheduled(event, env, ctx) {
    if (!env.DB || !env.STAFF_ALERTS) return;
    await ensureSchema(env);
    ctx.waitUntil(forwardStaffAlerts(env).catch(() => {}));
  },
  async fetch(req, env, ctx) {
    const site = env.SITE || 'https://videsibarandgrill.com';
    const origin = req.headers.get('Origin') || '';
    const allowed = !origin || origin === site || origin === site.replace('https://', 'https://www.');
    const cors = {
      'Access-Control-Allow-Origin': allowed && origin ? origin : site,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Token',
      'Vary': 'Origin',
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (!allowed) return json({ error: 'Forbidden' }, 403);
    if (!env.DB) return json({ error: 'Server not set up yet (D1 database "DB" is missing).' }, 503);

    try {
      await ensureSchema(env);
      const url = new URL(req.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';
      let body = {};
      if (req.method === 'POST') { try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); } }

      if (path === '/login') return json(await login(env, req, body));

      const me = await auth(env, req);
      if (!me) return json({ error: 'Please log in again (PIN).' }, 401);
      // Shared kitchen code: the person picks their name; it is saved as who did it. Permissions stay "cook".
      me.actor = me.id;
      if (me.shared && body.as_user) {
        const a = await env.DB.prepare('SELECT id, role FROM users WHERE id=? AND active=1 AND (shared IS NULL OR shared=0)').bind(Number(body.as_user)).first();
        if (a) { me.actor = a.id; if (a.role === 'chef' || a.role === 'manager') me.role = 'chef'; } // Akash or Kush picked on the kitchen code = shopper actions (Bought); manager screens stay behind Kush's own PIN
      }
      if (me.shared && req.method === 'POST' && !['/logout', '/ai/parse', '/ai/ask'].includes(path) && me.actor === me.id) return json({ error: 'Pick your name first.' }, 400);
      const need = (role) => { if (RANK[me.role] < RANK[role]) throw httpErr(403, 'Only the ' + (role === 'chef' ? 'executive chef or manager' : 'manager') + ' can do that.'); };

      switch (path) {
        case '/logout': await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(req.headers.get('X-Token')).run(); return json({ ok: true });
        case '/data': return json(await data(env, me));
        case '/order': { const res = await createOrders(env, me, body); ctx.waitUntil(orderAlert(env, me, body).catch(() => {})); return json(res); }
        case '/push/key': return json({ key: (await vapidKeys(env)).pub });
        case '/push/sub': return json(await pushSub(env, me, body));
        case '/alerts/latest': return json(JSON.parse(((await env.DB.prepare("SELECT v FROM settings WHERE k='last_alert'").first()) || {}).v || '{}'));
        case '/order/update': return json(await updateOrder(env, me, body, need));
        case '/count': return json(await saveCounts(env, me, body));
        case '/fresh': return json(await freshCheck(env, me, body));
        case '/report': return json(await report(env, Number(url.searchParams.get('days')) || 30, url.searchParams.get('month'), RANK[me.role] >= RANK.manager));
        case '/history': return json(await history(env, Number(url.searchParams.get('item'))));
        case '/export': return csvExport(env, cors, Number(url.searchParams.get('days')) || 90);
        case '/ai/parse': return json(await aiParse(env, me, body));
        case '/item/quick': return json(await quickItem(env, me, body));
        case '/ai/ask': return json(await aiAsk(env, me, body));
        case '/admin/user': need('manager'); return json(await saveUser(env, me, body));
        case '/admin/item': need('chef'); return json(await saveItem(env, body));
        case '/admin/supplier': need('chef'); return json(await saveSupplier(env, body));
        case '/admin/starter': need('manager'); return json(await loadStarter(env));
        case '/admin/kitchen-code': need('manager'); return json(await setKitchenCode(env, body));
        default: return json({ error: 'Not found' }, 404);
      }
    } catch (e) {
      if (e && e.status) return json({ error: e.message }, e.status);
      return json({ error: 'Server error', detail: String(e && e.message || e).slice(0, 200) }, 500);
    }
  },
};

function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
const now = () => Date.now();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const txt = (v, max = 120) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

let schemaReady = false;
const MIGRATIONS = [
  'ALTER TABLE items ADD COLUMN shelf_days REAL',
  'ALTER TABLE orders ADD COLUMN next_check_at INTEGER',
  'ALTER TABLE orders ADD COLUMN fresh_status TEXT',
  'ALTER TABLE orders ADD COLUMN fresh_at INTEGER',
  'ALTER TABLE orders ADD COLUMN fresh_by INTEGER',
  'ALTER TABLE orders ADD COLUMN waste_qty REAL',
  'ALTER TABLE items ADD COLUMN source TEXT',
  'ALTER TABLE users ADD COLUMN phone TEXT',
  'ALTER TABLE users ADD COLUMN shared INTEGER',
  'ALTER TABLE users ADD COLUMN wa_key TEXT',
  'ALTER TABLE items ADD COLUMN created_by INTEGER',
  'ALTER TABLE items ADD COLUMN created_at INTEGER',
];
const CATS = ['Vegetables', 'Dairy', 'Meat', 'Dry goods', 'Spices', 'Sauces & oil', 'Packaging', 'Cleaning', 'Bar', 'Other'];
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  const cols = {};
  for (const t of ['items', 'orders', 'users']) cols[t] = new Set((await env.DB.prepare(`PRAGMA table_info(${t})`).all()).results.map((c) => c.name));
  for (const m of MIGRATIONS) { const [, t, c] = /ALTER TABLE (\w+) ADD COLUMN (\w+)/.exec(m); if (!cols[t].has(c)) await env.DB.prepare(m).run(); }
  schemaReady = true;
}

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
// PINs are stored hashed with a secret salt. If PIN_SALT isn't set, one is made once and kept in the database.
let saltCache = null;
async function salt(env) {
  if (env.PIN_SALT) return env.PIN_SALT;
  if (saltCache) return saltCache;
  let row = await env.DB.prepare("SELECT v FROM settings WHERE k='salt'").first();
  if (!row) {
    await env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('salt', ?)").bind(crypto.randomUUID() + crypto.randomUUID()).run();
    row = await env.DB.prepare("SELECT v FROM settings WHERE k='salt'").first();
  }
  return (saltCache = row.v);
}
const pinHash = async (env, pin) => sha('videsi-kitchen:' + (await salt(env)) + ':' + pin);

async function throttle(env, key, max, windowMs) {
  const row = await env.DB.prepare('SELECT n, until FROM throttle WHERE k=?').bind(key).first();
  const t = now();
  if (row && row.until > t && row.n >= max) return false;
  if (!row || row.until <= t) await env.DB.prepare('INSERT OR REPLACE INTO throttle (k,n,until) VALUES (?,1,?)').bind(key, t + windowMs).run();
  else await env.DB.prepare('UPDATE throttle SET n=n+1 WHERE k=?').bind(key).run();
  return true;
}

async function login(env, req, body) {
  const pin = String(body.pin || '').trim();
  if (!/^\d{4,8}$/.test(pin)) throw httpErr(400, 'PIN must be 4 to 8 digits.');
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const failKey = 'loginfail:' + ip;
  const f = await env.DB.prepare('SELECT n, until FROM throttle WHERE k=?').bind(failKey).first();
  if (f && f.until > now() && f.n >= 8) throw httpErr(429, 'Too many wrong PINs. Wait 15 minutes.');

  let user = null;
  if (env.OWNER_PIN && pin === String(env.OWNER_PIN)) {
    user = await env.DB.prepare("SELECT * FROM users WHERE pin_hash='owner'").first();
    if (!user) {
      await env.DB.prepare("INSERT INTO users (name, role, pin_hash, active, created_at) VALUES ('Owner','manager','owner',1,?)").bind(now()).run();
      user = await env.DB.prepare("SELECT * FROM users WHERE pin_hash='owner'").first();
    }
  } else {
    user = await env.DB.prepare('SELECT * FROM users WHERE pin_hash=? AND active=1').bind(await pinHash(env, pin)).first();
  }
  if (!user) { await throttle(env, failKey, 1e9, 15 * 60 * 1000); throw httpErr(401, 'Wrong PIN.'); }
  const token = crypto.randomUUID() + crypto.randomUUID().slice(0, 8);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?,?,?)').bind(token, user.id, now() + SESSION_DAYS * 864e5),
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now()),
    env.DB.prepare('DELETE FROM throttle WHERE k=?').bind(failKey),
  ]);
  return { token, user: pub(user) };
}

async function auth(env, req) {
  const token = req.headers.get('X-Token');
  if (!token) return null;
  const u = await env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1').bind(token, now()).first();
  return u || null;
}
const pub = (u) => ({ id: u.id, name: u.name, role: u.role, active: u.active, owner: u.pin_hash === 'owner', phone: u.phone || null, shared: !!u.shared, hasPin: !!u.pin_hash, whatsapp: !!(u.wa_key && u.phone) });

async function data(env, me) {
  const since = now() - 21 * 864e5;
  const [users, suppliers, items, orders, lastCounts] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM users ORDER BY active DESC, name'),
    env.DB.prepare('SELECT * FROM suppliers ORDER BY active DESC, name'),
    env.DB.prepare('SELECT * FROM items ORDER BY active DESC, category, name'),
    env.DB.prepare("SELECT * FROM orders WHERE status IN ('requested','approved','ordered') OR created_at > ? OR received_at > ? ORDER BY created_at DESC LIMIT 400").bind(since, since),
    env.DB.prepare('SELECT c.item_id, c.qty, c.counted_at, c.counted_by FROM counts c JOIN (SELECT item_id, MAX(counted_at) m FROM counts GROUP BY item_id) x ON x.item_id=c.item_id AND x.m=c.counted_at'),
  ]);
  const fresh = await env.DB.prepare("SELECT id, item_id, received_qty, received_at, next_check_at, fresh_status FROM orders WHERE status='received' AND next_check_at IS NOT NULL AND next_check_at <= ? AND (fresh_status IS NULL OR fresh_status='good') ORDER BY next_check_at").bind(now() + 864e5 / 2).all();
  const lastOrder = await env.DB.prepare("SELECT item_id, MAX(COALESCE(ordered_at, approved_at, created_at)) at FROM orders WHERE status IN ('ordered','received') GROUP BY item_id").all();
  return {
    me: pub(me),
    users: users.results.map(pub),
    suppliers: suppliers.results,
    items: items.results,
    orders: orders.results,
    lastCounts: lastCounts.results,
    lastOrdered: lastOrder.results,
    freshDue: fresh.results,
    ai: !!env.ANTHROPIC_API_KEY,
  };
}

async function nameOf(env, id) { return ((await env.DB.prepare('SELECT name FROM users WHERE id=?').bind(id).first()) || {}).name || ''; }
async function createOrders(env, me, body) {
  const lines = Array.isArray(body.lines) ? body.lines.slice(0, 60) : [];
  if (!lines.length) throw httpErr(400, 'Add at least one item.');
  const ids = new Set((await env.DB.prepare('SELECT id FROM items WHERE active=1').all()).results.map((r) => r.id));
  const t = now();
  const auto = RANK[me.role] >= RANK.chef; // executive chef / manager requests are approved straight away
  const stmts = [];
  // If the item is already on the shopping list (not bought yet), add to that line instead of making a duplicate.
  const open = Object.fromEntries((await env.DB.prepare("SELECT id, item_id, note FROM orders WHERE status IN ('requested','approved')").all()).results.map((o) => [o.item_id, o]));
  for (const l of lines) {
    const item = Number(l.item_id), qty = num(l.qty);
    if (!ids.has(item) || !(qty > 0) || qty > 100000) continue;
    if (open[item]) {
      const note = [open[item].note, txt(l.note, 140) ? (await nameOf(env, me.actor)) + ': ' + txt(l.note, 140) : null].filter(Boolean).join(' · ').slice(0, 280) || null;
      stmts.push(env.DB.prepare('UPDATE orders SET qty=qty+?, note=? WHERE id=?').bind(qty, note, open[item].id));
      continue;
    }
    stmts.push(env.DB.prepare('INSERT INTO orders (item_id, qty, note, status, created_at, created_by, approved_at, approved_by) VALUES (?,?,?,?,?,?,?,?)')
      .bind(item, qty, txt(l.note, 140) || null, auto ? 'approved' : 'requested', t, me.actor, auto ? t : null, auto ? me.actor : null));
  }
  if (!stmts.length) throw httpErr(400, 'Nothing valid to order.');
  await env.DB.batch(stmts);
  return { ok: true, added: stmts.length };
}

async function updateOrder(env, me, body, need) {
  const id = Number(body.id);
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();
  if (!o) throw httpErr(404, 'Order not found.');
  const t = now();
  const a = body.action;
  if (a === 'approve') {
    need('chef');
    if (o.status !== 'requested') throw httpErr(409, 'Already ' + o.status + '.');
    const qty = num(body.qty) > 0 ? num(body.qty) : o.qty;
    await env.DB.prepare("UPDATE orders SET status='approved', qty=?, approved_at=?, approved_by=? WHERE id=?").bind(qty, t, me.id, id).run();
  } else if (a === 'ordered') {
    need('chef');
    if (!['requested', 'approved'].includes(o.status)) throw httpErr(409, 'Already ' + o.status + '.');
    const sup = Number(body.supplier_id) || null;
    await env.DB.prepare("UPDATE orders SET status='ordered', ordered_at=?, ordered_by=?, supplier_id=COALESCE(?, supplier_id, (SELECT supplier_id FROM items WHERE id=?)), approved_at=COALESCE(approved_at,?), approved_by=COALESCE(approved_by,?) WHERE id=?")
      .bind(t, me.id, sup, o.item_id, t, me.id, id).run();
  } else if (a === 'receive') {
    if (!['approved', 'ordered'].includes(o.status) && !(o.status === 'requested' && RANK[me.role] >= RANK.chef)) throw httpErr(409, o.status === 'requested' ? 'Chef must approve it first.' : 'Already ' + o.status + '.');
    const shelf = (await env.DB.prepare('SELECT shelf_days FROM items WHERE id=?').bind(o.item_id).first() || {}).shelf_days;
    const rq = num(body.received_qty) >= 0 ? num(body.received_qty) : o.qty;
    const price = body.unit_price === '' || body.unit_price == null ? null : num(body.unit_price);
    if (price != null && !(price >= 0)) throw httpErr(400, 'Price must be a number.');
    const sup = Number(body.supplier_id) || null;
    const nextCheck = shelf > 0 ? t + Math.max(0.5, shelf - 1) * 864e5 : null; // remind 1 day before the end of its shelf life
    const stmts = [env.DB.prepare("UPDATE orders SET status='received', received_at=?, received_by=?, received_qty=?, unit_price=?, next_check_at=?, supplier_id=COALESCE(?, supplier_id,(SELECT supplier_id FROM items WHERE id=?)), approved_at=COALESCE(approved_at,?), approved_by=COALESCE(approved_by,?), ordered_at=COALESCE(ordered_at,?), ordered_by=COALESCE(ordered_by,?) WHERE id=?").bind(t, me.actor, rq, price, nextCheck, sup, o.item_id, t, me.actor, t, me.actor, id)];
    if (price != null) stmts.push(env.DB.prepare('UPDATE items SET last_price=? WHERE id=?').bind(price, o.item_id));
    await env.DB.batch(stmts);
  } else if (a === 'cancel') {
    if (o.status === 'received' || o.status === 'cancelled') throw httpErr(409, 'Already ' + o.status + '.');
    if (o.created_by !== me.actor) need('chef');
    await env.DB.prepare("UPDATE orders SET status='cancelled', cancelled_at=?, cancelled_by=? WHERE id=?").bind(t, me.actor, id).run();
  } else throw httpErr(400, 'Unknown action.');
  return { ok: true };
}

async function saveCounts(env, me, body) {
  const lines = Array.isArray(body.lines) ? body.lines.slice(0, 300) : [];
  const ids = new Set((await env.DB.prepare('SELECT id FROM items').all()).results.map((r) => r.id));
  const t = now();
  const stmts = lines.filter((l) => ids.has(Number(l.item_id)) && num(l.qty) >= 0 && num(l.qty) < 1e6)
    .map((l) => env.DB.prepare('INSERT INTO counts (item_id, qty, counted_at, counted_by) VALUES (?,?,?,?)').bind(Number(l.item_id), num(l.qty), t, me.actor));
  if (!stmts.length) throw httpErr(400, 'Enter at least one count.');
  await env.DB.batch(stmts);
  return { ok: true, saved: stmts.length };
}

// ---------- Automatic phone alerts (Web Push) ----------
// Akash / Kush tap "Get order alerts" once on their phone. Every new order then pops up as a notification.
// Pushes carry no data; the phone's app fetches the newest alert text with its login.
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function vapidKeys(env) {
  const row = await env.DB.prepare("SELECT v FROM settings WHERE k='vapid'").first();
  if (row) return JSON.parse(row.v);
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const k = { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
  await env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('vapid', ?)").bind(JSON.stringify(k)).run();
  return JSON.parse((await env.DB.prepare("SELECT v FROM settings WHERE k='vapid'").first()).v);
}
async function vapidAuth(env, endpoint, keys) {
  const k = keys || await vapidKeys(env);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:videsibargrill@gmail.com' });
  const key = await crypto.subtle.importKey('jwk', k.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + k.pub;
}
async function pushSub(env, me, b) {
  const ep = String((b.sub && b.sub.endpoint) || '');
  if (!/^https:\/\//.test(ep) || ep.length > 1000) throw httpErr(400, 'Bad subscription.');
  if (b.off) { await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(ep).run(); return { ok: true }; }
  await env.DB.prepare('INSERT OR REPLACE INTO push_subs (endpoint, user_id, created_at) VALUES (?,?,?)').bind(ep, me.actor, now()).run();
  return { ok: true };
}
async function orderAlert(env, me, body) {
  const lines = Array.isArray(body.lines) ? body.lines.slice(0, 60) : [];
  const items = Object.fromEntries((await env.DB.prepare('SELECT id, name, unit FROM items').all()).results.map((i) => [i.id, i]));
  const list = lines.filter((l) => items[Number(l.item_id)] && num(l.qty) > 0).map((l) => { const i = items[Number(l.item_id)]; return i.name + ' ' + num(l.qty) + ' ' + i.unit; });
  if (!list.length) return;
  const who = await nameOf(env, me.actor);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('last_alert', ?)").bind(JSON.stringify({ title: '🛒 ' + who + ' ordered ' + list.length + ' item(s)', body: list.join(', ').slice(0, 300), ts: now() })).run();
  const subs = (await env.DB.prepare('SELECT endpoint FROM push_subs').all()).results; // every alert phone gets every order
  const dead = [];
  await Promise.all(subs.map(async (s) => {
    try {
      const r = await fetch(s.endpoint, { method: 'POST', headers: { Authorization: await vapidAuth(env, s.endpoint), TTL: '3600', Urgency: 'high', 'Content-Length': '0' } });
      if (r.status === 404 || r.status === 410) dead.push(s.endpoint);
    } catch (e) {}
  }));
  for (const d of dead) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(d).run();
  await staffAppAlert(env, who, list);
  await whatsappAlert(env, '🛒 Videsi kitchen — ' + who + ' ordered:\n' + list.map((x) => '• ' + x).join('\n') + '\nhttps://videsibarandgrill.com/kitchen.html');
}
async function forwardStaffAlerts(env) {
  const last = Number(((await env.DB.prepare("SELECT v FROM settings WHERE k='wa_last'").first()) || {}).v || 0);
  const feed = (await env.STAFF_ALERTS.get('feed', 'json')) || [];
  const newest = feed.reduce((m, e) => Math.max(m, e.ts || 0), last);
  if (!last) { await env.DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('wa_last', ?)").bind(String(newest || now())).run(); return; } // first run: start from now
  const fresh = feed.filter((e) => e.ts > last && e.kind !== 'kitchen' && e.kind !== 'test').sort((a, b) => a.ts - b.ts).slice(0, 10);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('wa_last', ?)").bind(String(newest)).run();
  for (const e of fresh) {
    const ph = e.phone && String(e.phone).length === 10 ? '\n📞 ' + String(e.phone).replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3') : '';
    await whatsappAlert(env, 'Videsi — ' + e.title + (e.name ? '\n' + e.name : '') + ph + ((e.lines || []).length ? '\n' + e.lines.slice(0, 12).join('\n') : '') + (e.total ? '\n' + e.total : '') + '\nOpen Videsi Orders to respond.');
  }
}
// WhatsApp via CallMeBot (free): each person with a phone + their own CallMeBot key gets every order.
async function whatsappAlert(env, text) {
  const rows = (await env.DB.prepare("SELECT phone, wa_key FROM users WHERE active=1 AND phone IS NOT NULL AND wa_key IS NOT NULL AND wa_key<>''").all()).results;
  await Promise.all(rows.map((u) => fetch('https://api.callmebot.com/whatsapp.php?phone=%2B' + u.phone + '&apikey=' + encodeURIComponent(u.wa_key) + '&text=' + encodeURIComponent(text.slice(0, 900))).catch(() => {})));
}
// Also ring the "Videsi Orders" staff app (tablet + phones with alerts on), using its own storage and keys.
// Needs the KV binding STAFF_ALERTS = the same namespace as videsi-pay's ALERTS. Nobody-answered reminders come from videsi-pay.
async function staffAppAlert(env, who, list) {
  const kv = env.STAFF_ALERTS;
  if (!kv) return;
  const ev = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), ts: Date.now(), kind: 'kitchen', title: '🛒 KITCHEN ORDER', name: who, lines: list.slice(0, 20) };
  const feed = ((await kv.get('feed', 'json')) || []).filter((e) => e.ts > Date.now() - 3 * 864e5);
  feed.unshift(ev);
  await kv.put('feed', JSON.stringify(feed.slice(0, 400)));
  const keys = await kv.get('vapid', 'json');
  const subs = (await kv.get('subs', 'json')) || [];
  if (!keys) return;
  await Promise.all(subs.map((s) => vapidAuth(env, s.endpoint, keys).then((a) => fetch(s.endpoint, { method: 'POST', headers: { Authorization: a, TTL: '600', Urgency: 'high', 'Content-Length': '0' } })).catch(() => {})));
}

// ---------- Freshness checks ----------
// good = still fine, check again in 1 day; used = all used up (no more reminders); waste = thrown out (qty is costed as waste)
async function freshCheck(env, me, b) {
  const o = await env.DB.prepare("SELECT * FROM orders WHERE id=? AND status='received'").bind(Number(b.id)).first();
  if (!o) throw httpErr(404, 'Not found.');
  const t = now();
  if (b.result === 'good') await env.DB.prepare("UPDATE orders SET fresh_status='good', fresh_at=?, fresh_by=?, next_check_at=? WHERE id=?").bind(t, me.actor, t + 864e5, o.id).run();
  else if (b.result === 'used') await env.DB.prepare("UPDATE orders SET fresh_status='used', fresh_at=?, fresh_by=?, next_check_at=NULL WHERE id=?").bind(t, me.actor, o.id).run();
  else if (b.result === 'waste') {
    const q = num(b.waste_qty) >= 0 ? Math.min(num(b.waste_qty), o.received_qty || 0) : (o.received_qty || 0);
    await env.DB.prepare("UPDATE orders SET fresh_status='waste', fresh_at=?, fresh_by=?, waste_qty=?, next_check_at=NULL WHERE id=?").bind(t, me.actor, q, o.id).run();
  } else throw httpErr(400, 'Unknown result.');
  return { ok: true };
}

// ---------- Reports, usage and reorder suggestions ----------
async function report(env, days, month, mgr) {
  days = Math.min(Math.max(days, 1), 366);
  let from = now() - days * 864e5, to = now() + 1, label = 'Last ' + days + ' days';
  if (/^\d{4}-\d{2}$/.test(month || '')) { // calendar month, Toronto time (approx. UTC-5)
    const [y, mo] = month.split('-').map(Number);
    from = Date.UTC(y, mo - 1, 1, 5); to = Date.UTC(y, mo, 1, 5);
    days = Math.max(1, (Math.min(to, now()) - from) / 864e5); label = new Date(Date.UTC(y, mo - 1, 15)).toLocaleString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  const histFrom = Math.min(from, now() - 60 * 864e5);
  const habits = (await env.DB.prepare("SELECT item_id, qty, COALESCE(received_at, ordered_at, created_at) at FROM orders WHERE status IN ('ordered','received') AND created_at > ? ORDER BY at").bind(now() - 120 * 864e5).all()).results;
  const [items, suppliers, received, counts, pending] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM items'),
    env.DB.prepare('SELECT id, name FROM suppliers'),
    env.DB.prepare("SELECT item_id, received_qty, unit_price, received_at, supplier_id FROM orders WHERE status='received' AND received_at > ?").bind(histFrom),
    env.DB.prepare('SELECT item_id, qty, counted_at, counted_by FROM counts WHERE counted_at > ? ORDER BY counted_at').bind(histFrom),
    env.DB.prepare("SELECT item_id, SUM(qty) q FROM orders WHERE status IN ('requested','approved','ordered') GROUP BY item_id"),
  ]);
  const wasteRows = (await env.DB.prepare("SELECT o.item_id, o.waste_qty, o.unit_price, o.fresh_at, i.name, i.unit, i.last_price FROM orders o JOIN items i ON i.id=o.item_id WHERE o.fresh_status='waste' AND o.fresh_at > ? AND o.fresh_at <= ?").bind(from, to).all()).results;
  const waste = wasteRows.map((w) => ({ name: w.name, qty: w.waste_qty, unit: w.unit, cost: round2((w.waste_qty || 0) * (w.unit_price ?? w.last_price ?? 0)), at: w.fresh_at }));
  const supName = Object.fromEntries(suppliers.results.map((s) => [s.id, s.name]));
  const pend = Object.fromEntries(pending.results.map((p) => [p.item_id, p.q]));
  const byItem = {}, byCat = {}, bySup = {}, byWeek = {};
  let total = 0, unpriced = 0;
  for (const r of received.results) {
    if (r.received_at <= from || r.received_at > to) continue;
    if (r.unit_price == null) { unpriced++; continue; }
    const cost = (r.received_qty || 0) * r.unit_price;
    const it = items.results.find((i) => i.id === r.item_id) || {};
    total += cost;
    byItem[r.item_id] = (byItem[r.item_id] || 0) + cost;
    byCat[it.category || 'Other'] = (byCat[it.category || 'Other'] || 0) + cost;
    const sn = supName[r.supplier_id || it.supplier_id] || 'No supplier';
    bySup[sn] = (bySup[sn] || 0) + cost;
    const wk = weekStart(r.received_at);
    byWeek[wk] = (byWeek[wk] || 0) + cost;
  }

  const stock = [], alerts = [];
  for (const it of items.results) {
    if (!it.active) continue;
    const cs = counts.results.filter((c) => c.item_id === it.id);
    const rs = received.results.filter((r) => r.item_id === it.id);
    let used = 0, span = 0;
    const pairs = [];
    for (let i = 1; i < cs.length; i++) {
      const a = cs[i - 1], b = cs[i];
      const recv = rs.filter((r) => r.received_at > a.counted_at && r.received_at <= b.counted_at).reduce((s, r) => s + (r.received_qty || 0), 0);
      const u = a.qty + recv - b.qty;
      const d = (b.counted_at - a.counted_at) / 864e5;
      if (d > 0.2) pairs.push({ a, b, recv, u, d, rate: u / d });
      if (u >= 0 && d > 0.2) { used += u; span += d; }
    }
    // Missing-stock watch: compare each gap between two counts with this item's normal daily use.
    const rates = pairs.filter((x) => x.u >= 0).map((x) => x.rate).sort((x, y) => x - y);
    const base = rates.length >= 3 ? rates[Math.floor(rates.length / 2)] : null; // median = normal use per day
    for (const x of pairs) {
      if (x.b.counted_at <= from || x.b.counted_at > to) continue;
      const price = it.last_price || 0;
      if (x.u < -0.01) {
        alerts.push({ type: 'count_up', item_id: it.id, name: it.name, unit: it.unit, at: x.b.counted_at, counted_by: x.b.counted_by, prev_by: x.a.counted_by,
          text: `Count went UP by ${round(-x.u)} ${it.unit} with no purchase recorded (${round(x.a.qty)} → ${round(x.b.qty)}). A purchase was not entered, or a count is wrong.` });
      } else if (base != null && base > 0) {
        const extra = x.u - base * x.d;
        if (x.rate > base * 2 && extra >= Math.max(1, (it.par || 0) * 0.25)) {
          alerts.push({ type: 'missing', item_id: it.id, name: it.name, unit: it.unit, at: x.b.counted_at, counted_by: x.b.counted_by, prev_by: x.a.counted_by, extra: round(extra), value: round2(extra * price),
            text: `${round(x.u)} ${it.unit} gone in ${round(x.d)} day(s); normal is about ${round(base * x.d)}. About ${round(extra)} ${it.unit} more than usual${price ? ' (≈ $' + round2(extra * price) + ')' : ''}.` });
        }
      }
    }
    const avg = span >= 1 ? used / span : null;
    const last = cs[cs.length - 1];
    let est = null;
    if (last) {
      const since = rs.filter((r) => r.received_at > last.counted_at).reduce((s, r) => s + (r.received_qty || 0), 0);
      est = Math.max(0, last.qty + since - (avg || 0) * ((now() - last.counted_at) / 864e5));
    }
    const p = pend[it.id] || 0;
    // Habit: how often and how much this item is usually bought (learned from the last 4 months of orders).
    const hs = habits.filter((x) => x.item_id === it.id);
    let usual = null;
    if (hs.length >= 3) {
      const gaps = []; for (let i = 1; i < hs.length; i++) gaps.push((hs[i].at - hs[i - 1].at) / 864e5);
      const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
      const every = Math.max(0.5, med(gaps.filter((g) => g > 0.25)) || med(gaps));
      usual = { every_days: round(every), qty: med(hs.map((x) => x.qty)), last: hs[hs.length - 1].at, times: hs.length };
    }
    const daysLeft = est != null && avg > 0 ? est / avg : null;
    let suggest = 0, why = '';
    if (est != null && it.par > 0 && est + p < it.par) { suggest = it.par * 1.5 - est - p; why = 'below par level'; }
    if (daysLeft != null && (est + p) / avg < 3) { const s = avg * 7 - est - p; if (s > suggest) { suggest = s; why = 'about ' + Math.max(0, daysLeft).toFixed(1) + ' days left'; } }
    if (!suggest && usual && !p && est == null && now() - usual.last >= usual.every_days * 0.9 * 864e5) {
      suggest = usual.qty; why = 'usually bought every ' + usual.every_days + ' day(s), last ' + Math.round((now() - usual.last) / 864e5) + ' days ago';
    }
    stock.push({ usual,
      item_id: it.id, name: it.name, unit: it.unit, category: it.category,
      last_count: last ? last.qty : null, last_count_at: last ? last.counted_at : null,
      est_on_hand: est == null ? null : round(est), avg_daily_use: avg == null ? null : round(avg),
      days_left: daysLeft == null ? null : round(daysLeft), pending: p, par: it.par || 0,
      suggest_qty: suggest > 0 ? Math.ceil(suggest * 2) / 2 : 0, why,
      spend: round2(byItem[it.id] || 0), daily_cost: avg != null && it.last_price != null ? round2(avg * it.last_price) : null,
    });
  }
  // Short deliveries / purchases: got clearly less than was asked for.
  const shorts = (await env.DB.prepare("SELECT o.id, o.item_id, o.qty, o.received_qty, o.received_at, o.received_by, i.name, i.unit, i.last_price FROM orders o JOIN items i ON i.id=o.item_id WHERE o.status='received' AND o.received_at > ? AND o.received_at <= ? AND o.received_qty < o.qty * 0.9").bind(from, to).all()).results;
  for (const o of shorts) alerts.push({ type: 'short', item_id: o.item_id, name: o.name, unit: o.unit, at: o.received_at, counted_by: o.received_by,
    text: `Asked for ${o.qty} ${o.unit}, only ${o.received_qty} received. Check the bill / supplier.` });
  alerts.sort((a, b) => b.at - a.at);
  const sortObj = (o) => Object.entries(o).map(([k, v]) => ({ name: k, total: round2(v) })).sort((a, b) => b.total - a.total);
  return {
    barTotal: round2(byCat.Bar || 0), kitchenTotal: round2(total - (byCat.Bar || 0)),
    days: round(days), label, total: round2(total), unpriced, waste, wasteTotal: round2(waste.reduce((s, w) => s + w.cost, 0)),
    byCategory: sortObj(byCat), bySupplier: sortObj(bySup),
    byItem: Object.entries(byItem).map(([id, v]) => ({ item_id: Number(id), name: (items.results.find((i) => i.id === Number(id)) || {}).name, total: round2(v) })).sort((a, b) => b.total - a.total),
    byWeek: Object.entries(byWeek).sort().map(([k, v]) => ({ week: k, total: round2(v) })),
    stock,
    suggestions: stock.filter((s) => s.suggest_qty > 0),
    alerts: mgr ? alerts : [],
    alertCount: alerts.filter((a) => a.type !== 'short').length,
  };
}
const round = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
function weekStart(ms) { const d = new Date(ms - 5 * 36e5); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day); return d.toISOString().slice(0, 10); }

async function history(env, itemId) {
  if (!itemId) throw httpErr(400, 'Item missing.');
  const [orders, counts] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM orders WHERE item_id=? ORDER BY created_at DESC LIMIT 60').bind(itemId),
    env.DB.prepare('SELECT * FROM counts WHERE item_id=? ORDER BY counted_at DESC LIMIT 60').bind(itemId),
  ]);
  return { orders: orders.results, counts: counts.results };
}

async function csvExport(env, cors, days) {
  const from = now() - Math.min(Math.max(days, 1), 3660) * 864e5;
  const rows = (await env.DB.prepare(`SELECT o.*, i.name item, i.category, i.unit, s.name supplier, u1.name requested_by_name, u2.name received_by_name
    FROM orders o LEFT JOIN items i ON i.id=o.item_id LEFT JOIN suppliers s ON s.id=COALESCE(o.supplier_id,i.supplier_id)
    LEFT JOIN users u1 ON u1.id=o.created_by LEFT JOIN users u2 ON u2.id=o.received_by WHERE o.created_at > ? ORDER BY o.created_at`).bind(from).all()).results;
  const d = (ms) => ms ? new Date(ms - 5 * 36e5).toISOString().slice(0, 16).replace('T', ' ') : '';
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s; };
  const head = ['Requested', 'Item', 'Category', 'Unit', 'Qty asked', 'Status', 'Requested by', 'Supplier', 'Ordered', 'Received', 'Qty received', 'Unit price', 'Line total', 'Received by', 'Note'];
  const lines = rows.map((r) => [d(r.created_at), r.item, r.category, r.unit, r.qty, r.status, r.requested_by_name, r.supplier, d(r.ordered_at), d(r.received_at), r.received_qty, r.unit_price, r.unit_price != null && r.received_qty != null ? round2(r.unit_price * r.received_qty) : '', r.received_by_name, r.note].map(esc).join(','));
  return new Response('\ufeff' + [head.join(','), ...lines].join('\r\n'), { headers: { ...cors, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="videsi-kitchen-orders.csv"' } });
}

// ---------- Settings ----------
async function saveUser(env, me, b) {
  const name = txt(b.name, 40);
  const role = ROLES.includes(b.role) ? b.role : 'cook';
  const pin = b.pin == null ? '' : String(b.pin).trim();
  if (pin && !/^\d{4,8}$/.test(pin)) throw httpErr(400, 'PIN must be 4 to 8 digits.');
  if (pin && env.OWNER_PIN && pin === String(env.OWNER_PIN)) throw httpErr(400, 'Pick a different PIN.');
  const h = pin ? await pinHash(env, pin) : null;
  if (h) {
    const clash = await env.DB.prepare('SELECT id FROM users WHERE pin_hash=? AND id<>?').bind(h, Number(b.id) || 0).first();
    if (clash) throw httpErr(409, 'Someone already uses that PIN. Pick another.');
  }
  if (b.id) {
    const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(Number(b.id)).first();
    if (!u) throw httpErr(404, 'Not found.');
    if (u.pin_hash === 'owner') { await env.DB.prepare('UPDATE users SET name=?, phone=?, wa_key=COALESCE(?, wa_key) WHERE id=?').bind(name || u.name, phoneOf(b.phone), waKey(b.wa_key), u.id).run(); return { ok: true }; }
    await env.DB.prepare('UPDATE users SET name=?, role=?, active=?, pin_hash=COALESCE(?, pin_hash), phone=?, wa_key=COALESCE(?, wa_key) WHERE id=?').bind(name || u.name, role, b.active === false || b.active === 0 ? 0 : 1, h, phoneOf(b.phone), waKey(b.wa_key), u.id).run();
    if (b.active === false || b.active === 0 || h) await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run();
  } else {
    if (!name) throw httpErr(400, 'Name is needed.');
    if (!h && role !== 'cook') throw httpErr(400, 'The chef and managers need their own PIN.');
    await env.DB.prepare('INSERT INTO users (name, role, pin_hash, active, created_at, phone) VALUES (?,?,?,1,?,?)').bind(name, role, h, now(), phoneOf(b.phone)).run();
  }
  return { ok: true };
}

// One shared code for the kitchen tablet/phones. Whoever uses it picks their name for each order / count.
async function setKitchenCode(env, b) {
  const pin = String(b.pin || '').trim();
  if (!/^\d{4,8}$/.test(pin)) throw httpErr(400, 'Code must be 4 to 8 digits.');
  if (env.OWNER_PIN && pin === String(env.OWNER_PIN)) throw httpErr(400, 'Pick a different code from your own PIN.');
  const h = await pinHash(env, pin);
  const k = await env.DB.prepare('SELECT * FROM users WHERE shared=1').first();
  const clash = await env.DB.prepare('SELECT id FROM users WHERE pin_hash=? AND id<>?').bind(h, k ? k.id : 0).first();
  if (clash) throw httpErr(409, 'Someone already uses that as a PIN. Pick another.');
  if (k) { await env.DB.batch([env.DB.prepare('UPDATE users SET pin_hash=?, active=1 WHERE id=?').bind(h, k.id), env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(k.id)]); }
  else await env.DB.prepare("INSERT INTO users (name, role, pin_hash, active, created_at, shared) VALUES ('Kitchen (shared code)','cook',?,1,?,1)").bind(h, now()).run();
  return { ok: true };
}
// CallMeBot WhatsApp key (free, personal): digits only. "off" removes it.
function waKey(v) { const s = String(v == null ? '' : v).trim(); if (!s) return null; if (s.toLowerCase() === 'off') return ''; if (!/^\d{4,12}$/.test(s)) throw httpErr(400, 'The WhatsApp key is the number CallMeBot sent you (digits only).'); return s; }
function phoneOf(v) { const d = String(v || '').replace(/\D/g, ''); return d.length === 10 ? '1' + d : d.length === 11 && d[0] === '1' ? d : null; }

async function saveItem(env, b) {
  const name = txt(b.name, 60);
  const vals = [name, txt(b.category, 30) || 'Other', txt(b.unit, 20) || 'unit', Number(b.supplier_id) || null, num(b.par) >= 0 ? num(b.par) : 0, b.last_price === '' || b.last_price == null ? null : (num(b.last_price) >= 0 ? num(b.last_price) : null), b.active === false || b.active === 0 ? 0 : 1, num(b.shelf_days) > 0 ? num(b.shelf_days) : null];
  if (!name) throw httpErr(400, 'Item name is needed.');
  if (b.id) await env.DB.prepare("UPDATE items SET name=?, category=?, unit=?, supplier_id=?, par=?, last_price=?, active=?, shelf_days=?, source='ok' WHERE id=?").bind(...vals, Number(b.id)).run();
  else await env.DB.prepare('INSERT INTO items (name, category, unit, supplier_id, par, last_price, active, shelf_days) VALUES (?,?,?,?,?,?,?,?)').bind(...vals).run();
  return { ok: true };
}

// Anyone can add an item that isn't in the list yet; it's marked "new" so the chef/manager can check it later.
async function createItem(env, me, it, source) {
  const name = txt(it.name, 60);
  if (!name) return null;
  const same = await env.DB.prepare('SELECT id FROM items WHERE lower(name)=lower(?)').bind(name).first();
  if (same) return same.id;
  const cat = CATS.includes(it.category) ? it.category : 'Other';
  const shelf = num(it.shelf_days) > 0 ? num(it.shelf_days) : null;
  const res = await env.DB.prepare('INSERT INTO items (name, category, unit, par, active, shelf_days, source, created_by, created_at) VALUES (?,?,?,0,1,?,?,?,?)')
    .bind(name, cat, txt(it.unit, 20) || 'unit', shelf, source, me.actor || me.id, now()).run();
  return res.meta.last_row_id;
}
async function quickItem(env, me, b) {
  if ((await env.DB.prepare('SELECT COUNT(*) n FROM items WHERE created_at > ?').bind(now() - 864e5).first()).n > 60) throw httpErr(429, 'Too many new items today.');
  const id = await createItem(env, me, b, RANK[me.role] >= RANK.chef ? 'ok' : 'cook');
  if (!id) throw httpErr(400, 'Item name is needed.');
  return { ok: true, id };
}

async function saveSupplier(env, b) {
  const name = txt(b.name, 60);
  if (!name) throw httpErr(400, 'Supplier name is needed.');
  const vals = [name, txt(b.phone, 30) || null, txt(b.email, 80) || null, txt(b.notes, 200) || null, b.active === false || b.active === 0 ? 0 : 1];
  if (b.id) await env.DB.prepare('UPDATE suppliers SET name=?, phone=?, email=?, notes=?, active=? WHERE id=?').bind(...vals, Number(b.id)).run();
  else await env.DB.prepare('INSERT INTO suppliers (name, phone, email, notes, active) VALUES (?,?,?,?,?)').bind(...vals).run();
  return { ok: true };
}

async function loadStarter(env) {
  const n = (await env.DB.prepare('SELECT COUNT(*) n FROM items').first()).n;
  if (n > 0) throw httpErr(409, 'You already have items. The starter list is only for an empty list.');
  const stmts = [];
  for (const [cat, unit, names] of STARTER) for (const nm of names) {
    const u = /\((L|bunch|tray|can|box|jug|case)\)/.exec(nm);
    stmts.push(env.DB.prepare('INSERT INTO items (name, category, unit, par, active, shelf_days) VALUES (?,?,?,0,1,?)').bind(nm, cat, u ? u[1] : unit, nm in SHELF_ITEM ? SHELF_ITEM[nm] : SHELF[cat] ?? null));
  }
  await env.DB.batch(stmts);
  return { ok: true, added: stmts.length };
}

// ---------- AI ----------
async function claude(env, system, user, maxTokens) {
  if (!env.ANTHROPIC_API_KEY) throw httpErr(503, 'AI is not set up yet (ANTHROPIC_API_KEY).');
  const day = 'ai:' + new Date().toISOString().slice(0, 10);
  if (!(await throttle(env, day, Number(env.AI_DAILY_CAP || 200), 864e5))) throw httpErr(429, 'AI daily limit reached. Try tomorrow.');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, temperature: 0, system, messages: [{ role: 'user', content: user }] }),
  });
  const j = await r.json().catch(() => ({}));
  const out = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  if (!r.ok || !out) throw httpErr(502, 'AI is unavailable right now.');
  return out;
}

async function aiParse(env, me, b) {
  const text = txt(b.text, 600);
  if (!text) throw httpErr(400, 'Type what you need first.');
  const items = (await env.DB.prepare('SELECT id, name, unit FROM items WHERE active=1').all()).results;
  const catalog = items.map((i) => `${i.id}|${i.name}|${i.unit}`).join('\n');
  const system = `You turn a restaurant cook's supply request into order lines. The cook may write in English, Hindi, Gujarati or a mix, in any script (e.g. "pyaz 2 bori", "dungri 10 kg", "paneer 5 kilo, 2 dabba cream").
Match each thing to ONE item from the catalog (id|name|unit). Convert the quantity into the catalog unit when it is clear (e.g. 500 g -> 0.5 kg); otherwise keep the number and add the cook's unit in the note.
If something is clearly a kitchen supply but NOT in the catalog (the catalog may even be empty), put it in "new" as a new item:
  name = clear English name a Canadian supplier would understand, with the cook's Hindi/Gujarati word in brackets if they used one (e.g. "Onion (pyaz)"),
  category = one of: ${CATS.join(', ')}, unit = the natural buying unit (kg, L, bunch, case, bag, box, tray, can, bottle, unit),
  shelf_days = typical days it stays good in a restaurant kitchen after buying (null for packaging, cleaning and long-life dry goods), plus qty and note.
Do not put the same thing in both "lines" and "new". If you can't tell what something is, put the cook's words in "unknown".
Reply with JSON only, no other text: {"lines":[{"item_id":number,"qty":number,"note":""}],"new":[{"name":"","category":"","unit":"","shelf_days":number|null,"qty":number,"note":""}],"unknown":["..."]}`;
  const out = await claude(env, system, `Catalog:\n${catalog}\n\nCook wrote: ${text}`, 600);
  let parsed;
  try { parsed = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)); } catch { throw httpErr(502, 'AI did not understand. Try simpler words.'); }
  const ids = new Set(items.map((i) => i.id));
  const lines = (parsed.lines || []).filter((l) => ids.has(Number(l.item_id)) && num(l.qty) > 0).map((l) => ({ item_id: Number(l.item_id), qty: num(l.qty), note: txt(l.note, 140) }));
  const created = [];
  for (const n of (parsed.new || []).slice(0, 15)) {
    const id = await createItem(env, me, n, 'ai');
    if (!id) continue;
    created.push(txt(n.name, 60));
    if (num(n.qty) > 0) lines.push({ item_id: id, qty: num(n.qty), note: txt(n.note, 140) });
  }
  return { lines, created, unknown: (parsed.unknown || []).map((u) => txt(u, 60)).filter(Boolean).slice(0, 10) };
}

async function aiAsk(env, me, b) {
  const q = txt(b.question, 300);
  if (!q) throw httpErr(400, 'Ask a question first.');
  const mgr = RANK[me.role] >= RANK.manager;
  const r = await report(env, 30, null, mgr);
  const open = (await env.DB.prepare("SELECT i.name, o.qty, i.unit, o.status, o.created_at FROM orders o JOIN items i ON i.id=o.item_id WHERE o.status IN ('requested','approved','ordered') ORDER BY o.created_at DESC LIMIT 60").all()).results;
  const fmt = (ms) => ms ? new Date(ms - 5 * 36e5).toISOString().slice(0, 10) : 'never';
  const facts = [
    `Today: ${fmt(now())}. Spend last 30 days: $${r.total} (${r.unpriced} deliveries had no price entered).`,
    'Spend by category: ' + r.byCategory.map((c) => `${c.name} $${c.total}`).join(', '),
    'Spend by supplier: ' + r.bySupplier.map((c) => `${c.name} $${c.total}`).join(', '),
    'Top items by spend: ' + r.byItem.slice(0, 15).map((c) => `${c.name} $${c.total}`).join(', '),
    'Weekly spend: ' + r.byWeek.map((w) => `${w.week} $${w.total}`).join(', '),
    'Stock (item | est on hand | avg use/day | days left | pending | par | last counted):',
    ...r.stock.filter((s) => s.last_count != null || s.pending || s.spend).map((s) => `${s.name} | ${s.est_on_hand ?? '?'} ${s.unit} | ${s.avg_daily_use ?? '?'} | ${s.days_left ?? '?'} | ${s.pending} | ${s.par} | ${fmt(s.last_count_at)}`),
    `Thrown out (waste) last 30 days: $${r.wasteTotal} — ` + (r.waste.map((w) => `${w.name} ${w.qty} ${w.unit}`).join(', ') || 'none'),
    'Bought items due for a freshness check: ' + ((await env.DB.prepare("SELECT i.name, o.received_at FROM orders o JOIN items i ON i.id=o.item_id WHERE o.status='received' AND o.next_check_at IS NOT NULL AND o.next_check_at <= ? AND (o.fresh_status IS NULL OR o.fresh_status='good')").bind(now() + 864e5).all()).results.map((x) => `${x.name} (bought ${fmt(x.received_at)})`).join(', ') || 'none'),
    ...(mgr ? ['Missing-stock warnings (manager only): ' + (r.alerts.map((a) => `${a.name}: ${a.text} (${fmt(a.at)})`).join(' | ') || 'none')] : []),
    'Open requests: ' + (open.map((o) => `${o.name} ${o.qty} ${o.unit} (${o.status}, ${fmt(o.created_at)})`).join('; ') || 'none'),
  ].join('\n');
  const system = `You are the kitchen inventory assistant for Videsi Bar & Grill (Punjabi + Desi Chinese restaurant, Kitchener). You answer ${me.name} (${me.role}).
Use ONLY the facts given. If the facts do not contain the answer, say so plainly and say what to record (stock counts, prices) to get it. Never invent numbers.
Answer in the same language and style the person used (English, Hindi, Gujarati or a mix). Keep it short: a few lines or a short list. Money in CAD.`;
  return { answer: await claude(env, system, `Facts:\n${facts}\n\nQuestion: ${q}`, 500) };
}
