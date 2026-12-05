// Spettacoli di oggi a Gardaland -> gardaland-shows-today.json
//
// Legge la pagina degli show di gardaland.it e le schede di dettaglio di ogni spettacolo
// (durata, orari, luogo e le note con l'asterisco, es. "*Orario non disponibile nei giorni 5/6/7/8 dicembre").
// Applica le note alla data di OGGI (ora italiana) e scrive solo gli orari di oggi.
// Lo usa gardaparks.it/gardaland-programma.html: per oggi vince su quanto inserito in admin-gardaland-shows.
// Se qualcosa va storto il file NON viene sovrascritto (resta quello del giorno prima e il sito torna agli orari dell'admin).
//
// Uso: node scrape-gardaland-shows.mjs            (scrive il file)
//      node scrape-gardaland-shows.mjs --test     (prova il riconoscimento delle note, senza browser)

import fs from 'fs';

const LIST_URL = 'https://www.gardaland.it/esplora-gardaland/gardaland-park/show/';
const OUTPUT_FILE = 'gardaland-shows-today.json';
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const pad = n => String(n).padStart(2, '0');

// oggi in Italia: { y, m (1-12), d, iso }
export function todayRome(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, iso: `${p.year}-${p.month}-${p.day}` };
}

// anno più vicino a oggi per un giorno/mese senza anno (dicembre visto a gennaio = anno prima, ecc.)
function isoNear(day, month, today) {
  let y = today.y;
  if (month - today.m > 6) y--;
  else if (today.m - month > 6) y++;
  return `${y}-${pad(month)}-${pad(day)}`;
}

// tutte le date citate in una nota: "5/6/7/8 dicembre", "24 e 25 dicembre", "dal 26 al 30 dicembre", "31 dicembre e 1 gennaio"
export function datesIn(text, today) {
  const out = new Set();
  const s = String(text).toLowerCase();
  const re = new RegExp(`(?:dal\\s+(\\d{1,2})\\s*(${MONTHS.join('|')})?\\s+al\\s+(\\d{1,2}))|((?:\\d{1,2}\\s*(?:[\\/,;-]|\\se\\s|\\s)\\s*)*\\d{1,2})`, 'g');
  const monthRe = new RegExp(`^\\s*(${MONTHS.join('|')})`);
  let m;
  while ((m = re.exec(s))) {
    const after = s.slice(re.lastIndex);
    let mm = after.match(monthRe);
    if (m[1]) {                                   // intervallo "dal X (mese) al Y mese"
      if (!mm) continue;
      const mEnd = MONTHS.indexOf(mm[1]) + 1, mStart = m[2] ? MONTHS.indexOf(m[2]) + 1 : mEnd;
      const a = new Date(isoNear(+m[1], mStart, today) + 'T12:00:00Z'), b = new Date(isoNear(+m[3], mEnd, today) + 'T12:00:00Z');
      for (let d = a; d <= b; d = new Date(d.getTime() + 86400000)) out.add(d.toISOString().slice(0, 10));
      continue;
    }
    if (!mm) continue;                            // numeri non seguiti da un mese (es. orari): ignorati
    const month = MONTHS.indexOf(mm[1]) + 1;
    for (const d of m[4].match(/\d{1,2}/g)) if (+d >= 1 && +d <= 31) out.add(isoNear(+d, month, today));
  }
  return [...out].sort();
}

// "14:30, 16:30*" + note -> orari validi oggi
export function timesToday(timesLine, notes, today) {
  const out = [], skipped = [];
  for (const m of String(timesLine).matchAll(/(\d{1,2})[:.](\d{2})\s*(\**)/g)) {
    const time = pad(+m[1]) + ':' + m[2], stars = m[3].length;
    if (!stars) { out.push(time); continue; }
    const note = notes.find(n => (n.match(/^\*+/) || [''])[0].length === stars);
    if (!note) { out.push(time); continue; }        // asterisco senza nota: l'orario resta
    const dates = datesIn(note, today), low = note.toLowerCase();
    const here = dates.includes(today.iso);
    let ok = true;
    if (/non\s+(?:è\s+)?disponibil|non\s+previst|sospes|annullat|escluso|tranne|eccetto/.test(low)) ok = dates.length ? !here : true;   // senza date riconosciute l'orario resta
    else if (/solo|soltanto|esclusivamente|disponibile\s+(?:solo\s+)?(?:nei|il|nel)/.test(low)) ok = !dates.length || here;
    (ok ? out : skipped).push(time);
  }
  return { times: [...new Set(out)].sort(), skipped };
}

// periodo della pagina, es. "Dal 5 dicembre al 6 gennaio" -> { from, to } | null
export function periodOf(text, today) {
  const m = String(text).toLowerCase().match(new RegExp(`dal\\s+(\\d{1,2})\\s+(${MONTHS.join('|')})\\s+al\\s+(\\d{1,2})\\s+(${MONTHS.join('|')})`));
  if (!m) return null;
  const mFrom = MONTHS.indexOf(m[2]) + 1, mTo = MONTHS.indexOf(m[4]) + 1;
  let from = isoNear(+m[1], mFrom, today), to = isoNear(+m[3], mTo, today);
  if (to < from) to = (+to.slice(0, 4) + 1) + to.slice(4);
  return { from, to };
}

// testo della scheda di dettaglio -> { name, durationMinutes, timesLine, place, notes }
export function parseDetail(text, h1) {
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean);
  const name = (h1 || lines[0] || '').trim();
  const iDur = lines.findIndex(l => /^durata\s*:/i.test(l));
  const dur = iDur >= 0 ? (lines[iDur].match(/(\d+)/) || [])[1] : null;
  const iTimes = lines.findIndex((l, i) => i > iDur && /^\d{1,2}[:.]\d{2}/.test(l));
  const timesLine = iTimes >= 0 ? lines[iTimes] : '';
  const placeLine = iTimes >= 0 && lines[iTimes + 1] && !/^\d{1,2}[:.]\d{2}/.test(lines[iTimes + 1]) ? lines[iTimes + 1] : '';
  const place = placeLine.replace(/^gardaland park\s*,\s*/i, '').trim();
  const notes = lines.filter(l => /^\*+\s*\S/.test(l));
  return { name, durationMinutes: dur ? +dur : null, timesLine, place, notes };
}

const slug = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

async function scrape() {
  const { chromium } = await import('playwright');
  const today = todayRome();
  const browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'it-IT', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' });
  try {
    console.log('📄 Pagina degli show:', LIST_URL);
    await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('main', { timeout: 30000 });
    const listText = await page.innerText('main');
    const links = await page.$$eval('main a[href]', as => [...new Set(as.map(a => a.href.split('?')[0].split('#')[0]))]);
    const detail = links.filter(h => /\/gardaland-park\/show\/[^/]+\/?$/.test(h));
    const period = periodOf(listText, today);
    const title = (listText.split('\n').map(l => l.trim()).find(Boolean) || '').replace(/^show\s*[-–]\s*/i, '');
    console.log(`   periodo: ${period ? period.from + ' → ' + period.to : 'non trovato'} · schede: ${detail.length}`);
    if (!detail.length) throw new Error('nessuna scheda spettacolo trovata: la pagina è cambiata?');

    const shows = [];
    for (const url of detail) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('main', { timeout: 30000 });
      const text = await page.innerText('main');
      const h1 = await page.$eval('h1', e => e.innerText).catch(() => '');
      const d = parseDetail(text, h1);
      const { times, skipped } = timesToday(d.timesLine, d.notes, today);
      console.log(`   🎭 ${d.name} · ${d.place} · ${d.durationMinutes}' · "${d.timesLine}" → oggi ${times.join(', ') || '—'}${skipped.length ? ' (tolti ' + skipped.join(', ') + ')' : ''}`);
      if (!d.name || !d.timesLine) { console.warn('   ⚠️ scheda non riconosciuta, saltata:', url); continue; }
      shows.push({ slug: slug(d.name + '-' + d.place), name: d.name, place: d.place, durationMinutes: d.durationMinutes, times, timesLine: d.timesLine, notes: d.notes, url });
    }
    if (!shows.length) throw new Error('nessuno spettacolo riconosciuto');

    const inPeriod = !period || (period.from <= today.iso && today.iso <= period.to);
    const out = {
      date: today.iso,
      scrapedAt: new Date().toISOString(),
      source: LIST_URL,
      event: title || null,
      period,
      inPeriod,
      shows: inPeriod ? shows.filter(s => s.times.length) : []
    };
    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(out, null, 2) + '\n');
    console.log(`✅ ${OUTPUT_FILE}: ${out.shows.length} spettacoli per il ${today.iso}${inPeriod ? '' : ' (fuori dal periodo della pagina)'}`);
  } finally {
    await browser.close();
  }
}

function selfTest() {
  const t = { y: 2026, m: 12, d: 5, iso: '2026-12-05' };
  const note = '*Orario non disponibile nei giorni 5/6/7/8 dicembre.';
  const eq = (a, b, msg) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? '✅ ' : '❌ ') + msg, ok ? '' : JSON.stringify(a)); if (!ok) process.exitCode = 1; };
  eq(datesIn(note, t), ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'], 'date 5/6/7/8 dicembre');
  eq(timesToday('14:30, 16:30*', [note], t).times, ['14:30'], 'oggi 5/12 senza le 16:30');
  eq(timesToday('14:30, 16:30*', [note], { y: 2026, m: 12, d: 9, iso: '2026-12-09' }).times, ['14:30', '16:30'], 'il 9/12 tutte e due');
  eq(timesToday('11:00, 18:00*', ['*Solo il 24 e 31 dicembre'], { y: 2026, m: 12, d: 24, iso: '2026-12-24' }).times, ['11:00', '18:00'], 'nota "solo" nel giorno giusto');
  eq(timesToday('11:00, 18:00*', ['*Solo il 24 e 31 dicembre'], t).times, ['11:00'], 'nota "solo" in un altro giorno');
  eq(datesIn('dal 30 dicembre al 2 gennaio', { y: 2026, m: 12, d: 5, iso: '2026-12-05' }), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'], 'intervallo a cavallo dell\'anno');
  eq(periodOf('Show - Magic Winter\nDal 5 dicembre al 6 gennaio', t), { from: '2026-12-05', to: '2027-01-06' }, 'periodo della pagina');
  const d = parseDetail('FANTASTICO NATALE - The Christmas TV Special\nDurata: 25’\n14:30, 16:30*\nGardaland Park, Gardaland Theatre\nFai un salto...\n\n*Orario non disponibile nei giorni 5/6/7/8 dicembre.');
  eq([d.durationMinutes, d.timesLine, d.place, d.notes.length], [25, '14:30, 16:30*', 'Gardaland Theatre', 1], 'scheda di dettaglio');
}

if (process.argv.includes('--test')) selfTest();
else scrape().catch(e => { console.error('❌', e.message); process.exit(1); });
