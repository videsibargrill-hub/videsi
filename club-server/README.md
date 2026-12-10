# Videsi Family sign-up server (10% one-time codes)

Small Cloudflare Worker (free plan) that powers `signup.html` (customers) and `redeem.html` (staff).
Each phone number / email gets ONE code (like `VID-7K3QM`). Staff check the code, give 10% on Clover, and mark it used.

## Set up (one time, ~10 minutes)
1. Cloudflare → **Workers & Pages → KV** → Create namespace `videsi-club`.
2. **Workers & Pages → Create → Worker** → name it `videsi-club` → Deploy → **Edit code** → paste `worker.js` → Deploy.
   Its address will be `https://videsi-club.videsibargrill.workers.dev` (already set in `signup.html` and `redeem.html`).
3. Worker → **Settings → Bindings → Add → KV namespace**: variable name `CLUB`, namespace `videsi-club`.
4. Worker → **Settings → Variables and Secrets**:
   - `STAFF_PIN` (type **Secret**) = a PIN only staff know
   - `SITE` = `https://videsibarandgrill.com`
   - `OFFER_DAYS` = `60`
   - `MERCHANT_ID` = `GVS3J6RNJM581`
   - `CLOVER_REST_TOKEN` (type **Secret**, optional) = Clover Dashboard → Account & Setup → API Tokens → new token with
     **Customers: Read + Write** and **Orders: Read + Write**. With it, every sign-up is added to Clover → Customers
     (note `Videsi 10% code VID-XXXXX – NOT USED`), and on `redeem.html` staff tap the customer's open bill to put the
     10% discount straight on it in Clover; the code and the Clover note change to USED.
5. Clover Dashboard → **Inventory → Discounts → Add**: name `Signup 10%`, percentage 10%.

## Daily use
- Poster QR / links → `https://videsibarandgrill.com/signup.html?src=poster` (the `src` shows where people came from in the list).
- Staff → `https://videsibarandgrill.com/redeem.html` → PIN → type code → **VALID** → add `Signup 10%` on Clover → **Mark as USED**.
- Customer list → `redeem.html` → **Download customer list** (opens in Excel / Google Sheets).

Only message people who ticked the consent box (all sign-ups do). Honour "unsubscribe" replies.
Never put the PIN in the website files.
