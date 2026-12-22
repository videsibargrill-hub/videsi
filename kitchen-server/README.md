# Videsi Kitchen — supplies & inventory app

`https://videsibarandgrill.com/kitchen.html`.
- **Kitchen:** one shared **kitchen code** for the tablet/phones. When someone orders, counts or receives, they **tap their name**
  (Mr Akash, Mr Ali, Mr Prem, Mr Sucha, Mr Kush), so every line shows who did it.
- **Mr Akash and Mr Kush** also have a **personal PIN** for buying (✓ Bought with price), costs and settings.

After a cook sends a request, the app offers one-tap **WhatsApp** or **Text** buttons to Akash and Kush
(whoever is going shopping), with the list already written. They use the phone's own apps, so they're free and need no setup.

**Who does what**
- **Cooks (Mr Ali, Mr Prem, Mr Sucha):** add what the kitchen needs (tap items, or type it in any words with ✨ AI),
  do the daily stock count, tap **Delivery arrived** when a supplier delivers, and answer the freshness reminders.
- **Executive chef (Mr Akash):** sees the live **Shopping list**. New requests show up while he is at the store. He taps
  **✓ Bought** on each item with the qty and price, or **Ordered for delivery** when he texts a supplier. He also edits items and suppliers.
- **Manager (Mr Kush, GM):** everything above, plus the team and PINs, month-end costing, and the **🚨 Missing stock watch**.
  Only managers see that.

**No item list to type**
The app builds the kitchen's item list by itself. When a cook types an order ("pyaz 20 kg, methi 3 bunch"),
the AI matches known items and **adds new ones automatically** with a unit, category and shelf life. Without AI, cooks search
and tap **➕ Add as new item**. New items appear under **🆕 Learned automatically** in Items & team, so Akash/Kush can check them once.
After a few weeks it learns each item's **usual order** (how often and how much) and puts it under **✨ Suggested to order**
when it's due. The regular order list makes itself.

**What it tracks automatically**
- Who asked for what, when it was last bought, from where, and at what price.
- Daily use per item (from stock counts + purchases), days of stock left, and "running low" suggestions.
- **Freshness:** every item has a shelf life ("keeps N days"). One day before it runs out, cooks get a
  **🧊 Check if still good** card: *Still good* (asks again tomorrow), *All used*, or *Thrown out* (costed as waste).
- **Month-end costing:** spend by category, supplier, item and week, plus waste. **Download** gives every order as an Excel/CSV file.
- **Missing stock watch (GM only):** when a count shows much more gone than the item's normal daily use, or a count
  goes *up* with no purchase entered, or a delivery came in short. A warning means *look into it*. It can also be a
  catering order, a busy day, or a purchase/count that wasn't entered. It gets reliable after about a week of daily counts.
- **AI** (Claude Haiku, about $0.001 per use, capped at 200 uses/day): quick order in English/Hindi/Gujarati, and
  "Ask the kitchen assistant" (e.g. *what should we order today?*, *paneer ka kharcha is mahine?*).

## Set up (one time, ~15 minutes, Cloudflare free plan)
1. Cloudflare → **Storage & Databases → D1** → **Create database** → name `videsi-kitchen`. (Tables are created automatically.)
2. **Workers & Pages → Create → Worker** → name it **`videsi-kitchen`** → Deploy → **Edit code** → paste `worker.js` → **Deploy**.
   Its address will be `https://videsi-kitchen.videsibargrill.workers.dev` (already set in `kitchen.html`).
3. Worker → **Settings → Bindings → Add → D1 database**: variable name `DB`, database `videsi-kitchen`.
4. Worker → **Settings → Variables and Secrets** → Add:
   - `OWNER_PIN`: type **Secret**, your own GM PIN (4–8 digits). Different from the cooks' PINs.
   - `PIN_SALT`: type **Secret**, any long random text (e.g. 30 random letters). Set it once and **never change it**.
   - `SITE`: `https://videsibarandgrill.com`
   - `ANTHROPIC_API_KEY`: type **Secret**, optional. The same kind of key as `videsi-review` (you can reuse it). Without it, the AI buttons are hidden.
5. Open `https://videsibarandgrill.com/kitchen.html` → log in with `OWNER_PIN`:
   - **Items & team → Edit** (your own row): name "Mr Kush (GM)", mobile 519-221-7262.
   - **🔑 Kitchen code** → set the code the kitchen will use (must be different from your own PIN).
   - **+ Add person**: Mr Akash → *Executive chef*, mobile 709-341-7937, with his own personal PIN.
     Mr Ali, Mr Prem, Mr Sucha → *Cook*, name only (no PIN needed).
   - Optional: **Load starter list** (~80 common items). Otherwise just start ordering and the list builds itself.
6. On the kitchen tablet/phones: open the page → Chrome ⋮ → **Add to Home screen**.

## Daily routine (2 minutes)
- Morning: one cook does **Stock count** for the key items (meat, paneer, dairy, onion, tomato, oil, rice).
- During the day: anyone adds what's needed → Akash buys → **✓ Bought** with the price.
- Answer any **🧊 Check if still good** cards.

Never put the PINs, the kitchen code or the API key in the website files.
