// Controllo novità su merlinaktionen.de (promozioni Merlin con codici sconto: Lidl, POPP, McDonald's, KiK…)
// con avviso su Telegram. Legge la sitemap (niente browser), confronta pagine e date con l'ultima
// lettura salvata e manda un messaggio quando compare, cambia o sparisce una pagina.
// Per le pagine promo nuove o modificate legge anche titolo e offerta (h1/h2) e segnala se cita Gardaland.
// Se il sito non si legge (bloccato, errore, formato cambiato) avvisa una volta sola, e di nuovo quando torna leggibile.
// Stato salvato in merlinaktionen-watch.json nella radice del repository.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const STATE_FILE = path.join(ROOT, 'merlinaktionen-watch.json');

const SITE = 'https://www.merlinaktionen.de';
const SITEMAP = `${SITE}/de-de/sitemap.xml`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
// Pagine tecniche da non segnalare
const SKIP = ['/suche/', '/newsletter/', '/rechtliches/impressum', '/rechtliches/imprint', '/rechtliches/afdruk', '/rechtliches/cookies'];
// Oltre questo numero di modifiche nello stesso giro (aggiornamento in blocco del sito) si manda solo il conteggio
const MAX_CHANGED_DETAIL = 10;
const RETRY_MS = 15000;

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const short = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const rel = u => u.replace(SITE, '') || '/';
const isAgb = u => u.includes('/rechtliches/agb/');
const day = d => (d ? d.slice(0, 10) : '?');

// Data e ora italiane, per i messaggi
const when = iso => (iso ? new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' }) : 'mai');

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'de-DE,de;q=0.9' }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} su ${url}`);
  return r.text();
}

function parseSitemap(xml) {
  const pages = {};
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = m[1].match(/<loc>\s*([^<]+?)\s*<\/loc>/)?.[1];
    const lastmod = m[1].match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/)?.[1] || '';
    if (loc && !SKIP.some(s => rel(loc).startsWith(s))) pages[loc] = lastmod;
  }
  return pages;
}

// Legge la sitemap con un secondo tentativo, così un intoppo momentaneo non genera avvisi
async function readSitemap() {
  for (let attempt = 1; ; attempt++) {
    try {
      const pages = parseSitemap(await get(SITEMAP));
      if (!Object.keys(pages).length) throw new Error('sitemap vuota, pagina di blocco o formato cambiato');
      return pages;
    } catch (e) {
      if (attempt === 2) throw e;
      console.warn(`⚠️ Sitemap: ${e.message} – riprovo`);
      await new Promise(r => setTimeout(r, RETRY_MS));
    }
  }
}

const clean = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

// Titolo e offerta di una pagina promo: primo h1 + primo h2, e se nomina Gardaland
async function readPromo(url) {
  try {
    const html = await get(url);
    const h1 = clean(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
    const h2 = clean(html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || '');
    const gardaland = /gardaland/i.test(html);
    return { h1, h2, gardaland };
  } catch (e) {
    console.warn(`⚠️ ${url}: ${e.message}`);
    return null;
  }
}

async function describe(url, lastmod, icon, label) {
  const lines = [`${icon} ${label}: ${rel(url)} (${day(lastmod)})`];
  if (!isAgb(url)) {
    const p = await readPromo(url);
    if (p?.h1) lines.push(`   ${short(p.h1, 120)}`);
    if (p?.h2 && p.h2 !== p.h1) lines.push(`   ${short(p.h2, 200)}`);
    if (p?.gardaland) lines.push('   🎢 Cita Gardaland');
  }
  lines.push(`   🔗 ${url}`);
  return lines.join('\n');
}

async function sendTelegram(text) {
  const token = process.env.TG_BOT_TOKEN, chat = process.env.TG_CHAT_ID;
  if (!token || !chat) { console.log('ℹ️ TG_BOT_TOKEN / TG_CHAT_ID non impostati: messaggio non inviato.\n' + text); return; }
  // Telegram accetta al massimo 4096 caratteri per messaggio
  for (let i = 0; i < text.length; i += 3900) {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: text.slice(i, i + 3900), disable_web_page_preview: true })
    });
    // Se l'invio fallisce l'esecuzione diventa rossa e lo stato non si salva: al giro dopo l'avviso riparte
    if (!r.ok) throw new Error(`Telegram ${r.status}: ${await r.text()}`);
  }
}

async function run() {
  const prev = readJson(STATE_FILE, null);

  const now = new Date().toISOString();
  const before = prev?.health;
  const lastOk = before?.lastOk || (prev?.pages ? prev.checkedAt : null);
  let pages;
  try {
    pages = await readSitemap();
  } catch (e) {
    // Si tiene lo stato precedente (nessuna falsa novità) e si avvisa solo la prima volta
    const error = short(e.message, 200);
    console.warn(`🚫 Sitemap non leggibile: ${error}. Stato precedente mantenuto.`);
    if (!before?.error) await sendTelegram(`🔧 Merlin Aktionen\n\n🚫 Sito non leggibile\n   Motivo: ${error}\n   Ultima lettura riuscita: ${when(lastOk)}\n🔗 ${SITEMAP}`);
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...prev, checkedAt: now, health: { lastOk, error, since: before?.since || now } }, null, 2));
    return;
  }
  console.log(`✅ Sitemap: ${Object.keys(pages).length} pagine`);

  const state = { checkedAt: now, sitemap: SITEMAP, health: { lastOk: now }, pages };
  if (before?.error) await sendTelegram(`🔧 Merlin Aktionen\n\n✅ Sito di nuovo leggibile (era fermo dal ${when(before.since)})`);

  if (!prev?.pages) {
    const promo = Object.keys(pages).filter(u => !isAgb(u) && !u.includes('/rechtliches/')).length;
    await sendTelegram(`👀 Controllo merlinaktionen.de attivo.\nPagine promo lette: ${promo}.\nTi scrivo quando compare, cambia o sparisce una promozione.\n🔗 ${SITE}`);
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    return;
  }

  const old = prev.pages || {};
  const added = Object.keys(pages).filter(u => !(u in old));
  const removed = Object.keys(old).filter(u => !(u in pages));
  const changed = Object.keys(pages).filter(u => u in old && old[u] !== pages[u]);

  if (!added.length && !removed.length && !changed.length) {
    console.log('Nessuna novità.');
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    return;
  }

  // Prima le pagine promo, poi le condizioni (AGB)
  const order = (a, b) => isAgb(a) - isAgb(b);
  const blocks = [];
  for (const u of added.sort(order)) {
    blocks.push(await describe(u, pages[u], isAgb(u) ? '📜' : '🆕', isAgb(u) ? 'Nuove condizioni' : 'NUOVA promo'));
  }
  if (changed.length > MAX_CHANGED_DETAIL) {
    blocks.push(`✏️ ${changed.length} pagine aggiornate insieme (probabile aggiornamento del sito), tra cui:\n` +
      changed.sort(order).slice(0, MAX_CHANGED_DETAIL).map(u => `   ${rel(u)}`).join('\n'));
  } else {
    for (const u of changed.sort(order)) {
      blocks.push(await describe(u, pages[u], isAgb(u) ? '📜' : '✏️', isAgb(u) ? 'Condizioni aggiornate' : 'Promo aggiornata'));
    }
  }
  removed.sort(order).forEach(u => blocks.push(`➖ Tolta: ${rel(u)}`));

  await sendTelegram(`🇩🇪 Merlin Aktionen – novità\n\n${blocks.join('\n\n')}`);
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

run().catch(e => { console.error(e); process.exit(1); });
