// Infoseite Waehrungspaare: COT-Report (CFTC) + Tageskurs (EZB) + TradingView-Chart -> seite/index.html. Bewusst ohne Long/Sell-Signal.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// kurs: aus den EZB-Kursen (Waehrung je Euro). umgekehrt: COT zaehlt die Waehrung, das Paar beginnt aber mit USD.
export const PAARE = [
  { paar: 'EUR/USD', code: '099741', name: 'Euro', kurs: e => e.USD },
  { paar: 'GBP/USD', code: '096742', name: 'Britisches Pfund', kurs: e => e.USD / e.GBP },
  { paar: 'USD/JPY', code: '097741', name: 'Japanischer Yen', kurs: e => e.JPY / e.USD, umgekehrt: true, pip: 0.01 },
  { paar: 'USD/CHF', code: '092741', name: 'Schweizer Franken', kurs: e => e.CHF / e.USD, umgekehrt: true },
  { paar: 'USD/CAD', code: '090741', name: 'Kanadischer Dollar', kurs: e => e.CAD / e.USD, umgekehrt: true },
  { paar: 'AUD/USD', code: '232741', name: 'Australischer Dollar', kurs: e => e.USD / e.AUD },
  { paar: 'NZD/USD', code: '112741', name: 'Neuseeland-Dollar', kurs: e => e.USD / e.NZD },
];
const WAEHRUNGEN = ['USD', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD'];

export function cotZeilen(csv) {
  const zeilen = csv.split(/\r?\n/);
  const feld = z => z.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/"/g, '').trim());
  const kopf = feld(zeilen[0]);
  const spalte = n => { const i = kopf.indexOf(n); if (i < 0) throw Error('COT-Spalte fehlt: ' + n); return i; };
  const code = spalte('CFTC Contract Market Code'), datum = spalte('As of Date in Form YYYY-MM-DD');
  const lang = spalte('Noncommercial Positions-Long (All)'), kurz = spalte('Noncommercial Positions-Short (All)');
  const codes = PAARE.map(p => p.code);
  return zeilen.filter(z => codes.some(c => z.includes(c))).map(feld).filter(f => codes.includes(f[code])).map(f => {
    const r = { code: f[code], datum: f[datum], netto: Number(f[lang]) - Number(f[kurz]) };
    if (!/^\d{4}-\d\d-\d\d$/.test(r.datum) || !Number.isFinite(r.netto)) throw Error('COT-Zeile unlesbar: ' + f.slice(0, 4));
    return r;
  });
}

export function ezbKurse(csv) { // letzter Tag, an dem alle Waehrungen da sind
  const [kopf, ...zeilen] = csv.trim().split(/\r?\n/).map(z => z.split(','));
  const [w, d, v] = ['CURRENCY', 'TIME_PERIOD', 'OBS_VALUE'].map(n => { const i = kopf.indexOf(n); if (i < 0) throw Error('EZB-Spalte fehlt: ' + n); return i; });
  const tage = {};
  for (const z of zeilen) if (Number(z[v]) > 0) (tage[z[d]] ??= {})[z[w]] = Number(z[v]);
  const datum = Object.keys(tage).sort().findLast(t => WAEHRUNGEN.every(x => tage[t][x]));
  if (!datum) throw Error('EZB-Kurse unvollstaendig');
  return { datum, ...tage[datum] };
}

// Durchschnitt der letzten n Wochen, v Wochen zurueck. Seit Mitte Dezember 2026 gibt es zwei Reports je Woche, hier zaehlt nur der mit Stand Mittwoch.
export function schnitt(reports, n, v = 0) {
  const w = reports.filter(r => r.datum < '2026-12-14' || new Date(r.datum).getUTCDay() === 3);
  return w.slice(w.length - v - n, w.length - v).reduce((a, r) => a + r.netto, 0) / n;
}

async function hole(url) {
  for (let v = 1; ; v++) {
    try {
      const a = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (a.status === 404) return null;
      if (!a.ok) throw Error('HTTP ' + a.status);
      return Buffer.from(await a.arrayBuffer());
    } catch (e) {
      if (v === 5) throw Error(`${url}: ${e.message} ${e.cause?.code ?? ''}`);
      await new Promise(r => setTimeout(r, 2000 * 2 ** v));
    }
  }
}

async function ladeCot() {
  const jahr = new Date().getUTCFullYear(), alle = [];
  const zips = await Promise.all([1, 0].map(v => hole(`https://www.cftc.gov/files/dea/history/deacot${jahr - v}.zip`)));
  for (const zip of zips) {
    if (!zip) continue; // Anfang Januar gibt es die neue Jahresdatei noch nicht
    fs.writeFileSync('cot.zip', zip);
    const [prog, arg] = process.platform === 'win32' ? ['C:/Windows/System32/tar.exe', '-xOf'] : ['unzip', '-p'];
    alle.push(...cotZeilen(execFileSync(prog, [arg, 'cot.zip'], { maxBuffer: 1e9 }).toString('latin1')));
  }
  alle.sort((a, b) => a.datum < b.datum ? -1 : 1);
  const cot = Object.fromEntries(PAARE.map(p => [p.code, alle.filter(r => r.code === p.code)]));
  for (const p of PAARE) if (cot[p.code].length < 12) throw Error('Zu wenige COT-Reports fuer ' + p.paar);
  return cot;
}

async function ladeKurse() {
  const csv = await hole(`https://data-api.ecb.europa.eu/service/data/EXR/D.${WAEHRUNGEN.join('+')}.EUR.SP00.A?lastNObservations=10&format=csvdata`);
  if (!csv) throw Error('EZB liefert keine Kurse');
  return ezbKurse(csv.toString());
}

// 2-jaehrige Renditen: Bundesbank (Semikolon-CSV) und US-Finanzministerium, nur Tage mit beiden Werten
export function zinsZeilen(bund, usa) {
  const lies = (csv, trenner) => { const [k, ...z] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(x => x.split(trenner).map(f => f.replace(/"/g, ''))); return [k, z]; };
  const spalte = (k, n) => { const i = k.indexOf(n); if (i < 0) throw Error('Zins-Spalte fehlt: ' + n); return i; };
  const [bk, bz] = lies(bund, ';'), [uk, uz] = lies(usa, ','), t = spalte(bk, 'TIME_PERIOD'), v = spalte(bk, 'OBS_VALUE'), d = spalte(uk, 'Date'), j = spalte(uk, '2 Yr');
  const us = new Map(uz.map(z => [z[d].replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2'), Number(z[j])]));
  return bz.map(z => ({ datum: z[t], de: Number(z[v]), us: us.get(z[t]) })).filter(z => z.de && z.us).map(z => ({ ...z, diff: z.de - z.us })).sort((a, b) => a.datum < b.datum ? -1 : 1);
}

async function ladeZinsen() { // nur ein Fruehzeichen: faellt die Quelle aus, erscheint der Rest der Seite trotzdem
  try {
    const jahr = new Date().getUTCFullYear(), usa = j => hole(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${j}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${j}&page&_format=csv`);
    const bund = await hole('https://api.statistiken.bundesbank.de/rest/data/BBSIS/D.I.ZST.ZI.EUR.S1311.B.A604.R02XX.R.A.A._Z._Z.A?lastNObservations=40&format=sdmx_csv');
    const teile = await Promise.all([jahr - 1, jahr].map(usa));
    return teile.flatMap(u => u?.length ? zinsZeilen(bund.toString(), u.toString()) : []).slice(-11);
  } catch (e) { console.log('::warning::Zinsdifferenz fehlt: ' + e.message); return []; }
}

// ---------- Seite ----------
const de = d => d.split('-').reverse().join('.'), zahl = x => (x < 0 ? '−' : '') + Math.abs(Math.round(x)).toLocaleString('de-DE');
const komma = (x, n) => x.toFixed(n).replace('.', ',');
const tabelle = (kopf, zeilen) => `<div class="breit"><table><thead><tr>${kopf.map(k => `<th scope="col">${k}</th>`).join('')}</tr></thead><tbody>${zeilen.map(z => `<tr>${z.map(f => `<td>${f}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

// Vom Blatt "Parameter neu bestimmt", EUR/USD 2022-2026
const BLATT = [['01.02.2023', '1,1000', '70,7', '+134.349', '33 Pips', '07.02.2023'], ['18.07.2023', '1,1250', '73,2', '+140.162', '25 Pips', '28.07.2023'], ['28.11.2023', '1,1000', '71,5', '+129.654', '140 Pips', '14.02.2024'],
  ['27.06.2025', '1,1750', '71,0', '+111.135', '80 Pips', '30.07.2025'], ['27.01.2026', '1,2000', '77,8', '+111.695', '81 Pips', '02.03.2026']];
const EUR_TEIL = zinsen => `<h3>Zinsdifferenz (DE02Y − US02Y)</h3>
<p>Der Zinsunterschied zwischen 2-jährigen deutschen und US-Staatsanleihen läuft dem EUR/USD oft 3 bis 10 Handelstage voraus. Dreht die Linie, kann das ein Frühzeichen sein.</p>
${zinsen.length > 1 ? tabelle(['Tag', 'Deutschland', 'USA', 'Differenz', 'zum Vortag'], zinsen.slice(1).map((z, i) => { const v = Math.round((z.diff - zinsen[i].diff) * 100) / 100; return [de(z.datum), komma(z.de, 2) + ' %', komma(z.us, 2) + ' %', '<strong>' + komma(z.diff, 2).replace('-', '−') + '</strong>', v > 0 ? 'steigt (+' + komma(v, 2) + ')' : v < 0 ? 'fällt (−' + komma(-v, 2) + ')' : 'gleich']; }).reverse()) : '<p>Die Zinsdaten sind gerade nicht abrufbar.</p>'}
<h2>Die fünf Signale vom Blatt</h2>
<p>EUR/USD 2022 bis 2026 mit COT ±80.000 bis ±100.000, RSI 70/30 und runden Marken alle 250 Pips. Alle fünf waren Short.</p>
${tabelle(['Datum', 'Marke', 'RSI', 'COT netto', 'Max. Gegenlauf', '+300 Pips erreicht'], BLATT)}
<p class="warn"><strong>Vorsicht:</strong> Das Blatt sagt selbst, dass fünf Signale eine sehr kleine Stichprobe sind und die Werte im Nachhinein angepasst wurden. Ein Long-Signal kam darin nie vor. Im Test mit älteren Kursen (2003 bis 2021) waren 7 von 11 Signalen falsch.</p>`;

function abschnitt(p, cot, ezb, zinsen) {
  const reports = cot[p.code], r = reports.at(-1), pip = p.pip ?? 0.0001, n = p.pip ? 2 : 4, kurs = p.kurs(ezb), marke = Math.round(kurs / (250 * pip)) * 250 * pip;
  const seite = (p.umgekehrt ? -r.netto : r.netto) > 0 ? 'Short-Grid' : 'Long-Grid', betrag = Math.abs(r.netto);
  const cotStand = [80000, 100000, 120000].map(g => `±${zahl(g)}: ${betrag > g ? `<strong>erreicht</strong> (${seite})` : 'nicht erreicht'}`).join('<br>');
  const linie = n => { const a = schnitt(reports, n), b = schnitt(reports, n, 1); return [`${n}-Wochen-Durchschnitt`, zahl(a), a > b ? 'steigt' : a < b ? 'fällt' : 'gleich']; };
  return `<section data-paar="${p.paar}"${p.paar === 'EUR/USD' ? '' : ' hidden'}>
<h2>Die drei Bedingungen</h2>
<p>Das Grid wird umgestellt, wenn alle drei gleichzeitig erfüllt sind.</p>
${tabelle(['Bedingung', 'Regel', 'Stand'], [
    ['<strong>1. COT-Extremzone</strong>', p.umgekehrt ? 'Unter −120.000: Short-Grid<br>Über +120.000: Long-Grid<br>Neu bestimmt: ±80.000 bis ±100.000' : 'Über +120.000: Short-Grid<br>Unter −120.000: Long-Grid<br>Neu bestimmt: ±80.000 bis ±100.000', `<span class="gross">${zahl(r.netto)}</span><br>${cotStand}<br>Report vom ${de(r.datum)}`],
    ['<strong>2. Open Interest</strong>', 'Der Kurs macht ein neues Hoch oder Tief, aber das tägliche CME Open Interest fällt um mindestens 2.500 Kontrakte', p.paar === 'EUR/USD' ? '<a href="https://www.cmegroup.com/markets/fx/g10/euro-fx/volume" rel="noopener" target="_blank">Bei der CME nachsehen</a> (Euro-Future 6E, Spalte „Change“; ein Konto ist nicht nötig)' : 'Bei der CME nachsehen'],
    ['<strong>3. RSI und runde Marke</strong>', 'Tages-RSI (14) über 70 oder unter 30, und der Kurs berührt eine runde Marke (alle 250 Pips)', `RSI: oben im Chart ablesen<br>Nächste Marke: <strong>${komma(marke, n)}</strong><br>${Math.round(Math.abs(kurs - marke) / pip)} Pips vom EZB-Kurs ${komma(kurs, n)} (${de(ezb.datum)})`]])}
${p.umgekehrt ? `<p class="warn">Hier ist es umgekehrt: Der COT-Wert gilt für die zweite Währung (${p.name}), nicht für den US-Dollar. Deshalb sind Long und Short hier vertauscht.</p>` : ''}
${p.paar === 'EUR/USD' ? '' : '<p class="warn">Die Grenzen auf den Blättern wurden nur für EUR/USD bestimmt. Für dieses Paar passen sie nicht unbedingt.</p>'}
<h2>Frühzeichen</h2>
<h3>COT-Durchschnitt: 3 statt 8 Wochen</h3>
<p>Der 3-Wochen-Durchschnitt dreht früher als der 8-Wochen-Durchschnitt.</p>
${tabelle(['Linie', 'Wert', 'zur Vorwoche'], [linie(3), linie(8)])}
${p.paar === 'EUR/USD' ? EUR_TEIL(zinsen) : ''}
</section>`;
}

export function seite(cot, ezb, zinsen = []) {
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-title" content="Forex Info"><title>Forex Info</title><style>
:root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:1.25rem}
h2{margin-top:2.5rem}.gross{font-size:1.6rem;font-weight:700;font-variant-numeric:tabular-nums}.breit{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #8886}
select{font:inherit;font-weight:700;padding:.5rem .75rem;min-height:2.75rem}#chart{height:36rem;margin-top:1rem}#chart>*{height:100%}
.warn{border:2px solid #c60;border-radius:.5rem;padding:.75rem}</style></head><body>
<h1>Forex Info</h1>
<p>Diese Seite zeigt Daten, <strong>kein Handelssignal</strong>. Sie aktualisiert sich von selbst.</p>
<p id="alt" class="warn" hidden>Achtung: Die COT-Daten oder EZB-Kurse sind veraltet. Ein Report hat sich verschoben oder die Aktualisierung ist ausgefallen.</p>
<p><label for="paar">Währungspaar: </label><select id="paar" autocomplete="off">${PAARE.map(p => `<option>${p.paar}</option>`).join('')}</select></p>
<div id="chart"></div>
<p><small>Live-Chart: <a href="https://de.tradingview.com/" rel="noopener" target="_blank">TradingView</a>. Unter dem Kurs steht der Tages-RSI (14): violett ist der RSI, gelb nur sein Durchschnitt. Der Kurs beim eigenen Broker kann leicht abweichen.</small></p>
${PAARE.map(p => abschnitt(p, cot, ezb, zinsen)).join('\n')}
<p><small>Quellen: COT-Report der CFTC. Euro-Referenzkurse der Europäischen Zentralbank (EZB), andere Paare und Abstände daraus selbst berechnet. Zinsen: Deutsche Bundesbank (Zinsstrukturkurve, 2 Jahre) und US-Finanzministerium, Differenz selbst berechnet. Älterer Test: Kurse von HistData.com. Seite aktualisiert: ${de(new Date().toISOString().slice(0, 10))}</small></p>
<script>
const wahl = document.getElementById('paar');
function zeige() {
  for (const a of document.querySelectorAll('[data-paar]')) a.hidden = a.dataset.paar !== wahl.value;
  const k = document.createElement('div'), w = document.createElement('div'), s = document.createElement('script');
  k.className = 'tradingview-widget-container'; w.className = 'tradingview-widget-container__widget'; w.style.height = '100%';
  s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js'; s.async = true;
  s.text = JSON.stringify({ symbol: 'FX:' + wahl.value.replace('/', ''), interval: 'D', locale: 'de_DE', timezone: 'Europe/Berlin', theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', studies: ['STD;RSI'], autosize: true, allow_symbol_change: false });
  k.append(w, s); document.getElementById('chart').replaceChildren(k);
}
wahl.addEventListener('change', zeige); zeige();
if (Date.now() - Date.parse("${cot['099741'].at(-1).datum}") > 14 * 864e5 || Date.now() - Date.parse("${ezb.datum}") > 6 * 864e5) document.getElementById('alt').hidden = false;
</script>
</body></html>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cot, kurse, zinsen] = await Promise.all([ladeCot(), ladeKurse(), ladeZinsen()]);
  for (const p of PAARE) console.log(p.paar, p.kurs(kurse).toFixed(4), cot[p.code].at(-1), cot[p.code].length);
  fs.mkdirSync('seite', { recursive: true });
  fs.writeFileSync('seite/index.html', seite(cot, kurse, zinsen));
  console.log('Zinsen', zinsen.at(-1));
}
