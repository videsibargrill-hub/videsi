# Videsi AI review helper

Small Cloudflare Worker (free plan) behind the **✨ Write it with AI** button on `feedback.html`.
The guest taps what they ate and liked (and can add a few words); Claude writes a short draft from ONLY that;
the guest edits it, copies it and posts it on Google themselves. Until this worker is set up, the button
quietly falls back to the built-in (non-AI) draft, so nothing breaks.

Cost: Claude Haiku, about $0.001 per draft. Limits built in: 5 drafts per guest per hour, 300 per day (change with `DAILY_CAP`).

## Set up (one time, ~10 minutes)
1. **console.anthropic.com** → sign up → **Billing**: add a card and a small credit (e.g. $5).
   Optional but smart: **Limits** → set a monthly spend limit (e.g. $10).
2. **API Keys** → **Create Key** → name it `videsi-review` → copy it. Do NOT paste it in chat, email or the website files.
3. Cloudflare → **Workers & Pages → KV** → Create namespace `videsi-review-limits`.
4. Cloudflare → **Workers & Pages → Create → Worker** → name it **`videsi-review`** → Deploy → **Edit code** → paste `worker.js` → **Deploy**.
   Its address will be `https://videsi-review.videsibargrill.workers.dev` (already set in `feedback.html`).
5. Worker → **Settings → Bindings → Add → KV namespace**: variable name `LIMITS`, namespace `videsi-review-limits`.
6. Worker → **Settings → Variables and Secrets** → Add:
   - `ANTHROPIC_API_KEY` — type **Secret** — paste the key from step 2
   - `SITE` — `https://videsibarandgrill.com`
7. Open `https://videsibarandgrill.com/feedback.html` → Loved it → Need help writing it? → tap a dish → **✨ Write it with AI**.

## Rules it follows
- Uses only what the guest tapped or typed; never invents dishes, occasions or facts; no star ratings.
- The guest always edits and posts the review themselves. Nothing is posted automatically.
