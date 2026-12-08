// The dashboard web app: one page, plain JavaScript, served by the Worker at /app.
export const APP_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rental Books</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500;600&display=swap" rel="stylesheet">
<style>
:root{--bg:#F6F5F1;--card:#FFFFFF;--ink:#1B1F1D;--muted:#5B625E;--faint:#8A8F8B;--line:#E2E0D8;--line2:#EFEDE6;--accent:#1E6B50;--accent-ink:#134836;--warn:#9A5B00;--warn-bg:#FFF4E0;--warn-line:#F0D19A;--bad:#B42318;--amber:#E3B26A}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:'IBM Plex Sans',system-ui,sans-serif;font-size:15px;line-height:1.45}
a{color:var(--accent)}a:hover{color:var(--accent-ink)}
.mono{font-family:'IBM Plex Mono',ui-monospace,monospace}
header.top{background:var(--card);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
.top-in{max-width:1280px;margin:0 auto;padding:10px 20px;display:flex;flex-wrap:wrap;gap:10px 20px;align-items:center}
.brand{font-weight:700;color:var(--accent);letter-spacing:.06em;text-transform:uppercase;font-size:13px;margin-right:8px;text-decoration:none}
nav.main{display:flex;flex-wrap:wrap;gap:2px}
nav.main a{text-decoration:none;color:var(--ink);padding:8px 12px;border-radius:8px;font-weight:500;font-size:14px;min-height:40px;display:inline-flex;align-items:center}
nav.main a.on{background:var(--accent);color:#fff}
nav.main a:not(.on):hover{background:var(--line2)}
.spacer{flex:1}
select,input,button,textarea{font:inherit}
select,input[type=text],input[type=date],input[type=search],input[type=number]{border:1px solid var(--line);border-radius:8px;padding:8px 10px;background:#fff;min-height:40px;color:var(--ink)}
button,.btn{border:1px solid var(--line);background:#fff;border-radius:8px;padding:8px 14px;min-height:40px;cursor:pointer;color:var(--ink);text-decoration:none;display:inline-flex;align-items:center;gap:6px;font-size:14px}
button.primary,.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.seg{display:inline-flex;gap:2px;background:#fff;border:1px solid var(--line);border-radius:10px;padding:3px}
.seg button{border:none;min-height:36px;padding:6px 12px}
.seg button.on{background:var(--accent);color:#fff;font-weight:600}
main{max-width:1280px;margin:0 auto;padding:24px 20px 64px;display:flex;flex-direction:column;gap:24px}
h1{margin:0;font-size:28px;letter-spacing:-.01em}
h2{margin:0;font-size:18px}
.sub{color:var(--muted);font-size:14px}
.row{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.between{justify-content:space-between}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}
.tile{display:flex;flex-direction:column;gap:6px}
.tile .l{font-size:13px;color:var(--muted);font-weight:500}
.tile .v{font-family:'IBM Plex Mono',monospace;font-size:26px;font-weight:600;letter-spacing:-.02em}
.tile .v.na{font-family:inherit;font-size:17px;font-weight:500;color:var(--faint);padding:5px 0}
.tile .v.good{color:var(--accent)}.tile .v.bad{color:var(--bad)}
.tile .s{font-size:13px;color:var(--muted)}
.banner{background:var(--warn-bg);border:1px solid var(--warn-line);border-radius:12px;padding:12px 16px;color:#5A3A00;font-size:14px}
.section{display:flex;flex-direction:column;gap:12px}
.split{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}
.split>.wide{flex:999 1 560px;min-width:0}.split>.narrow{flex:1 1 300px;min-width:0}
.tbl-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:9px 10px;border-bottom:1px solid var(--line2);text-align:left;vertical-align:top}
thead th{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em;font-weight:600;border-bottom:1px solid var(--line);white-space:nowrap}
td.n,th.n{text-align:right;font-family:'IBM Plex Mono',monospace;white-space:nowrap}
tr.total td{font-weight:700;border-top:2px solid var(--line)}
.owe{color:var(--bad);font-weight:600}
.pill{display:inline-block;font-size:12px;font-weight:600;border-radius:999px;padding:2px 8px;background:var(--line2);color:var(--muted)}
.pill.ok{background:#E2F0E9;color:var(--accent-ink)}.pill.warn{background:var(--warn-bg);color:#7A4600}.pill.bad{background:#FBE4E2;color:var(--bad)}
.alert{display:flex;gap:10px;align-items:flex-start;font-size:14px}
.dot{width:10px;height:10px;border-radius:50%;flex:0 0 auto;margin-top:6px}
.chart{display:flex;align-items:flex-end;gap:8px;height:220px;border-bottom:1px solid var(--line);padding-top:8px}
.chart .col{flex:1 1 0;min-width:0;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px}
.chart .bars{width:100%;flex:1 1 auto;display:flex;align-items:flex-end;justify-content:center;gap:3px}
.chart .b{width:42%;max-width:26px;border-radius:4px 4px 0 0}
.chart .lbl{font-family:'IBM Plex Mono',monospace;font-size:11px;color:var(--muted)}
.xlab{display:flex;gap:8px}.xlab div{flex:1 1 0;min-width:0;text-align:center;font-size:12px;color:var(--muted)}
.legend{display:flex;gap:16px;font-size:13px;color:var(--muted)}.legend span{display:inline-flex;gap:6px;align-items:center}
.sw{width:12px;height:12px;border-radius:3px;display:inline-block}
.meter{height:14px;background:#EDEBE4;border-radius:7px;overflow:hidden}.meter>div{height:100%}
dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}dl.kv dt{color:var(--muted)}dl.kv dd{margin:0}
form.fin{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
form.fin label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--muted);font-weight:500}
.loading{color:var(--muted);padding:40px 0;text-align:center}
.err{color:var(--bad)}
@media print{header.top,.noprint{display:none!important}body{background:#fff}.card{border:none;padding:0}main{padding:0}}
</style>
</head>
<body>
<header class="top"><div class="top-in">
<a class="brand" href="#/">Rental Books</a>
<nav class="main" aria-label="Main">
<a href="#/" data-nav="home">Home</a><a href="#/properties" data-nav="properties">Properties</a><a href="#/tenants" data-nav="tenants">Tenants</a>
<a href="#/money" data-nav="money">Money</a><a href="#/reports" data-nav="reports">Reports</a><a href="#/work" data-nav="work">Work &amp; reminders</a>
</nav>
<div class="spacer"></div>
<label class="row" style="gap:6px;font-size:14px;color:var(--muted)">Owner
<select id="owner"><option value="all">All</option></select></label>
<span id="who" class="sub"></span><a class="btn" href="/logout">Sign out</a>
</div></header>
<main id="main"><div class="loading">Loading…</div></main>
<script>
(function(){
const $main = document.getElementById('main');
const ownerSel = document.getElementById('owner');
let ME = null;
const store = { get(k){ try { return localStorage.getItem(k); } catch(e){ return null; } }, set(k,v){ try { localStorage.setItem(k,v); } catch(e){} } };
ownerSel.addEventListener('change', () => { store.set('owner', ownerSel.value); route(); });
const state = { period: store.get('period') || 'ytd' };

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const usd = (c, dec) => c == null ? '—' : (c < 0 ? '−$' : '$') + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 });
const pct = (x) => x == null || !isFinite(x) ? null : (x * 100).toFixed(1) + '%';
const mult = (x) => x == null || !isFinite(x) ? null : x.toFixed(2) + '×';
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const monthName = (p) => MONTHS[Number(p.slice(5,7)) - 1];
const fmtDate = (d) => d ? new Date(d.slice(0,10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—';

async function api(path, opts) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch('/api' + path + sep + 'owner=' + encodeURIComponent(ownerSel.value), Object.assign({ credentials: 'same-origin' }, opts || {}));
  if (res.status === 401) { location.href = '/signed-out'; throw new Error('signed out'); }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function tile(label, value, sub, cls) {
  const na = value == null;
  return '<div class="card tile"><div class="l">' + esc(label) + '</div><div class="v ' + (na ? 'na' : (cls || '')) + '">' + (na ? 'Needs data' : esc(value)) + '</div><div class="s">' + esc(sub || '') + '</div></div>';
}
function setNav(name) { document.querySelectorAll('nav.main a').forEach((a) => a.classList.toggle('on', a.dataset.nav === name)); }

// ---------------------------------------------------------------- Home
async function home() {
  setNav('home');
  const d = await api('/dashboard?period=' + state.period);
  const P = d.profit, O = d.ops, I = d.invest;
  const ownerLabel = ownerSel.options[ownerSel.selectedIndex].text;
  const exp = d.expensesLoaded;
  const coll = O.billedThisMonth ? O.paidThisMonth / O.billedThisMonth : null;
  const periodBtns = [['month','This month'],['ytd','Year to date'],['t12','Last 12 months']]
    .map(([k,l]) => '<button type="button" data-period="' + k + '" class="' + (state.period === k ? 'on' : '') + '" aria-pressed="' + (state.period === k) + '">' + l + '</button>').join('');

  const maxV = Math.max(1, ...d.chart.map((c) => Math.max(c.income, c.out)));
  const chart = d.chart.map((c) => '<div class="col"><div class="lbl">$' + (c.income / 100000).toFixed(1) + 'k</div><div class="bars">' +
      '<div class="b" style="height:' + (c.income / maxV * 100) + '%;background:var(--accent)"></div>' +
      '<div class="b" style="height:' + (c.out / maxV * 100) + '%;background:var(--amber)"></div></div></div>').join('');
  const xlab = d.chart.map((c) => '<div>' + monthName(c.period) + '</div>').join('');

  const A = d.alerts, alerts = [];
  if (A.unpaid.length) alerts.push(['var(--bad)', A.unpaid.length + ' tenant' + (A.unpaid.length > 1 ? 's' : '') + ' owe this month', A.unpaid.map((u) => '<a href="#/tenant/' + u.person_id + '">' + esc(u.tenant) + '</a> ' + usd(u.balance_c)).join(' · ')]);
  if (A.deposits.length) alerts.push(['#B45309', 'Deposits not paid', A.deposits.map((x) => esc(x.tenant) + ' (' + esc(x.unit_code) + ') ' + usd(x.amount)).join(' · ')]);
  if (A.vacant.length) alerts.push(['#B45309', A.vacant.length + ' empty room' + (A.vacant.length > 1 ? 's' : ''), A.vacant.map((v) => esc(v.unit_code) + ' (' + usd(v.asking) + ')').join(' · ')]);
  if (A.reminders.length) {
    const groups = {};
    A.reminders.forEach((r) => { const k = r.title + '|' + r.next_due; (groups[k] = groups[k] || { title: r.title, due: r.next_due, codes: [] }).codes.push(r.code || ''); });
    alerts.push(['#B45309', 'Reminders due', Object.values(groups).map((g) => esc(g.title) + (g.codes.filter(Boolean).length ? ' (' + esc(g.codes.filter(Boolean).join(', ')) + ')' : '') + ' — ' + (g.due < d.today ? 'overdue since ' : '') + fmtDate(g.due)).join('<br>')]);
  }
  if (A.former.length) alerts.push(['var(--muted)', 'Former tenants still owing', A.former.map((f) => '<a href="#/tenant/' + f.person_id + '">' + esc(f.tenant) + '</a> ' + usd(f.balance_c)).join(' · ')]);
  if (A.missingReceipts) alerts.push(['var(--muted)', A.missingReceipts + ' expense' + (A.missingReceipts > 1 ? 's' : '') + ' missing a receipt', 'Send the photo to the bot with "receipt for E12"']);
  if (!exp) alerts.push(['var(--muted)', 'Expenses not loaded yet', 'Logging mortgages and bills will fill in the profit and investment numbers']);
  if (!alerts.length) alerts.push(['var(--accent)', 'All clear', 'Nothing needs attention right now']);

  // Owner-occupied houses (rental share under 100%): does the rent cover the whole house?
  const homeCard = d.properties.filter((p) => p.rentalUse < 1).map((home) => {
    const cost = home.fullCostMonthly;
    const cover = cost ? home.rentRoll / cost : null;
    return '<section class="card split" style="align-items:center;gap:20px">' +
      '<div class="narrow" style="flex:1 1 320px"><h2>' + esc(home.name) + ': do the tenants cover the whole house?</h2>' +
      '<p class="sub" style="margin:6px 0 0">This house is partly owner-occupied. For taxes only the rented share is deductible — the tax view handles that.</p></div>' +
      '<div class="narrow" style="flex:1 1 360px;display:flex;flex-direction:column;gap:8px">' +
      '<div class="row between"><span>Tenant rent / month</span><strong class="mono">' + usd(home.rentRoll) + '</strong></div>' +
      '<div class="row between"><span>Full house cost / month</span><strong class="mono">' + (cost ? usd(cost) : '<span class="sub">Needs expenses + mortgage</span>') + '</strong></div>' +
      (cover != null ? '<div class="meter" role="img" aria-label="Tenants cover ' + Math.round(cover * 100) + ' percent"><div style="width:' + Math.min(100, cover * 100) + '%;background:' + (cover >= 1 ? 'var(--accent)' : 'var(--amber)') + '"></div></div>' +
        '<strong style="color:' + (cover >= 1 ? 'var(--accent)' : 'var(--warn)') + '">Tenants cover ' + Math.round(cover * 100) + '% of the full cost' + (cover >= 1 ? '' : '') + '</strong>' : '') +
      '</div></section>';
  }).join('');

  const rows = d.properties.slice().sort((a, b) => b.noiYtd - a.noiYtd).map((p) =>
    '<tr><th scope="row"><a href="#/property/' + esc(p.code) + '">' + esc(p.name) + '</a></th><td>' + esc(p.owner) + '</td><td>' + p.occupied + '/' + p.rooms + '</td>' +
    '<td class="n">' + usd(p.rentRoll) + '</td><td class="n">' + usd(p.incomeYtd) + '</td><td class="n">' + (p.hasExpenses ? usd(p.opexYtd) : '—') + '</td>' +
    '<td class="n">' + (p.hasExpenses ? usd(p.noiYtd) : '—') + '</td><td class="n">' + (pct(p.capRate) || '—') + '</td><td class="n">' + (mult(p.dscr) || '—') + '</td>' +
    '<td class="n ' + (p.owed ? 'owe' : '') + '">' + (p.owed ? usd(p.owed) : '—') + '</td></tr>').join('');

  $main.innerHTML =
    '<div class="row between"><div><h1>' + esc(ownerSel.value === 'all' ? 'All properties' : ownerLabel) + '</h1><div class="sub">' + esc(d.range.label) + ' · ' + fmtDate(d.range.from) + ' – ' + fmtDate(d.range.to) + ' · ' + O.rooms + ' rentable spaces</div></div>' +
    '<div class="seg" role="group" aria-label="Period">' + periodBtns + '</div></div>' +
    (exp ? '' : '<div class="banner"><strong>Expenses are loaded for ' + d.expensesCoverage.loaded + ' of ' + d.expensesCoverage.total + ' properties,</strong> so profit is mostly income. Ratios and investment metrics fill in once every property has its bills loaded and its value, loan and mortgage payment entered on its Properties page.</div>') +
    '<section class="section" aria-labelledby="h-p"><h2 id="h-p">Profit</h2><div class="grid">' +
      tile('Gross income', usd(P.income), 'Rent, late fees, kept deposits', 'good') +
      tile('Operating expenses', usd(P.opex), exp ? 'Repairs, utilities, tax, insurance' : 'Incomplete — ' + d.expensesCoverage.loaded + ' of ' + d.expensesCoverage.total + ' properties loaded') +
      tile('Gross profit (NOI)', usd(P.noi), exp ? 'Income − operating expenses' : 'Overstated until expenses load') +
      tile('Mortgage payments', d.debtKnown ? usd(P.debt) : null, (d.debtCoverage.known < d.debtCoverage.total ? 'Entered for ' + d.debtCoverage.known + ' of ' + d.debtCoverage.total + ' properties' : (P.debtEstimated ? 'Estimated from monthly payment on file' : 'Principal + interest'))) +
      tile('Cash flow', exp && d.debtCoverage.known === d.debtCoverage.total ? usd(P.cashFlow) : null, 'NOI − mortgage payments', P.cashFlow < 0 ? 'bad' : '') +
      tile('Net profit (tax view)', exp ? usd(P.taxNet) : null, P.depreciationMissing ? 'Excludes depreciation (no basis on file)' : '− interest − depreciation') +
    '</div></section>' +
    '<section class="section" aria-labelledby="h-o"><h2 id="h-o">Operations · right now</h2><div class="grid">' +
      tile('Occupancy', pct(O.occupied / Math.max(1, O.rooms)), O.occupied + ' of ' + O.rooms + ' filled', O.occupied / O.rooms >= .9 ? 'good' : '') +
      tile('Vacancy cost', usd(O.vacancyCost) + '/mo', O.vacant + ' empty at asking rent', O.vacancyCost ? 'bad' : '') +
      tile(monthName(d.today) + ' collection', pct(coll), usd(O.paidThisMonth) + ' of ' + usd(O.billedThisMonth) + ' billed', coll != null && coll < .9 ? 'bad' : 'good') +
      tile('Owed to you', usd(O.owed), 'Current and former tenants', O.owed ? 'bad' : 'good') +
      tile('Avg rent per room', usd(O.avgRent), 'Occupied rooms, per month') +
      tile('Projected annual rent', usd(I.projectedRent), 'Current rents × 12') +
    '</div></section>' +
    '<section class="section" aria-labelledby="h-i"><h2 id="h-i">Investment · annualized from this year</h2>' +
      (I.propertiesWithValue < I.propertiesTotal ? '<div class="sub">' + I.propertiesWithValue + ' of ' + I.propertiesTotal + ' properties have a conservative value on file.</div>' : '') +
      '<div class="grid">' +
      tile('Cap rate', exp ? pct(I.capRate) : null, 'Annual NOI ÷ conservative value') +
      tile('Cash-on-cash', exp ? pct(I.cashOnCash) : null, 'Annual cash flow ÷ cash put in') +
      tile('DSCR', exp ? mult(I.dscr) : null, 'Lenders usually want 1.20× or more') +
      tile('Expense ratio', pct(I.expenseRatio), 'Operating expenses ÷ income') +
      tile('Equity', I.equity == null ? null : usd(I.equity), 'Value − loan balances') +
      tile('Loan-to-value', pct(I.ltv), 'Loans ÷ conservative value') +
      tile('Break-even occupancy', pct(I.breakEven), 'Needed to cover costs + mortgages') +
      tile('Gross rent multiplier', I.grm == null ? null : I.grm.toFixed(1) + '×', 'Value ÷ rent at full occupancy') +
      tile('Portfolio value', I.value == null ? null : usd(I.value), 'Sum of conservative values') +
    '</div></section>' +
    '<div class="split"><section class="card wide section" aria-labelledby="h-c"><div class="row between"><h2 id="h-c">Money in vs. out, ' + d.today.slice(0,4) + '</h2>' +
      '<div class="legend"><span><i class="sw" style="background:var(--accent)"></i>Income</span><span><i class="sw" style="background:var(--amber)"></i>Expenses + mortgage</span></div></div>' +
      '<div class="chart" role="img" aria-label="Monthly income and expenses">' + chart + '</div><div class="xlab">' + xlab + '</div></section>' +
    '<section class="card narrow section" aria-labelledby="h-a"><h2 id="h-a">Needs attention</h2>' +
      alerts.map((a) => '<div class="alert"><span class="dot" style="background:' + a[0] + '"></span><div><strong>' + esc(a[1]) + '</strong><div class="sub">' + a[2] + '</div></div></div>').join('') +
    '</section></div>' + homeCard +
    '<section class="card section" aria-labelledby="h-t"><h2 id="h-t">Properties, ranked by NOI (year to date)</h2><div class="tbl-wrap"><table><thead><tr>' +
      '<th scope="col">Property</th><th scope="col">Owner</th><th scope="col">Occupied</th><th class="n" scope="col">Rent/mo</th><th class="n" scope="col">Income</th>' +
      '<th class="n" scope="col">Expenses</th><th class="n" scope="col">NOI</th><th class="n" scope="col">Cap rate</th><th class="n" scope="col">DSCR</th><th class="n" scope="col">Owed</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div></section>';

  $main.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => { state.period = b.dataset.period; store.set('period', state.period); route(); }));
}

// ---------------------------------------------------------------- Properties
async function properties() {
  setNav('properties');
  const d = await api('/properties');
  $main.innerHTML = '<h1>Properties</h1><section class="card"><div class="tbl-wrap"><table><thead><tr><th scope="col">Property</th><th scope="col">Owner</th><th scope="col">Occupied</th>' +
    '<th class="n" scope="col">Rent/mo</th><th class="n" scope="col">Owed</th><th class="n" scope="col">Conservative value</th><th class="n" scope="col">Loan</th></tr></thead><tbody>' +
    d.properties.map((p) => '<tr><th scope="row"><a href="#/property/' + esc(p.code) + '">' + esc(p.name) + '</a> <span class="pill">' + esc(p.code) + '</span></th><td>' + esc(p.owner) + '</td>' +
      '<td>' + p.occupied + '/' + p.rooms + '</td><td class="n">' + usd(p.rent_roll) + '</td><td class="n ' + (p.owed ? 'owe' : '') + '">' + (p.owed ? usd(p.owed) : '—') + '</td>' +
      '<td class="n">' + usd(p.conservative_value_c) + '</td><td class="n">' + usd(p.loan_balance_c) + '</td></tr>').join('') + '</tbody></table></div></section>';
}

async function property(code) {
  setNav('properties');
  const d = await api('/property/' + encodeURIComponent(code));
  const p = d.property, f = d.financials || {};
  const dollars = (c) => c == null ? '' : (c / 100).toFixed(2).replace(/\.00$/, '');
  const field = (name, label, val, type) => '<label>' + esc(label) + '<input type="' + (type || 'text') + '" name="' + name + '" value="' + esc(val == null ? '' : val) + '"' + (d.canEdit ? '' : ' disabled') + '></label>';
  const rooms = d.rooms.map((r) => '<tr><th scope="row">' + esc(r.unit_code) + '</th><td>' + (r.lease_id ? esc(r.tenant_name) : '<span class="pill warn">Vacant</span>') + '</td>' +
    '<td class="n">' + usd(r.rent_c) + (r.occupancy === 'vacant' ? ' ask' : '') + '</td><td class="n ' + (r.balance_c > 0 ? 'owe' : '') + '">' + (r.balance_c > 0 ? usd(r.balance_c) : '—') + '</td>' +
    '<td>' + (r.lease_id ? (r.deposit_required_c == null ? '<span class="pill">Not on file</span>' : r.deposit_outstanding_c > 0 ? '<span class="pill bad">Owes ' + usd(r.deposit_outstanding_c) + '</span>' : '<span class="pill ok">OK</span>') : '') + '</td></tr>').join('');
  const hist = d.history.map((h) => '<tr><td>' + esc(h.unit_code) + '</td><td>' + (h.person_id ? '<a href="#/tenant/' + h.person_id + '">' + esc(h.tenant) + '</a>' : esc(h.tenant)) + '</td><td>' + (h.start_date ? fmtDate(h.start_date) : 'not recorded') + '</td>' +
    '<td>' + (h.end_date ? fmtDate(h.end_date) : 'current') + '</td><td class="n">' + usd(h.monthly_rent_c) + '</td><td><span class="pill ' + (h.status === 'ended' ? '' : 'ok') + '">' + esc(h.status.replace(/_/g, '-')) + '</span></td></tr>').join('');
  const months = d.months.map((m) => '<tr><td>' + monthName(m.m) + '</td><td class="n">' + usd(m.income) + '</td><td class="n">' + usd(m.expenses) + '</td><td class="n">' + usd(m.income - m.expenses) + '</td></tr>').join('');
  const work = d.work.map((w) => '<tr><td>' + fmtDate(w.work_date) + '</td><td>' + esc(w.category) + '</td><td>' + esc(w.description) + '</td><td>' + esc(w.vendor || '') + '</td><td class="n">' + usd(w.cost_c) + '</td></tr>').join('') || '<tr><td colspan="5" class="sub">No work logged yet.</td></tr>';
  const rem = d.reminders.map((r) => '<li>' + esc(r.title) + ' — next ' + fmtDate(r.next_due) + '</li>').join('') || '<li class="sub">None</li>';
  const ex = d.expenses.map((e) => '<tr><td>' + fmtDate(e.expense_date) + '</td><td>' + esc(e.description) + '</td><td>' + esc(e.category) + '</td><td>' + esc(e.vendor || '') + '</td><td class="n">' + usd(e.amount_c, 1) + '</td><td>' + (e.receipt_status === 'attached' ? '<span class="pill ok">Receipt</span>' : '<span class="pill warn">No receipt</span>') + '</td></tr>').join('') || '<tr><td colspan="6" class="sub">No expenses logged yet.</td></tr>';

  $main.innerHTML = '<div><a href="#/properties">← Properties</a><h1>' + esc(p.name) + '</h1><div class="sub">' + esc(p.code) + ' · ' + esc(p.owner) + ' · ' + (p.rented_as === 'by_room' ? 'Rented by the room' : 'Whole house') + ' · utilities paid by ' + esc(p.utilities_paid_by === 'owners' ? 'you' : 'tenant') + (p.rental_use_pct < 1 ? ' · ' + Math.round(p.rental_use_pct * 100) + '% rental use for taxes' : '') + '</div></div>' +
    '<section class="card section" aria-labelledby="h-f"><div class="row between"><h2 id="h-f">Value, loan and investment</h2>' + (f.updated_at ? '<span class="sub">Updated ' + fmtDate(f.updated_at) + '</span>' : '') + '</div>' +
    '<form class="fin" id="fin">' + field('conservative_value', 'Conservative value ($) — sale or cash-out refi', dollars(f.conservative_value_c)) + field('value_as_of', 'Value as of', f.value_as_of, 'date') +
      field('purchase_price', 'Purchase price ($)', dollars(f.purchase_price_c)) + field('purchase_date', 'Purchase date', f.purchase_date, 'date') +
      field('cash_invested', 'Cash invested ($) — down + closing + rehab', dollars(f.cash_invested_c)) + field('depreciable_basis', 'Depreciable basis ($) — building, not land', dollars(f.depreciable_basis_c)) +
      field('loan_balance', 'Loan balance ($)', dollars(f.loan_balance_c)) + field('monthly_pi', 'Monthly principal + interest ($)', dollars(f.monthly_pi_c)) +
      field('interest_rate', 'Interest rate (%)', f.interest_rate) + field('lender', 'Lender', f.lender) +
      (d.canEdit ? '<div style="display:flex;align-items:flex-end;gap:10px"><button class="primary" type="submit">Save</button><span id="finmsg" class="sub" role="status"></span></div>' : '') +
    '</form></section>' +
    '<section class="card section" aria-labelledby="h-r"><h2 id="h-r">Rooms</h2><div class="tbl-wrap"><table><thead><tr><th scope="col">Room</th><th scope="col">Tenant</th><th class="n" scope="col">Rent</th><th class="n" scope="col">Owes</th><th scope="col">Deposit</th></tr></thead><tbody>' + rooms + '</tbody></table></div></section>' +
    '<div class="split"><section class="card wide section" aria-labelledby="h-h"><h2 id="h-h">Who lived where</h2><div class="tbl-wrap"><table><thead><tr><th scope="col">Room</th><th scope="col">Tenant</th><th scope="col">Start</th><th scope="col">End</th><th class="n" scope="col">Rent</th><th scope="col">Status</th></tr></thead><tbody>' + hist + '</tbody></table></div></section>' +
    '<section class="card narrow section" aria-labelledby="h-m"><h2 id="h-m">' + d.months.length + ' months, ' + (d.months[0] ? d.months[0].m.slice(0,4) : '') + '</h2><table><thead><tr><th scope="col">Month</th><th class="n" scope="col">In</th><th class="n" scope="col">Out</th><th class="n" scope="col">Net</th></tr></thead><tbody>' + months + '</tbody></table></section></div>' +
    '<section class="card section" aria-labelledby="h-e"><h2 id="h-e">Expenses</h2><div class="tbl-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">What</th><th scope="col">Category</th><th scope="col">Vendor</th><th class="n" scope="col">Amount</th><th scope="col">Receipt</th></tr></thead><tbody>' + ex + '</tbody></table></div></section>' +
    '<div class="split"><section class="card wide section" aria-labelledby="h-w"><h2 id="h-w">Work log</h2><div class="tbl-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Work</th><th scope="col">Vendor</th><th class="n" scope="col">Cost</th></tr></thead><tbody>' + work + '</tbody></table></div></section>' +
    '<section class="card narrow section" aria-labelledby="h-rm"><h2 id="h-rm">Reminders</h2><ul style="margin:0;padding-left:18px">' + rem + '</ul></section></div>';

  const form = document.getElementById('fin');
  if (d.canEdit) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('finmsg');
    msg.textContent = 'Saving…';
    try {
      await api('/property/' + encodeURIComponent(code) + '/financials', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      msg.textContent = 'Saved';
    } catch (err) { msg.textContent = err.message; msg.className = 'err'; }
  });
}

// ---------------------------------------------------------------- Tenants
async function tenants() {
  setNav('tenants');
  const d = await api('/tenants');
  const show = store.get('tenantFilter') || 'current';
  const render = (q, which) => {
    const list = d.tenants.filter((t) => (which === 'all' || (which === 'current') === (t.status !== 'ended')) &&
      (!q || (t.name + ' ' + t.unit_code + ' ' + t.property_code).toLowerCase().includes(q.toLowerCase())));
    document.getElementById('tbody').innerHTML = list.map((t) =>
      '<tr><th scope="row"><a href="#/tenant/' + t.id + '">' + esc(t.name) + '</a></th><td>' + esc(t.unit_code) + '</td><td class="n">' + usd(t.monthly_rent_c) + '</td>' +
      '<td>' + (t.status === 'ended' ? 'Left ' + fmtDate(t.end_date) : (t.start_date ? 'Since ' + fmtDate(t.start_date) : 'Start not recorded')) + '</td>' +
      '<td>' + esc(t.phone || '') + '</td><td class="n ' + (t.total_balance_c > 0 ? 'owe' : '') + '">' + (t.total_balance_c > 0 ? usd(t.total_balance_c, 1) : '—') + '</td></tr>').join('') ||
      '<tr><td colspan="6" class="sub">No tenants match.</td></tr>';
    document.getElementById('count').textContent = list.length + ' tenant' + (list.length === 1 ? '' : 's');
  };
  $main.innerHTML = '<div class="row between"><h1>Tenants</h1><div class="row"><label class="sr" style="position:absolute;left:-9999px" for="q">Search tenants</label><input id="q" type="search" placeholder="Search name or room">' +
    '<div class="seg" role="group" aria-label="Show">' + [['current','Current'],['former','Former'],['all','All']].map(([k,l]) => '<button type="button" data-f="' + k + '" class="' + (show === k ? 'on' : '') + '">' + l + '</button>').join('') + '</div></div></div>' +
    '<section class="card"><div class="sub" id="count"></div><div class="tbl-wrap"><table><thead><tr><th scope="col">Tenant</th><th scope="col">Room</th><th class="n" scope="col">Rent</th><th scope="col">Lease</th><th scope="col">Phone</th><th class="n" scope="col">Owes</th></tr></thead><tbody id="tbody"></tbody></table></div></section>';
  let which = show;
  const q = document.getElementById('q');
  q.addEventListener('input', () => render(q.value, which));
  $main.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    which = b.dataset.f; store.set('tenantFilter', which);
    $main.querySelectorAll('[data-f]').forEach((x) => x.classList.toggle('on', x === b));
    render(q.value, which);
  }));
  render('', which);
}

async function tenant(id) {
  setNav('tenants');
  const d = await api('/tenant/' + id);
  const p = d.person;
  const leases = d.leases.map((l) => {
    const rows = d.ledger.filter((x) => x.lease_id === l.id);
    let bal = 0;
    const body = rows.map((x) => { bal += (x.charge || 0) - (x.paid || 0);
      return '<tr><td>' + fmtDate(x.date) + '</td><td>' + esc(x.type) + '</td><td>' + esc((x.detail || '').replace(/_/g, ' ')) + (x.note ? ' <span class="sub">' + esc(x.note) + '</span>' : '') + '</td>' +
        '<td class="n">' + (x.charge != null ? usd(x.charge, 1) : '') + '</td><td class="n">' + (x.paid != null ? usd(x.paid, 1) : '') + '</td><td class="n">' + usd(bal, 1) + '</td><td class="sub">' + esc(x.ref) + '</td></tr>'; }).join('');
    const dep = l.dep_req == null ? 'Deposit: not on file' : l.dep_req === 0 ? 'No deposit held' :
      'Deposit ' + usd(l.dep_req) + ' · received ' + usd(l.dep_rec) + (l.dep_applied ? ' · applied to rent ' + usd(l.dep_applied) + ' (non-refundable)' : '') + (l.dep_forfeited || l.dep_kept ? ' · kept ' + usd(l.dep_forfeited + l.dep_kept) : '') + (l.dep_req > l.dep_rec ? ' · OWES ' + usd(l.dep_req - l.dep_rec) : '');
    return '<section class="card section"><div class="row between"><h2>' + esc(l.unit_code) + ' · ' + esc(l.property_name) + '</h2><span class="pill ' + (l.status === 'ended' ? '' : 'ok') + '">' + esc(l.status.replace(/_/g, '-')) + '</span></div>' +
      '<div class="sub">' + (l.start_date ? fmtDate(l.start_date) : 'Start not recorded') + ' → ' + (l.end_date ? fmtDate(l.end_date) : 'present') + ' · ' + usd(l.monthly_rent_c) + '/mo · ' + dep + '</div>' +
      '<div class="row"><strong class="' + (l.balance_c > 0 ? 'owe' : '') + '">Balance: ' + usd(l.balance_c, 1) + '</strong></div>' +
      '<details><summary>Payment history (' + rows.length + ' entries)</summary><div class="tbl-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Detail</th><th class="n" scope="col">Billed</th><th class="n" scope="col">Paid</th><th class="n" scope="col">Balance</th><th scope="col">Ref</th></tr></thead><tbody>' + body + '</tbody></table></div></details></section>';
  }).join('');
  const docs = d.docs.map((x) => '<li><a href="/api/doc/' + x.id + '" target="_blank" rel="noopener">' + esc(x.kind.replace(/_/g, ' ')) + (x.description ? ' — ' + esc(x.description) : '') + '</a> <span class="sub">' + fmtDate(x.uploaded_at) + '</span></li>').join('') || '<li class="sub">No files yet. Send a photo to the bot, e.g. "' + esc(p.display_name || p.full_name) + '\'s driver\'s license".</li>';
  const ec = d.contacts.map((c) => '<li>' + esc(c.name) + (c.relationship ? ' (' + esc(c.relationship) + ')' : '') + ' ' + esc(c.phone || '') + ' ' + esc(c.email || '') + '</li>').join('') || '<li class="sub">None on file</li>';
  const notes = d.notes.map((n) => '<li>' + esc(n.body) + ' <span class="sub">— ' + esc(n.author || '') + ', ' + fmtDate(n.created_at) + '</span></li>').join('') || '<li class="sub">No notes</li>';
  $main.innerHTML = '<div><a href="#/tenants">← Tenants</a><h1>' + esc(p.full_name) + '</h1></div>' +
    '<div class="split"><section class="card narrow section"><h2>Contact</h2><dl class="kv"><dt>Phone</dt><dd>' + esc(p.phone || '—') + '</dd><dt>Alt phone</dt><dd>' + esc(p.alt_phone || '—') + '</dd>' +
    '<dt>Email</dt><dd>' + esc(p.email || '—') + '</dd><dt>Mailing</dt><dd>' + esc(p.mailing_address || '—') + '</dd><dt>Prefers</dt><dd>' + esc(p.preferred_contact || '—') + '</dd></dl>' +
    '<h2>Emergency contacts</h2><ul style="margin:0;padding-left:18px">' + ec + '</ul></section>' +
    '<section class="card narrow section"><h2>Files</h2><ul style="margin:0;padding-left:18px">' + docs + '</ul><h2>Notes</h2><ul style="margin:0;padding-left:18px">' + notes + '</ul></section></div>' + leases;
}

// ---------------------------------------------------------------- Money
async function money() {
  setNav('money');
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const t = ME.today;
  const from = params.get('from') || t.slice(0, 5) + '01-01', to = params.get('to') || t;
  const prop = params.get('property') || 'all', type = params.get('type') || 'all';
  const qs = 'from=' + from + '&to=' + to + '&property=' + encodeURIComponent(prop) + '&type=' + type;
  const [d, props] = await Promise.all([api('/ledger?' + qs), api('/properties')]);
  $main.innerHTML = '<div class="row between"><h1>Money</h1><a class="btn" href="/api/ledger.csv?' + qs + '&owner=' + ownerSel.value + '">Download CSV</a></div>' +
    '<form id="mf" class="card row" aria-label="Filters"><label class="row" style="gap:6px">From <input type="date" name="from" value="' + from + '"></label><label class="row" style="gap:6px">To <input type="date" name="to" value="' + to + '"></label>' +
    '<label class="row" style="gap:6px">Property <select name="property"><option value="all">All</option>' + props.properties.map((p) => '<option value="' + esc(p.code) + '"' + (p.code === prop ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select></label>' +
    '<label class="row" style="gap:6px">Type <select name="type">' + [['all','All'],['income','Income'],['expense','Expenses']].map(([k,l]) => '<option value="' + k + '"' + (k === type ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></label>' +
    '<button class="primary" type="submit">Apply</button></form>' +
    '<div class="grid">' + tile('Money in', usd(d.income), d.count + ' entries', 'good') + tile('Money out', usd(d.expense), 'Expenses in this range') + tile('Net', usd(d.income - d.expense), 'In − out') + '</div>' +
    '<section class="card"><div class="tbl-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Property</th><th scope="col">Room</th><th scope="col">Who</th><th scope="col">Category</th><th scope="col">Description</th><th class="n" scope="col">Amount</th><th scope="col">Ref</th></tr></thead><tbody>' +
    d.rows.map((r) => '<tr><td>' + fmtDate(r.date) + '</td><td>' + esc(r.type) + '</td><td>' + esc(r.property) + '</td><td>' + esc(r.unit) + '</td><td>' + esc(r.who) + '</td><td>' + esc(r.category) + '</td><td>' + esc(r.description) + '</td>' +
      '<td class="n" style="color:' + (r.amount_c < 0 ? 'var(--bad)' : 'inherit') + '">' + usd(r.amount_c, 1) + '</td><td class="sub">' + esc(r.ref) + '</td></tr>').join('') +
    '</tbody></table></div>' + (d.count > d.rows.length ? '<div class="sub">Showing the first ' + d.rows.length + ' of ' + d.count + '. Download the CSV for all.</div>' : '') + '</section>';
  document.getElementById('mf').addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/money?' + new URLSearchParams(new FormData(e.target)).toString(); });
}

// ---------------------------------------------------------------- Reports
async function reports() {
  setNav('reports');
  const year = store.get('reportYear') || ME.today.slice(0, 4);
  const view = store.get('reportView') || 'cash';
  const d = await api('/reports/pnl?year=' + year);
  const tax = view === 'tax';
  const T = (f) => d.properties.reduce((s, p) => s + (f(p) || 0), 0);
  const head = '<tr><th scope="col">Line</th>' + d.properties.map((p) => '<th class="n" scope="col">' + esc(p.code) + '</th>').join('') + '<th class="n" scope="col">Total</th></tr>';
  const row = (label, f, cls) => '<tr class="' + (cls || '') + '"><th scope="row">' + label + '</th>' + d.properties.map((p) => '<td class="n">' + usd(f(p)) + '</td>').join('') + '<td class="n">' + usd(T(f)) + '</td></tr>';
  const lines = d.lines.map((c) => row(esc((c.schedule_e_line ? c.schedule_e_line + '. ' : '') + c.name), (p) => tax ? p.byLine[c.code].tax : p.byLine[c.code].gross)).join('');
  $main.innerHTML = '<div class="row between"><div><h1>Profit &amp; loss ' + esc(year) + '</h1><div class="sub">' + (tax ? 'Tax view (Schedule E): owner-occupied houses counted at their rental share, depreciation included where a basis is on file.' : 'Cash view: every dollar in and out, including the full costs of owner-occupied houses.') + '</div></div>' +
    '<div class="row noprint"><select id="yr" aria-label="Year">' + [0,1,2].map((i) => { const y = String(Number(ME.today.slice(0,4)) - i); return '<option' + (y === year ? ' selected' : '') + '>' + y + '</option>'; }).join('') + '</select>' +
    '<div class="seg" role="group" aria-label="View"><button type="button" data-v="cash" class="' + (!tax ? 'on' : '') + '">Cash view</button><button type="button" data-v="tax" class="' + (tax ? 'on' : '') + '">Tax view</button></div>' +
    '<button type="button" id="pr">Print / save PDF</button></div></div>' +
    '<section class="card"><div class="tbl-wrap"><table><thead>' + head + '</thead><tbody>' +
      row('<strong>Rents received</strong>', (p) => p.rent) + lines +
      row('Total expenses', (p) => tax ? p.totalTax : p.totalGross, 'total') +
      (tax ? row('Depreciation', (p) => p.depreciation) : '') +
      row(tax ? 'Net (Schedule E)' : 'Net before mortgage principal', (p) => tax ? p.netTax : p.netCash, 'total') +
    '</tbody></table></div><p class="sub">Mortgage principal is not an expense. Improvements are depreciated, not listed here. Confirm final figures with your CPA.</p></section>';
  document.getElementById('yr').addEventListener('change', (e) => { store.set('reportYear', e.target.value); route(); });
  $main.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => { store.set('reportView', b.dataset.v); route(); }));
  document.getElementById('pr').addEventListener('click', () => window.print());
}

// ---------------------------------------------------------------- Work & reminders
async function work() {
  setNav('work');
  const d = await api('/work');
  const every = (r) => r.every_n ? 'every ' + (r.every_n === 1 ? '' : r.every_n + ' ') + r.every_unit + (r.every_n === 1 ? '' : 's') : 'one time';
  $main.innerHTML = '<h1>Work &amp; reminders</h1>' +
    '<section class="card section"><h2>Reminders</h2><div class="tbl-wrap"><table><thead><tr><th scope="col">Ref</th><th scope="col">Reminder</th><th scope="col">Property</th><th scope="col">Next due</th><th scope="col">Repeats</th><th scope="col">Last done</th></tr></thead><tbody>' +
    (d.reminders.map((r) => '<tr><td class="sub">R' + r.id + '</td><td>' + esc(r.title) + '</td><td>' + esc(r.property_code || '—') + '</td><td>' + (r.next_due < d.today ? '<span class="pill bad">Overdue ' + fmtDate(r.next_due) + '</span>' : fmtDate(r.next_due)) + '</td><td>' + every(r) + '</td><td>' + fmtDate(r.last_done) + '</td></tr>').join('') ||
      '<tr><td colspan="6" class="sub">No reminders. Tell the bot: "remind us every 3 months to change the filters at all the rooming houses".</td></tr>') + '</tbody></table></div></section>' +
    '<section class="card section"><h2>Work log</h2><div class="tbl-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Property</th><th scope="col">Type</th><th scope="col">Work</th><th scope="col">Vendor</th><th class="n" scope="col">Cost</th></tr></thead><tbody>' +
    (d.work.map((w) => '<tr><td>' + fmtDate(w.work_date) + '</td><td>' + esc(w.property_code) + (w.unit_code ? ' ' + esc(w.unit_code) : '') + '</td><td>' + esc(w.category) + '</td><td>' + esc(w.description) + '</td><td>' + esc(w.vendor || '') + '</td><td class="n">' + usd(w.cost_c) + '</td></tr>').join('') ||
      '<tr><td colspan="6" class="sub">No work logged yet. Tell the bot: "AC serviced at Elm today by Acme HVAC, $180".</td></tr>') + '</tbody></table></div></section>';
}

// ---------------------------------------------------------------- Router
async function route() {
  const h = location.hash.replace(/^#/, '').split('?')[0] || '/';
  let m;
  $main.innerHTML = '<div class="loading">Loading…</div>';
  try {
    if (h === '/') await home();
    else if (h === '/properties') await properties();
    else if ((m = h.match(/^\/property\/([A-Za-z0-9-]+)$/))) await property(m[1]);
    else if (h === '/tenants') await tenants();
    else if ((m = h.match(/^\/tenant\/(\d+)$/))) await tenant(m[1]);
    else if (h === '/money') await money();
    else if (h === '/reports') await reports();
    else if (h === '/work') await work();
    else $main.innerHTML = '<h1>Not found</h1><p><a href="#/">Go home</a></p>';
    window.scrollTo(0, 0);
  } catch (e) {
    $main.innerHTML = '<div class="card err">Something went wrong: ' + esc(e.message) + '</div>';
  }
}
window.addEventListener('hashchange', route);
fetch('/api/me', { credentials: 'same-origin' }).then((r) => r.status === 401 ? (location.href = '/signed-out') : r.json()).then((me) => {
  if (!me) return; ME = me; document.getElementById('who').textContent = me.name;
  me.owners.forEach((o) => ownerSel.add(new Option(o.name, o.code)));
  ownerSel.value = store.get('owner') || 'all'; if (!ownerSel.value) ownerSel.value = 'all';
  route();
});
})();
</script>
</body>
</html>`;
