// Stands in for the Python server on the demo site.
// It answers the same /api calls as backend/main.py, but keeps everything in this browser's
// localStorage. There are no real accounts: any username signs in and nothing leaves the device.
// RECEIPT_WORDS is written by build.mjs from backend/receipts.py, so the food list never drifts.
(() => {
  const KEY = 'fg-demo';
  const DEMO_CODE = 'DEMO23';
  const blank = () => ({ user: { username: 'guest', display_name: 'You' }, household: DEMO_CODE, state: null, version: 0 });
  let db = blank();
  try { db = { ...db, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) { /* start fresh */ }
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* private mode */ } };

  // Open the fridge straight away instead of asking visitors to register.
  try {
    if (!localStorage.getItem('fg-session') && !db.signedOut) localStorage.setItem('fg-session', 'demo');
  } catch (e) { /* the login screen still works */ }

  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const account = () => ({ user: db.user, household: { code: db.household, members: [{ ...db.user, you: true }] } });

  /* ---- receipt reader, ported from backend/receipts.py ---- */
  const R = RECEIPT_WORDS;
  const umlauts = (s) => s.toUpperCase().replace(/Ä/g, 'AE').replace(/Ö/g, 'OE').replace(/Ü/g, 'UE').replace(/ß/g, 'SS');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  const normalise = (line) => umlauts(line).replace(/[|_~^`´'"]/g, ' ').replace(/\s+/g, ' ').trim();
  const startsWord = (norm, key) => new RegExp(`(?:^|[\\s\\-/.,0-9])${esc(umlauts(key))}`).test(norm);
  const hasKeyword = (norm, keys) => keys.some((k) => startsWord(norm, k.trim()));
  const hasWord = (norm, words) => words.some((w) => new RegExp(`(?:^|[^A-Z])${esc(umlauts(w))}(?:[^A-Z]|$)`).test(norm));
  const matchFood = (text) => { const n = normalise(text); return R.foods.find((f) => f.keys.some((k) => startsWord(n, k))); };
  const PRICE = /(-?\d{1,4}[.,]\d{2})\s*(?:€|EUR)?\s*(?:[A-D]|\*|[A-D]\s*\*)?\s*$/;
  const MULTI = /^\s*(\d{1,2})\s*(?:STK|ST)?\.?\s*[xX×]\s*(\d{1,4}[.,]\d{2})/;
  const WEIGHT = /(\d{1,3}[.,]\d{1,3})\s*KG\s*[xX×*]\s*(\d{1,4}[.,]\d{2})\s*(?:€|EUR)?\s*\/\s*KG/i;
  const SIZE = /(\d+(?:[.,]\d+)?)\s*(KG|G|GR|ML|L|LTR|ST|STK|STUECK|STÜCK)\b/i;
  const num = (s) => parseFloat(s.replace(',', '.'));
  const two = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const plusDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  function purchaseDate(text, today) {
    for (const [, d, m, y] of text.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/g)) {
      const year = y.length === 2 ? +y + 2000 : +y;
      const found = new Date(year, +m - 1, +d);
      if (found.getMonth() !== +m - 1 || found.getDate() !== +d) continue;
      if (found >= plusDays(today, -14) && found <= today) return found;
    }
    return today;
  }
  function cleanName(raw) {
    const name = raw.replace(/^\s*\d{4,14}\s+/, '').replace(PRICE, '').replace(new RegExp(SIZE.source, 'gi'), '')
      .replace(/\d+[.,]?\d*\s*%/g, '')
      .replace(/\b(BIO|GUT&GUENSTIG|JA!|K-CLASSIC|REWE|ALDI|LIDL|EDEKA|NETTO|PENNY)\b/gi, '')
      .replace(/[^\p{L}\p{N}_&\- ]/gu, ' ').replace(/\s+/g, ' ').replace(/^[ -]+|[ -]+$/g, '');
    return name.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).slice(0, 40) || 'Unknown item';
  }
  function packSize(norm) {
    const m = norm.match(SIZE);
    if (!m) return [1, 'pcs'];
    const unit = { G: 'g', GR: 'g', KG: 'kg', ML: 'ml', L: 'L', LTR: 'L' }[m[2].toUpperCase()] || 'pcs';
    return [num(m[1]), unit];
  }
  function parseReceipt(text, now = new Date()) {
    const today = plusDays(now, 0);
    const bought = purchaseDate(text, today);
    const items = []; const skipped = [];
    for (const raw of text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 300)) {
      const norm = normalise(raw);
      if (hasWord(norm, R.end)) break;
      const weight = norm.match(WEIGHT); const multi = norm.match(MULTI);
      if ((weight || multi) && items.length && !matchFood(norm.replace(WEIGHT, '').replace(PRICE, ''))) {
        const last = items[items.length - 1];
        if (weight) { last.quantity = num(weight[1]); last.unit = 'kg'; } else { last.quantity = +multi[1]; last.unit = 'pcs'; }
        continue;
      }
      const priced = norm.match(PRICE);
      if (!priced) continue;
      const price = num(priced[1]);
      if (price <= 0 || hasKeyword(norm, R.skip) || hasWord(norm, R.skipWords)) { skipped.push(raw.trim()); continue; }
      const food = matchFood(norm.replace(PRICE, ''));
      const frozen = /(?:^|\s)(TK|TIEFK|FROZEN)/.test(norm);
      const drink = hasKeyword(norm, R.longLifeDrinks);
      const [quantity, unit] = packSize(norm);
      const days = food ? (frozen ? 90 : food.days) : (frozen || drink ? 180 : 5);
      items.push({
        name: !food ? cleanName(raw) : frozen && !food.name.startsWith('Frozen') ? `Frozen ${food.name.toLowerCase()}` : food.name,
        category: food ? food.category : drink ? 'Drinks' : 'Other',
        quantity, unit, shelf_days: days, expiry_date: iso(plusDays(bought, days)), price,
        confidence: food ? 'high' : 'low', suggested: !!food && (days <= 60 || frozen), frozen, line: raw.trim(),
      });
    }
    return { purchase_date: iso(bought), items, skipped };
  }

  /* ---- the /api routes the app calls ---- */
  function memberStats() {
    const board = { [db.user.display_name]: { name: db.user.display_name, rescued: 0, wasted: 0 } };
    for (const e of db.state?.log || []) {
      if (e.demo) continue;
      const name = String(e.by || 'Someone').trim().slice(0, 40) || 'Someone';
      board[name] ||= { name, rescued: 0, wasted: 0 };
      if (e.outcome === 'eaten') board[name].rescued += 1; else if (e.outcome === 'wasted') board[name].wasted += 1;
    }
    return Object.values(board).sort((a, b) => b.rescued - a.rescued || a.wasted - b.wasted);
  }
  function route(path, method, body, headers) {
    if (path === '/api/auth/login' || path === '/api/auth/register') {
      const username = String(body.username || '').trim().toLowerCase();
      if (path.endsWith('register') && String(body.password || '').length < 6) return reply({ detail: 'Use a password with at least 6 characters.' }, 400);
      db.user = { username, display_name: String(body.display_name || username).trim().slice(0, 40) };
      db.signedOut = false; store();
      return reply({ token: 'demo', ...account() });
    }
    if (path === '/api/auth/logout') { db.signedOut = true; store(); return reply({ ok: true }); }
    if (path === '/api/auth/me') return reply(account());
    if (path.startsWith('/api/households/')) return reply({ detail: 'Not found' }, 404);
    if (path.startsWith('/api/household')) return reply({ detail: 'Sharing a fridge needs the real server, so it is switched off in this demo.' }, 400);
    if (path === '/api/stats/members') return reply(memberStats());
    if (path === '/api/receipts/parse') {
      const text = String(body.text || '');
      return text.trim() ? reply(parseReceipt(text)) : reply({ detail: 'No text' }, 400);
    }
    if (path === '/api/state' && method === 'GET') return reply({ state: db.state, version: db.version, updated_at: null, updated_by: null });
    if (path === '/api/state' && method === 'PUT') {
      const base = headers['X-Base-Version'];
      if (base !== undefined && +base !== db.version) return reply({ detail: 'Changed in another tab', version: db.version }, 409);
      db.state = body; db.version += 1; store();
      return reply({ ok: true, version: db.version });
    }
    if (path === '/api/state' && method === 'DELETE') { db.state = null; db.version += 1; store(); return reply({ ok: true }); }
    return reply({ detail: 'Not found' }, 404);
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, options = {}) => {
    if (typeof url !== 'string' || !url.startsWith('/api/')) return realFetch(url, options);
    return route(url, options.method || 'GET', options.body ? JSON.parse(options.body) : {}, options.headers || {});
  };
  window.fridgeDemo = { parseReceipt };
})();
