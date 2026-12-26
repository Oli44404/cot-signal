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

// Betrag, den nur jede vierte Woche der letzten 5 Jahre (260 Reports) uebertraf; dieselbe Formel wie im Test (paare.mjs).
// Seit Mitte Dezember 2026 gibt es zwei Reports je Woche, hier zaehlt nur der mit Stand Mittwoch.
export function angepassteGrenze(reports) {
  const b = reports.filter(r => r.datum < '2026-12-14' || new Date(r.datum).getUTCDay() === 3).slice(-261, -1).map(r => Math.abs(r.netto)).sort((x, y) => x - y);
  return b[Math.floor(b.length * .75)];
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
  const zips = await Promise.all([6, 5, 4, 3, 2, 1, 0].map(v => hole(`https://www.cftc.gov/files/dea/history/deacot${jahr - v}.zip`)));
  for (const zip of zips) {
    if (!zip) continue; // Anfang Januar gibt es die neue Jahresdatei noch nicht
    fs.writeFileSync('cot.zip', zip);
    const [prog, arg] = process.platform === 'win32' ? ['C:/Windows/System32/tar.exe', '-xOf'] : ['unzip', '-p'];
    alle.push(...cotZeilen(execFileSync(prog, [arg, 'cot.zip'], { maxBuffer: 1e9 }).toString('latin1')));
  }
  alle.sort((a, b) => a.datum < b.datum ? -1 : 1);
  const cot = Object.fromEntries(PAARE.map(p => [p.code, alle.filter(r => r.code === p.code)]));
  for (const p of PAARE) if (cot[p.code].length < 261) throw Error('Zu wenige COT-Reports fuer ' + p.paar);
  return cot;
}

async function ladeKurse() {
  const csv = await hole(`https://data-api.ecb.europa.eu/service/data/EXR/D.${WAEHRUNGEN.join('+')}.EUR.SP00.A?lastNObservations=10&format=csvdata`);
  if (!csv) throw Error('EZB liefert keine Kurse');
  return ezbKurse(csv.toString());
}

// ---------- Seite ----------
const de = d => d.split('-').reverse().join('.'), zahl = x => (x < 0 ? '−' : '') + Math.abs(Math.round(x)).toLocaleString('de-DE');
const komma = (x, n) => x.toFixed(n).replace('.', ',');
const tabelle = (kopf, zeilen) => `<div class="breit"><table><thead><tr>${kopf.map(k => `<th scope="col">${k}</th>`).join('')}</tr></thead><tbody>${zeilen.map(z => `<tr>${z.map(f => `<td>${f}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

// Einmalig gerechnet am 26.12.2026 mit Minutenkursen von HistData.com bis 13.11.2026 (paare.mjs)
const TESTS = JSON.parse(fs.readFileSync(new URL('ergebnisse.json', import.meta.url)));
const REGELN = [['Zettel: COT ±100.000, RSI 70/30, Marke', '63.876 €', '79.699 €'], ['Nur COT ±120.000', '64.613 €', '72.268 €'], ['Nur COT ±80.000', 'leer 12/2016', '66.060 €'],
  ['8-Wochen-Durchschnitt', 'leer 11/2007', '134.530 €'], ['3-Wochen-Durchschnitt', 'leer 10/2007', 'leer 09/2022'], ['Änderung zur Vorwoche', 'leer 10/2007', 'leer 09/2022']];
const GRENZEN = [['keine', '63.876 €', '61.250 €', '–'], ['2.500 €', '56.120 €', '33.307 €', '29-mal'], ['5.000 €', '56.269 €', '37.919 €', '20-mal'], ['10.000 €', '102.568 €', '37.645 €', '10-mal'],
  ['12.000 €', '72.909 €', '49.243 €', '9-mal'], ['20.000 €', '86.422 €', '46.578 €', '4-mal'], ['30.000 €', '65.782 €', '68.932 €', '2-mal']];

const euro = x => zahl(x) + ' €', signaltabelle = l => tabelle(['Datum', 'Richtung', 'Gegenlauf', ''], [...l].reverse().map(x => [de(x.datum), x.dir > 0 ? 'Long' : 'Sell', zahl(x.gegen) + ' Pips', x.gegen > 400 ? 'Fehlsignal' : x.ziel ? '' : 'noch offen']));
const bilanz = l => { const f = l.filter(x => x.gegen > 400).length; return `${l.length} ${l.length === 1 ? 'Signal' : 'Signale'}, davon <strong>${f} ${f === 1 ? 'Fehlsignal' : 'Fehlsignale'}</strong>`; };
const EUR_EXTRA = () => `<h2>Weitere Regeln für EUR/USD</h2>
<p>Kontostand am Ende ohne Verlustgrenze, je nach Regel und Startjahr:</p>
${tabelle(['Regel', 'ab 2003', 'nur ab 2022'], REGELN)}
<h2>Verlustgrenze genauer (EUR/USD)</h2>
<p>Regel vom Zettel ab 2003.</p>
${tabelle(['Grenze', 'Kontostand am Ende', 'Größter Zwischenverlust', 'Ausgelöst'], GRENZEN)}
<p class="warn"><strong>Auch die beste Grenze macht das Grid nicht sicher.</strong> Bei 10.000 € fehlten zwischendurch fast 38.000 €. Schon bei 12.000 € statt 10.000 € wird das Ergebnis viel schlechter, das spricht für Glück. Der Gewinn entspricht etwa 1,5 % pro Jahr, und der Swap geht davon noch ab.</p>`;

function testteil(paar) {
  const t = TESTS[paar], { zettel, angepasst } = t.regeln, ende = b => b.leer ? 'leer ' + b.leer.slice(5, 7) + '/' + b.leer.slice(0, 4) : euro(b.ende);
  const grid = (name, r) => r.signale.length ? r.grid.ab2003.map((b, i) => [name, b.grenze ? euro(b.grenze) : 'keine', ende(b), euro(b.rueckgang), ende(r.grid.ab2022[i])]) : [];
  return `<h2>Was der Test für ${paar} ergab</h2>
<p>Geprüft wurde mit Minutenkursen vom ${de(t.kerzenVon)} bis zum ${de(t.kerzenBis)}. Ein Signal entsteht, wenn der COT-Wert über der Grenze liegt, der RSI über 70 oder unter 30 steht und eine runde Marke berührt wird, alles am selben Tag. Fehlsignal heißt: Der Kurs lief mehr als 400 Pips dagegen.</p>
<div class="warn"><p><strong>Zettel (±100.000):</strong> ${zettel.signale.length ? bilanz(zettel.signale) + '.' : 'kein einziges Signal. Die Regel passt nicht zu diesem Paar.'}</p>
<p><strong>Angepasste Grenze:</strong> ${bilanz(angepasst.signale)}.</p></div>
${zettel.signale.length ? '<h3>Frühere Signale: Zettel</h3>' + signaltabelle(zettel.signale) : ''}
<details><summary>Frühere Signale mit angepasster Grenze (${angepasst.signale.length})</summary>${signaltabelle(angepasst.signale)}</details>
<h2>Das Grid mit 80.000 € Start: ${paar}</h2>
<p>Verlustgrenze heißt: Sind alle offenen Trades zusammen so weit im Minus, wird alles geschlossen und auf das nächste Signal gewartet.</p>
${tabelle(['Regel', 'Verlustgrenze', 'Ende (ganzer Zeitraum)', 'Größter Zwischenverlust', 'Ende (nur ab 2022)'], [...grid('Zettel', zettel), ...grid('Angepasst', angepasst)])}
${paar === 'EUR/USD' ? EUR_EXTRA() : ''}
<p>Vor echtem Geld länger im Demokonto testen, mit den Swap-Kosten des eigenen Brokers.</p>
<h2>Annahmen im Test</h2>
<p>Grid: 9,4 Pips Abstand und Take Profit, 0,1 Lot, höchstens 40 Trades je Netz, 1 Pip Kosten je Trade. Swap und Margin fehlen, Swap kann das Ergebnis deutlich verschlechtern. Das tägliche Open Interest wurde nicht geprüft. Die angepasste Grenze ist der Wert, den nur jede vierte Woche der fünf Jahre davor übertraf. Frühere Ergebnisse sagen nichts Sicheres über die Zukunft.</p>`;
}

function abschnitt(p, cot, ezb) {
  const reports = cot[p.code], r = reports.at(-1), pip = p.pip ?? 0.0001, n = p.pip ? 2 : 4, kurs = p.kurs(ezb), marke = Math.round(kurs / (250 * pip)) * 250 * pip;
  const lage = [['Zettel', 100000], ['Angepasst', angepassteGrenze(reports)]].map(([n, g]) => `${n} ±${zahl(g)}: ${Math.abs(r.netto) > g ? 'überschritten' : 'nicht erreicht'}<br>`).join('');
  const werte = reports.map(x => x.netto);
  return `<section data-paar="${p.paar}"${p.paar === 'EUR/USD' ? '' : ' hidden'}>
<div class="werte">
<div><h2>COT netto (${p.name})</h2><p class="gross">${zahl(r.netto)}</p><p>${lage}Stand ${de(r.datum)}</p></div>
<div><h2>COT-Spanne seit ${reports[0].datum.slice(0, 4)}</h2><p class="gross">${zahl(Math.min(...werte))}</p><p>bis ${zahl(Math.max(...werte))}</p></div>
<div><h2>Nächste runde Marke</h2><p class="gross">${komma(marke, n)}</p><p>${Math.round(Math.abs(kurs - marke) / pip)} Pips vom EZB-Kurs ${komma(kurs, n)}<br>Stand ${de(ezb.datum)}</p></div>
</div>
${p.umgekehrt ? `<p class="warn">Hier ist es umgekehrt: Der COT-Wert gilt für die zweite Währung (${p.name}), nicht für den US-Dollar. Ein Plus spricht deshalb für ein <strong>fallendes</strong> ${p.paar}.</p>` : ''}
<h2>Letzte COT-Reports: ${p.name}</h2>
<p>Großspekulanten (Non-Commercials) im Future</p>
${tabelle(['Stand', 'Netto', 'Änderung'], reports.slice(-8).reverse().map((x, i) => { const v = reports.at(-2 - i); return [de(x.datum), zahl(x.netto), (x.netto > v.netto ? '+' : '') + zahl(x.netto - v.netto)]; }))}
${testteil(p.paar)}
</section>`;
}

export function seite(cot, ezb) {
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-title" content="Forex Info"><title>Forex Info</title><style>
:root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:1.25rem}
h2{margin-top:2.5rem}.werte{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr));gap:1.5rem;margin:1.5rem 0}
.werte h2{margin:0;font-size:1rem}.gross{font-size:2.4rem;font-weight:700;line-height:1.2;margin:0;font-variant-numeric:tabular-nums}.werte p{margin:0}
.breit{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #8886}
select{font:inherit;font-weight:700;padding:.5rem .75rem;min-height:2.75rem}#chart{height:36rem;margin-top:1rem}#chart>*{height:100%}
summary{font-weight:700;padding:.75rem 0;cursor:pointer}.warn{border:2px solid #c60;border-radius:.5rem;padding:.75rem}</style></head><body>
<h1>Forex Info</h1>
<p>Diese Seite zeigt Daten, <strong>kein Handelssignal</strong>. Sie aktualisiert sich von selbst. Beim Wechsel des Währungspaars stellen sich Chart, COT-Grenze und Testergebnisse mit um.</p>
<p id="alt" class="warn" hidden>Achtung: Die COT-Daten oder EZB-Kurse sind veraltet. Ein Report hat sich verschoben oder die Aktualisierung ist ausgefallen.</p>
<p><label for="paar">Währungspaar: </label><select id="paar" autocomplete="off">${PAARE.map(p => `<option>${p.paar}</option>`).join('')}</select></p>
<div id="chart"></div>
<p><small>Live-Chart: <a href="https://de.tradingview.com/" rel="noopener" target="_blank">TradingView</a>. Unter dem Kurs steht der Tages-RSI (14): violett ist der RSI, gelb nur sein Durchschnitt. Der Kurs beim eigenen Broker kann leicht abweichen.</small></p>
${PAARE.map(p => abschnitt(p, cot, ezb)).join('\n')}
<p><small>Quellen: COT-Report der CFTC. Euro-Referenzkurse der Europäischen Zentralbank (EZB), andere Paare und Abstände daraus selbst berechnet. Test: Kurse von HistData.com. Seite aktualisiert: ${de(new Date().toISOString().slice(0, 10))}</small></p>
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
  const [cot, kurse] = await Promise.all([ladeCot(), ladeKurse()]);
  for (const p of PAARE) console.log(p.paar, p.kurs(kurse).toFixed(4), cot[p.code].at(-1), cot[p.code].length);
  fs.mkdirSync('seite', { recursive: true });
  fs.writeFileSync('seite/index.html', seite(cot, kurse));
}
