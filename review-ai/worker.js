// Videsi review helper (Cloudflare Worker)
// Turns what a guest TAPPED on feedback.html (+ their own optional words) into a short draft
// they can edit and post on Google themselves. It never posts anything and never invents details.
//
// Secrets / variables (Worker → Settings → Variables and Secrets):
//   ANTHROPIC_API_KEY  (Secret)  — from console.anthropic.com
//   SITE               (Text)    — https://videsibarandgrill.com
//   DAILY_CAP          (Text)    — optional, default 300 drafts per day
// KV binding: LIMITS (a KV namespace) — keeps the per-guest and daily limits

const MODEL = 'claude-haiku-5-5';
const DISHES = ['Matka Biryani', 'Paneer Angara', 'Butter Chicken', 'Manchurian', 'Challenger Thaal', 'Tandoori', 'Naan', 'Chaat', 'Lassi', 'Kadak Chai', 'Mocktails'];
const LIKES = ['Friendly staff', 'Quick service', 'Cozy atmosphere', 'Generous portions', 'Great value', 'Private room', 'Authentic taste'];

const SYSTEM = `You help a real guest of Videsi Bar & Grill (an Indian restaurant at 146 King St W, downtown Kitchener) put THEIR OWN experience into a short Google review draft. The guest will edit it and post it themselves.
Rules:
- Use ONLY the dishes, likes and notes the guest gave. Never add dishes, people, occasions, prices, staff names or facts they did not mention.
- First person, casual and natural, like a real diner typing on a phone. 2 to 4 short sentences, under 60 words.
- No star ratings, hashtags, emojis, exclamation-heavy hype or marketing words like "culinary journey" or "gem".
- If the guest's note mentions something that was not good, include it honestly and briefly.
- Vary sentence openings and wording; do not start with "I recently".
- Output only the review text, nothing else.`;

export default {
  async fetch(req, env, ctx) {
    const site = env.SITE || 'https://videsibarandgrill.com';
    const origin = req.headers.get('Origin') || '';
    const allowed = origin === site || origin === site.replace('https://', 'https://www.');
    const cors = { 'Access-Control-Allow-Origin': allowed ? origin : site, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    if (req.method !== 'POST' || url.pathname !== '/draft') return reply({ error: 'Not found' }, 404);
    if (!allowed) return reply({ error: 'Forbidden' }, 403);
    if (!env.ANTHROPIC_API_KEY) return reply({ error: 'Not set up' }, 503);

    let b;
    try { b = await req.json(); } catch { return reply({ error: 'Bad request' }, 400); }
    const dishes = (Array.isArray(b.dishes) ? b.dishes : []).filter((d) => DISHES.includes(d)).slice(0, 6);
    const likes = (Array.isArray(b.likes) ? b.likes : []).filter((l) => LIKES.includes(l)).slice(0, 7);
    const note = String(b.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!dishes.length && !likes.length && !note) return reply({ error: 'Tap something you enjoyed first' }, 400);

    // Limits: 5 drafts per guest per hour, DAILY_CAP drafts per day
    if (!env.LIMITS) return reply({ error: 'Not set up' }, 503);
    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const day = new Date().toISOString().slice(0, 10);
    const ipKey = `ip:${ip}:${new Date().toISOString().slice(0, 13)}`;
    const dayKey = `day:${day}`;
    const ipN = Number(await env.LIMITS.get(ipKey)) || 0, dayN = Number(await env.LIMITS.get(dayKey)) || 0;
    if (ipN >= 5) return reply({ error: 'Too many tries. Please write it in your own words.' }, 429);
    if (dayN >= Number(env.DAILY_CAP || 300)) return reply({ error: 'Busy right now. Please write it in your own words.' }, 429);
    ctx.waitUntil(Promise.all([env.LIMITS.put(ipKey, String(ipN + 1), { expirationTtl: 3700 }), env.LIMITS.put(dayKey, String(dayN + 1), { expirationTtl: 90000 })]));

    const user = `Dishes the guest had: ${dishes.join(', ') || '(none tapped)'}\nWhat they liked: ${likes.join(', ') || '(none tapped)'}\nTheir own words: ${note || '(none)'}`;
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 200, temperature: 1, system: SYSTEM, messages: [{ role: 'user', content: user }] }),
      });
      const j = await r.json();
      const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
      if (!r.ok || !text) return reply({ error: 'AI unavailable', detail: (j.error && (j.error.type + ': ' + j.error.message)) || null }, 502);
      return reply({ text });
    } catch {
      return reply({ error: 'AI unavailable' }, 502);
    }
  },
};

