import fs from 'fs';
import * as cheerio from 'cheerio';

// Mappa delle pagine da monitorare
const TARGET_PAGES = {
  gardaland: 'https://www.tikez.it/ticket/gardaland/20190607160133-1-giorno-parco',
  caneva_movieland_2parchi: 'https://www.tikez.it/ticket/canevaworld/20190613144030-caneva-movieland-1-giorno-2-parchi',
  gardaland_legoland_sealife: 'https://www.tikez.it/ticket/20250529133105-legoland-gardaland/20250607111846-gardalandlegolandsea-life',
  movieland: 'https://www.tikez.it/ticket/movieland/20190612153253-la-citt-del-cinema',
  caneva_aquapark: 'https://www.tikez.it/ticket/canevaworld/20190612152132-acqua-park',
  gardaland_legoland: 'https://www.tikez.it/ticket/20250529133105-legoland-gardaland/20260701122234-gardaland-legoland'
};

// Nomi leggibili per il messaggio Telegram
const PAGE_LABELS = {
  gardaland: 'Gardaland 1 giorno',
  caneva_movieland_2parchi: 'Caneva + Movieland (2 parchi)',
  gardaland_legoland_sealife: 'Gardaland + Legoland + Sea Life',
  movieland: 'Movieland',
  caneva_aquapark: 'Caneva Aquapark',
  gardaland_legoland: 'Gardaland + Legoland'
};

// Sotto questa disponibilità il messaggio segnala "pochi posti"
const LOW_STOCK = 5;

const HISTORY_FILE = 'tikez-stock-history.json';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept-Language': 'it-IT,it;q=0.9'
};

async function fetchAndParsePage(categoryKey, url) {
  try {
    const response = await fetch(url, { headers: HEADERS });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const html = await response.text();
    const $ = cheerio.load(html);
    const tickets = {};

    $('img#plus').each((_, element) => {
      const imgPlus = $(element);
      const maxAttr = imgPlus.attr('max');
      const maxAvailable = maxAttr ? parseInt(maxAttr, 10) : 0;

      const row = imgPlus.closest('.row');
      const name = row.find('p.font-semi-bold').text().trim();

      const rawText = row.text();
      const priceMatch = rawText.match(/(\d+[\.,]\d{2})\s*€/);
      const price = priceMatch ? priceMatch[1] : 'N/D';

      if (name) {
        tickets[name] = {
          price: price,
          available: maxAvailable,
          soldToday: 0
        };
      }
    });

    return { categoryKey, tickets, error: null };
  } catch (error) {
    console.error(`⚠️ Errore su ${categoryKey} (${url}):`, error.message);
    return { categoryKey, tickets: {}, error: error.message };
  }
}

// ---------- Telegram ----------
// Restituisce true se tutto il messaggio è stato inviato
async function sendTelegram(text) {
  const token = process.env.TG_BOT_TOKEN, chat = process.env.TG_CHAT_ID;
  if (!token || !chat) { console.log('ℹ️ TG_BOT_TOKEN / TG_CHAT_ID non impostati: messaggio non inviato.\n' + text); return false; }
  let sent = true;
  // Telegram accetta al massimo 4096 caratteri per messaggio
  for (let i = 0; i < text.length; i += 3900) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: text.slice(i, i + 3900), disable_web_page_preview: true })
      });
      if (!r.ok) { sent = false; console.warn('⚠️ Telegram:', r.status, await r.text()); }
    } catch (e) {
      sent = false;
      console.warn('⚠️ Telegram non raggiungibile:', e.message);
    }
  }
  return sent;
}

const fmtDate = iso => iso.split('-').reverse().slice(0, 2).join('/');   // 2026-12-02 → 02/12

// Messaggio con vendite, ricariche e disponibilità (niente incassi: restano nella pagina admin)
function buildMessage(todayStr, lastDate, current, prevCategories, errors) {
  const lines = [];
  const gap = lastDate ? Math.round((Date.parse(todayStr) - Date.parse(lastDate)) / 86400000) : 0;
  lines.push(`🎟️ Tikez – ${fmtDate(todayStr)}`);
  if (!lastDate) lines.push('(prima lettura: vendite calcolate da domani)');
  else if (gap > 1) lines.push(`(vendite calcolate dall'ultima lettura del ${fmtDate(lastDate)})`);

  let totalSold = 0;
  const problems = [];

  for (const key of Object.keys(TARGET_PAGES)) {
    const label = PAGE_LABELS[key] || key;
    const tickets = current.categories[key] || {};
    const prevTickets = prevCategories?.[key] || {};
    const names = Object.keys(tickets);

    if (!names.length) {
      problems.push(errors[key]
        ? `❌ ${label}: pagina non letta (${errors[key]})`
        : `❌ ${label}: nessun biglietto letto (non in vendita o pagina cambiata)`);
      continue;
    }

    lines.push('', label);
    for (const name of names) {
      const t = tickets[name];
      const prevAvail = prevTickets[name]?.available;
      const parts = [];
      if (prevAvail === undefined) parts.push('nuovo');
      else if (t.available > prevAvail) parts.push(`ricaricati +${t.available - prevAvail}`);
      else parts.push(`venduti ${t.soldToday}`);
      parts.push(`disponibili ${t.available}`);
      let flag = '';
      if (t.available === 0) flag = ' ⛔ esaurito';
      else if (t.available <= LOW_STOCK) flag = ' ⚠️ pochi';
      lines.push(`  ${name}: ${parts.join(' · ')}${flag}`);
      totalSold += t.soldToday || 0;
    }
    // biglietti che c'erano all'ultima lettura e ora non compaiono più
    for (const gone of Object.keys(prevTickets).filter(n => !(n in tickets))) {
      lines.push(`  ${gone}: non più in pagina (prima ${prevTickets[gone].available})`);
    }
  }

  lines.push('', `Totale venduti: ${totalSold}`);
  if (problems.length) lines.push('', ...problems);
  return lines.join('\n');
}

async function scrapeAndCalculate() {
  const todayStr = new Date().toISOString().split('T')[0];
  const currentData = {
    date: todayStr,
    categories: {}
  };

  // Esegue tutte le richieste HTTP in parallelo
  const results = await Promise.all(
    Object.entries(TARGET_PAGES).map(([key, url]) => fetchAndParsePage(key, url))
  );

  let totalTicketsFound = 0;
  const errors = {};
  for (const { categoryKey, tickets, error } of results) {
    currentData.categories[categoryKey] = tickets;
    totalTicketsFound += Object.keys(tickets).length;
    if (error) errors[categoryKey] = error;
  }

  if (totalTicketsFound === 0) {
    console.error('❌ Nessun biglietto estratto da nessuna pagina!');
    const detail = Object.keys(TARGET_PAGES)
      .map(k => `• ${PAGE_LABELS[k] || k}: ${errors[k] ? 'errore ' + errors[k] : 'nessun biglietto'}`).join('\n');
    const sent = await sendTelegram(`🎟️ Tikez – ${fmtDate(todayStr)}\n❌ Nessun biglietto letto da nessuna pagina (biglietti non in vendita o pagine cambiate). Storico non aggiornato.\n\n${detail}`);
    // Avviso già arrivato su Telegram: niente errore in GitHub (evita la doppia notifica).
    // Se Telegram non funziona, l'errore resta, così ce ne si accorge comunque.
    process.exit(sent ? 0 : 1);
  }

  // Carica storico precedente
  let history = {};
  if (fs.existsSync(HISTORY_FILE)) {
    try {
      history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    } catch (e) {
      history = {};
    }
  }

  const dates = Object.keys(history).filter(d => d !== todayStr).sort();
  const lastDate = dates[dates.length - 1];
  const prevCategories = lastDate ? history[lastDate]?.categories : null;

  // Calcolo vendite giornaliere per ogni categoria e tipologia di biglietto
  if (prevCategories) {
    for (const [catKey, tickets] of Object.entries(currentData.categories)) {
      const prevTickets = prevCategories[catKey] || {};

      for (const [ticketName, data] of Object.entries(tickets)) {
        const prevAvailable = prevTickets[ticketName]?.available;

        if (prevAvailable !== undefined) {
          if (data.available < prevAvailable) {
            data.soldToday = prevAvailable - data.available;
          } else {
            data.soldToday = 0;
          }
        }
      }
    }
  }

  // Salvataggio
  history[todayStr] = currentData;
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));

  console.log(`✅ Scraping completato con successo per il ${todayStr}!`);
  console.dir(currentData.categories, { depth: null });

  // Messaggio Telegram del giorno
  await sendTelegram(buildMessage(todayStr, lastDate, currentData, prevCategories, errors));
}

scrapeAndCalculate();
