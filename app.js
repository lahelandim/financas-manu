'use strict';
/* ===== Finanças da Manu — igual à planilha: entradas, saídas, o que sobra, débito e crédito ===== */

const cfg = window.APP_CONFIG;
const sb = cfg ? supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

/* ---------- utilidades ---------- */
const $ = s => document.querySelector(s);
const brl = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const ym = d => d.slice(0, 7);
const addMonths = (s, n) => { let [y, m] = s.split('-').map(Number); m += n - 1; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return `${y}-${pad(m + 1)}`; };
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const monthName = m => `${MESES[Number(m.slice(5)) - 1]} de ${m.slice(0, 4)}`;
const shortName = m => `${MESES[Number(m.slice(5)) - 1].slice(0, 3)}/${m.slice(2, 4)}`;
const sum = (arr, f = x => x) => arr.reduce((a, x) => a + Number(f(x)), 0);
const round2 = n => Math.round(n * 100) / 100;
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const parseMoney = v => {
  let s = String(v ?? '').trim().replace(/[R$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
};
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600); }
function openModal(html) { const m = $('#modal'); m.innerHTML = `<div class="sheet">${html}</div>`; m.hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }

/* ---------- estado e dados ---------- */
// Os lançamentos ficam na tabela "transactions", presos a uma conta só deste app ("Planilha da Manu").
// Ela é marcada como reserva e a categoria como transferência, para o app antigo ignorar tudo isso.
const ACCT_NAME = 'Planilha da Manu', CAT_NAME = 'Planilha (app novo)';
const S = { user: null, acct: null, cat: null, rows: [], month: null, view: 'hoje', authErr: '', loaded: false };
const FIRST = '2026-12', LAST = '2027-12';
const isSpecial = r => r.description.startsWith('__');
const isGasto = r => r.description.startsWith('Gasto: ') || r.description.startsWith('Saldo: ');   // os dois prefixos têm 7 letras
const isCofre = r => r.description.startsWith('Cofre: ');
const cofreNome = r => r.description.slice(7).split(' · ')[0];
const cofreTipo = r => (/ · retirar/.test(r.description) ? 'retirar' : 'guardar');
const isCashGasto = r => r.description.startsWith('Saldo: ');          // saiu da conta (Pix/débito); o outro vai no cartão
const gastoCat = r => r.description.slice(7).split(' · ')[0];
const rowsOf = m => S.rows.filter(r => r.date.slice(0, 7) === m && !isSpecial(r));
const limite = () => { const r = S.rows.find(x => x.description === '__limite'); return r ? Number(r.amount) : 9000; };
const reservaRow = m => S.rows.find(r => r.description === '__reserva' && r.date.slice(0, 7) === m);

async function fetchRows() {
  let out = [], from = 0;
  for (;;) {
    const { data, error } = await sb.from('transactions').select('*').eq('account_id', S.acct.id).order('id').range(from, from + 999);
    if (error) throw error;
    out = out.concat(data); if (data.length < 1000) break; from += 1000;
  }
  S.rows = out;
}
async function ensureSetup() {
  const get = async q => { const { error, data } = await q; if (error) throw error; return data; };
  const accts = await get(sb.from('accounts').select('*'));
  S.acct = accts.find(a => a.name === ACCT_NAME);
  if (!S.acct) S.acct = (await get(sb.from('accounts').insert({ name: ACCT_NAME, kind: 'account', initial_balance: 0, reserve: true }).select()))[0];
  const cats = await get(sb.from('categories').select('*'));
  S.cat = cats.find(c => c.name === CAT_NAME);
  if (!S.cat) S.cat = (await get(sb.from('categories').insert({ name: CAT_NAME, type: 'expense', icon: '📋', color: '#0f9d73', is_transfer: true }).select()))[0];
  await fetchRows();
}
const newRow = (m, type, description, amount, date) => ({ type, description, amount: round2(amount), date: date || `${m}-01`, category_id: S.cat.id, account_id: S.acct.id, paid: false });
async function insertRows(rows) {
  for (let i = 0; i < rows.length; i += 200) { const { error } = await sb.from('transactions').insert(rows.slice(i, i + 200)); if (error) throw error; }
}

/* ---------- contas (as mesmas da planilha) ---------- */
const EST_CATS = ['Uber', 'Mercado', 'Roupas e calçados', 'Coisas de casa'];
const estLine = (outs, cat) => outs.find(r => !isGasto(r) && norm(r.description).startsWith(norm(cat)));
function prevAuto(m, r) {   // "Separado em janeiro": é o que foi separado no mês anterior para as contas deste mês
  const prev = S.rows.find(x => x.date.slice(0, 7) === addMonths(m, -1) && x.type === 'expense' && /^separado para as contas/i.test(x.description));
  return prev ? Number(prev.amount) : Number(r.amount);
}
function calc(m) {
  const all = rowsOf(m), regs = all.filter(r => !isGasto(r)), gastos = all.filter(isGasto);
  const ins = regs.filter(r => r.type === 'income').map(r => { const auto = /^separado em /i.test(r.description); return { r, auto, v: auto ? prevAuto(m, r) : Number(r.amount) }; });
  const outs = regs.filter(r => r.type === 'expense');
  const spentBy = c => sum(gastos.filter(g => norm(gastoCat(g)) === norm(c)), g => g.amount);
  const estimLines = EST_CATS.map(c => estLine(outs, c)).filter(Boolean);
  let totOut = sum(outs.filter(r => !estimLines.includes(r)), r => r.amount);
  const est = {};
  EST_CATS.forEach(c => { const l = estLine(outs, c), sp = spentBy(c), base = l ? Number(l.amount) : 0; est[c] = { line: l, spent: sp, base, eff: Math.max(base, sp) }; totOut += est[c].eff; });
  totOut += sum(gastos.filter(g => !EST_CATS.some(c => norm(c) === norm(gastoCat(g)))), g => g.amount);
  const totIn = sum(ins, x => x.v), sobra = totIn - totOut, rr = reservaRow(m), reserva = rr ? Number(rr.amount) : 0;
  const debito = Math.max(0, sobra - reserva), credito = Math.min(debito, limite());
  return { m, ins, outs, gastos, est, totIn, totOut, sobra, reserva, debito, credito, status: sobra < 0 ? 'bad' : debito === 0 ? 'warn' : 'ok' };
}

/* ---------- telas ---------- */
function monthNav() {
  const m = S.month;
  return `<div class="monthnav"><button data-a="prev" ${m <= FIRST ? 'disabled' : ''}>‹</button><b>${monthName(m)}</b><button data-a="next" ${m >= LAST ? 'disabled' : ''}>›</button></div>`;
}
function lineRow(r, v, opts = {}) {
  const sub = opts.sub ? `<small>${opts.sub}</small>` : '';
  return `<div class="lrow ${opts.est ? 'est' : ''}" data-a="edit" data-id="${r.id}"><div class="ld"><b>${esc(isCofre(r) ? `🔒 Cofre ${cofreNome(r)}: ${cofreTipo(r)}` : r.description)}</b>${isCofre(r) ? '<small>dinheiro guardado, não é gasto</small>' : sub}</div><span class="lv ${r.type === 'income' ? 'inc' : ''}">${brl(v)}</span></div>`;
}
function viewMes() {
  const c = calc(S.month);
  const estRows = c.outs.map(r => {
    const e = EST_CATS.find(k => c.est[k].line === r);
    if (!e) return lineRow(r, r.amount);
    const x = c.est[e];
    return lineRow(r, x.eff, { est: true, sub: x.spent ? `já gastei ${brl(x.spent)}${x.spent > x.base ? ' (passou da estimativa)' : ' de ' + brl(x.base)}` : 'estimativa, toque para mudar' });
  }).join('');
  const extraEst = EST_CATS.filter(k => !c.est[k].line && c.est[k].spent).map(k => `<div class="lrow"><div class="ld"><b>${k}</b><small>gastos anotados</small></div><span class="lv">${brl(c.est[k].eff)}</span></div>`).join('');
  const outros = c.gastos.filter(g => !EST_CATS.some(k => norm(k) === norm(gastoCat(g))));
  const gastosHtml = c.gastos.length ? `<div class="lsec"><h3>Gastos que anotei</h3>${[...c.gastos].sort((a, b) => a.date.localeCompare(b.date)).map(g => `<div class="lrow" data-a="edit" data-id="${g.id}"><div class="ld"><b>${esc(g.description.slice(7))}</b><small>${g.date.slice(8)}/${g.date.slice(5, 7)}</small></div><span class="lv">${brl(g.amount)}</span></div>`).join('')}<div class="lnote"><span>${outros.length ? 'Os gastos fora de Uber, Mercado, Roupas e Coisas de casa somam nas saídas.' : 'Entram dentro da estimativa de cada item.'}</span></div></div>` : '';
  const flag = c.status === 'bad' ? `Não fecha: faltam ${brl(-c.sobra)}` : c.debito === 0 ? 'Fecha, mas sem folga' : 'Com folga';
  return `<div class="top"><h1>Olá, Manu</h1></div>${monthNav()}
    <div class="lsec"><h3>Entradas do mês</h3>${c.ins.map(x => lineRow(x.r, x.v, { auto: x.auto, sub: x.auto ? 'vem do que foi separado no mês anterior' : '' })).join('') || '<div class="empty">Nada ainda.</div>'}
      <button class="addbtn" data-a="add" data-id="income">+ Entrada</button><div class="ltot in"><span>Total de entradas</span><b>${brl(c.totIn)}</b></div></div>
    <div class="lsec"><h3>Saídas do mês</h3>${estRows}${extraEst}
      <button class="addbtn" data-a="add" data-id="expense">+ Saída</button><div class="ltot out"><span>Total de saídas</span><b>${brl(c.totOut)}</b></div></div>
    ${gastosHtml}
    <div class="card res"><div class="rrow"><span>Quanto sobra</span><b class="${c.sobra < 0 ? 'exp' : ''}">${brl(c.sobra)}</b></div>
      <div class="rrow" data-a="reserva"><span>Reserva de segurança <small>(toque para mudar)</small></span><b>${brl(c.reserva)}</b></div></div>
    <div class="gcard ${c.status}"><small>Quanto ainda posso gastar no débito</small><b>${brl(c.debito)}</b><span>${flag}</span></div>
    <div class="gcard ${c.status}"><small>Quanto ainda posso gastar no cartão de crédito</small><b>${brl(c.credito)}</b><span>limite do cartão: ${brl(limite())}</span></div>
    <p class="hint">Débito e cartão são o mesmo dinheiro: não some os dois. Linhas amarelas são estimativas e podem ser editadas.</p>`;
}

/* ---------- dia a dia: saldo previsto na conta, dia por dia ---------- */
const ANCHOR_DEFAULT = { date: '2026-12-27', amount: 0 };   // saldo da conta (Nubank) em 27/12/2026
const anchorOf = () => { const r = S.rows.find(x => x.description === '__saldo'); return r ? { date: r.date, amount: Number(r.amount), id: r.id } : ANCHOR_DEFAULT; };
// 5º dia útil do mês (sem sábado, domingo e feriados nacionais fixos)
const FERIADOS = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '12-25'];
function quintoUtil(m) {
  let n = 0;
  for (let d = 1; d <= 31; d++) {
    const dt = new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, d), w = dt.getDay();
    if (w === 0 || w === 6 || FERIADOS.includes(`${m.slice(5)}-${pad(d)}`)) continue;
    if (++n === 5) return d;
  }
  return 7;
}
const U5 = 'u5';   // 5º dia útil
// respostas da Manu: salário dia 5, adiantamento dia 20, férias dia 9, aluguel/água/luz/fatura dia 11, Goiás dia 12,
// medicamentos, contabilidade, tarifas do banco, inglês, dinheiro separado e consulta no 5º dia útil
const DAY_RULES = [[/^salario/, 5], [/^ferias|^10 dias de ferias/, 9], [/^adiantamento/, 20], [/^separado em/, 1], [/^aluguel|^agua|^luz/, 11],
  [/^fatura do cartao/, 11], [/^separado para viagem/, 12], [/^separado para as contas/, U5], [/^consulta/, U5],
  [/^medicamentos|^contabilidade|^encargos|^pacote|^ingles/, U5]];
const dim = m => new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate();
function dayOf(r) {
  const d = Number(r.date.slice(8));
  if (isGasto(r) || isCofre(r) || d !== 1) return Math.min(d, dim(r.date.slice(0, 7)));
  const t = norm(r.description);
  for (const [re, day] of DAY_RULES) if (re.test(t)) { const mm = r.date.slice(0, 7); return Math.min(day === U5 ? quintoUtil(mm) : day, dim(mm)); }
  return 10;
}
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const UBER_DIA = 32;                                  // R$ 16 de ida + R$ 16 de volta
const SEM_UBER = [['2026-12-31', '2026-12-31'], ['2027-01-11', '2027-01-30']];      // 31/12 sem trabalho; férias de 11 a 30/01
const CARTAO_FECHA = 4, CARTAO_VENCE = 11;
const uberDay = (m, d) => {
  const dt = new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, d), w = dt.getDay(), iso = `${m}-${pad(d)}`;
  return w !== 0 && w !== 6 && !FERIADOS.includes(`${m.slice(5)}-${pad(d)}`) && !SEM_UBER.some(([x, y]) => iso >= x && iso <= y);
};
// mercado: ela faz a compra do mês de uma vez, no primeiro sábado depois de receber (dia 5): R$ 300 no vale e o resto no crédito
const mercadoDia = m => { for (let d = 6; d <= dim(m); d++) if (new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, d).getDay() === 6) return d; return 0; };
const uberDays = m => Array.from({ length: dim(m) }, (_, i) => i + 1).filter(d => uberDay(m, d)).length;
function simulate(opts = {}) {
  const a = anchorOf(); let bal = a.amount; const out = {};
  // Uber, mercado e o resto do dia a dia vão no cartão: cada gasto entra na fatura do dia 11 (fecha dia 4); o dinheiro só sai da conta nesse dia
  const dueAmt = {};
  const dueDet = {};
  const addDue = (iso, v, label, id) => { const m0 = iso.slice(0, 7), mm = Number(iso.slice(8)) <= CARTAO_FECHA ? m0 : addMonths(m0, 1); dueAmt[mm] = (dueAmt[mm] || 0) + v; const d = dueDet[mm] || (dueDet[mm] = []), x = d.find(y => y.n === label && y.id === id); if (x) x.v += v; else d.push({ n: label, v, id }); };
  for (let m = FIRST; m <= LAST; m = addMonths(m, 1)) {
    const c = calc(m);
    EST_CATS.forEach(k => {
      const rest = Math.max(0, c.est[k].eff - c.est[k].spent);
      if (k === 'Mercado') { const dia = mercadoDia(m), iso = `${m}-${pad(dia)}`; if (dia && iso > a.date) addDue(iso, rest, 'Mercado (compra do mês)', c.est[k].line?.id); return; }   // uma compra só, num sábado
      const ok = d => `${m}-${pad(d)}` > a.date && (k === 'Uber' ? uberDay(m, d) : true);
      const nDias = k === 'Uber' ? Array.from({ length: dim(m) }, (_, i) => i + 1).filter(ok).length : dim(m);   // Uber: dias úteis que faltam; o resto: o mês inteiro
      const rate = nDias ? rest / nDias : 0;
      for (let d = 1; d <= dim(m); d++) if (ok(d)) addDue(`${m}-${pad(d)}`, rate, k === 'Uber' ? 'Uber (dias úteis)' : `${k} (estimativa)`, c.est[k].line?.id);
    });
    rowsOf(m).filter(r => isGasto(r) && !isCashGasto(r) && r.date >= a.date).forEach(r => addDue(r.date, Number(r.amount), `${r.description.slice(7)} (${fmtDM(r.date)}) · gasto anotado`, r.id));   // compra de hoje no cartão ainda não está paga
  }
  Object.entries(opts.extraDue || {}).forEach(([mm, v]) => { dueAmt[mm] = (dueAmt[mm] || 0) + v; (dueDet[mm] || (dueDet[mm] = [])).push({ n: 'Compra simulada', v }); });   // simulação: compra extra no cartão
  for (let m = FIRST; m <= LAST; m = addMonths(m, 1)) {
    const n = dim(m), c = calc(m), flows = Array.from({ length: n + 1 }, () => ({ ins: [], outs: [], inV: 0, outV: 0 }));
    const all = rowsOf(m), estLines = new Set(EST_CATS.map(k => c.est[k].line).filter(Boolean));
    all.forEach(r => {
      if (estLines.has(r) || (isGasto(r) && !isCashGasto(r))) return;   // o que vai no cartão entra na fatura
      const d = dayOf(r), f = flows[d], inc = r.type === 'income';
      const v = inc && /^separado em /i.test(r.description) ? prevAuto(m, r) : Number(r.amount);
      if (inc) { f.inV += v; f.ins.push({ n: r.description, v, id: r.id }); } else { f.outV += v; f.outs.push({ n: isGasto(r) ? r.description.slice(7) : r.description, v, id: r.id }); }
      if (isCofre(r)) { const it = (inc ? f.ins : f.outs).slice(-1)[0]; if (it) it.n = `🔒 Cofre ${cofreNome(r)} (${cofreTipo(r)})`; }
    });
    if (dueAmt[m]) {   // as compras novas somam na própria fatura do dia 11
      const f = flows[Math.min(CARTAO_VENCE, n)], det = (dueDet[m] || []).filter(x => x.v > 0.004), fat = f.outs.find(o => /^fatura do cartão/i.test(o.n));
      f.outV += dueAmt[m];
      if (fat) { det.unshift({ n: 'Já lançado na fatura', v: fat.v, id: fat.id }); fat.v += dueAmt[m]; fat.sub = det; } else f.outs.push({ n: 'Fatura do cartão (compras novas)', v: dueAmt[m], sub: det });
    }
    const estOf = () => 0;   // nada do dia a dia sai da conta no dia: tudo vai para a fatura do cartão
    const days = [], reserva = c.reserva;
    for (let d = 1; d <= n; d++) {
      const date = `${m}-${pad(d)}`, f = flows[d], past = date <= a.date;
      const estDay = estOf();
      if (!past) bal += f.inV - f.outV - estDay;
      days.push({ d, date, past, ins: f.ins, outs: f.outs, inV: f.inV, outV: f.outV + (past ? 0 : estDay), est: past ? 0 : estDay, saldo: bal,
        status: past ? 'past' : bal < 0 ? 'bad' : bal < reserva ? 'warn' : 'ok' });
    }
    // diária: o que sobra livre no mês dividido pelos dias que faltam; o que não for gasto num dia soma no dia seguinte
    const extra = Array(n + 1).fill(0);
    all.filter(r => isGasto(r) && !EST_CATS.some(k => norm(k) === norm(gastoCat(r)))).forEach(r => { extra[dayOf(r)] += Number(r.amount); });
    const nFree = days.filter(x => !x.past).length, gross = c.debito + sum(extra), diaria = nFree ? gross / nFree : 0;
    let k = 0, spent = 0;
    days.forEach(x => {
      spent += extra[x.d];
      if (x.past) return;
      k++; x.diaria = diaria; x.acum = diaria * k; x.rest = x.acum - spent; x.extra = extra[x.d];
      x.pode = Math.max(0, Math.min(x.rest, Math.max(0, x.saldo)));
    });
    days.diaria = diaria; days.gross = gross;
    out[m] = days;
  }
  return out;
}
const redDays = days => days.filter(x => x.status === 'bad');

/* ---------- Hoje: a conta dela agora, quanto vai ter em cada dia e quanto pode gastar (lógica do controle do Lahel) ---------- */
const BRADESCO_DEFAULT = 115.80, LIMITE_AMARELO = 200;
const bradescoOf = () => { const r = S.rows.find(x => x.description === '__bradesco'); return r ? Number(r.amount) : BRADESCO_DEFAULT; };
const faixa = v => v < 0 ? 'bad' : v < LIMITE_AMARELO ? 'warn' : 'ok';
const faixaTxt = { bad: 'no vermelho', warn: 'apertado', ok: 'tranquilo' };
const fmtDM = d => `${d.slice(8)}/${d.slice(5, 7)}`;
function hojeInfo() {
  const sim = simulate(), a = anchorOf(); let t = today();
  if (t < FIRST + '-01') t = FIRST + '-01'; if (t > LAST + '-31') t = a.date;
  const m = ym(t), days = sim[m] || [], dayT = days.find(x => x.date === t);
  const saldoHoje = t <= a.date || !dayT ? a.amount : dayT.saldo;
  const futuros = []; Object.keys(sim).sort().forEach(k => sim[k].forEach(x => { if (!x.past && x.date > t) futuros.push(x); }));
  const resto = days.filter(x => !x.past && x.date > t), fimMes = (days.filter(x => !x.past).pop() || { saldo: saldoHoje }).saldo;
  const minMes = resto.reduce((b, x) => (x.saldo < b.saldo ? x : b), { saldo: Infinity, date: t });
  const seguro = resto.length ? Math.max(0, minMes.saldo) : 0;
  const prox30 = futuros.filter(x => x.date <= addDaysISO(t, 30)).reduce((b, x) => (x.saldo < b.saldo ? x : b), { saldo: Infinity, date: t });
  return { sim, a, t, m, days, saldoHoje, fimMes, minMes, seguro, podeDia: resto.length ? seguro / resto.length : 0, restantes: resto.length, prox30, futuros };
}
const addDaysISO = (iso, n) => { const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8)) + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
function saldoChart(days, t) {
  const pts = days.filter(x => !x.past); if (pts.length < 2) return '';
  const W = 320, H = 120, vals = pts.map(x => x.saldo), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = hi - lo || 1;
  const sx = i => 8 + i * (W - 16) / (pts.length - 1), sy = v => 8 + (hi - v) * (H - 16) / span, y0 = sy(0);
  const line = pts.map((x, i) => `${sx(i).toFixed(1)},${sy(x.saldo).toFixed(1)}`).join(' ');
  const ti = pts.findIndex(x => x.date >= t);
  return `<svg class="bars" viewBox="0 0 ${W} ${H}"><rect x="0" y="${y0}" width="${W}" height="${Math.max(0, H - y0)}" fill="rgba(214,69,93,.10)"/><line x1="0" x2="${W}" y1="${y0}" y2="${y0}" stroke="var(--line)"/>
    <polyline points="${line}" fill="none" stroke="var(--brand)" stroke-width="2.2" stroke-linejoin="round"/>${ti >= 0 ? `<circle cx="${sx(ti)}" cy="${sy(pts[ti].saldo)}" r="4" fill="var(--brand)"/>` : ''}</svg>`;
}
function dayLabelFull(x) { return `${pad(x.d)}/${x.date.slice(5, 7)} (${WEEK[new Date(Number(x.date.slice(0, 4)), Number(x.date.slice(5, 7)) - 1, x.d).getDay()]})`; }

/* ---------- quanto posso gastar no cartão: olha a fatura de cada mês e a folga que ela quer manter ---------- */
const FOLGA_DEFAULT = 500;
const folgaOf = () => { const r = S.rows.find(x => x.description === '__folga'); return r ? Number(r.amount) : FOLGA_DEFAULT; };
const invMonthOf = iso => (Number(iso.slice(8)) <= CARTAO_FECHA ? iso.slice(0, 7) : addMonths(iso.slice(0, 7), 1));
function creditoInfo(h) {
  const t = h.t, folga = folgaOf(), baseSim = h.sim;
  const um = (m, quando) => {
    if (m < FIRST || m > LAST) return null;
    const c = calc(m);
    // compras no cartão já anotadas: contam na fatura em que caem, não no mês em que foram feitas
    const cartao = S.rows.filter(r => isGasto(r) && !isCashGasto(r));
    const ajuste = sum(cartao.filter(r => invMonthOf(r.date) === m && r.date.slice(0, 7) !== m), r => r.amount) - sum(cartao.filter(r => invMonthOf(r.date) !== m && r.date.slice(0, 7) === m), r => r.amount);
    const sobraFat = c.sobra - ajuste, piso = Math.max(folga, c.reserva), pode = Math.max(0, Math.floor((sobraFat - piso) / 10) * 10);
    // com essa compra, algum dia a conta fica negativa só por causa dela?
    const sim2 = simulate({ extraDue: { [m]: pode } }), novos = [];
    Object.keys(sim2).sort().forEach(k => { if (k >= m) sim2[k].forEach((x, i) => { if (!x.past && x.saldo < 0 && baseSim[k][i].saldo >= 0) novos.push(x); }); });
    return { m, quando, c, sobraFat, piso, pode, fim: sobraFat - pode, vence: `${CARTAO_VENCE}/${m.slice(5)}`, novos };
  };
  const mA = invMonthOf(t);
  return { folga, hoje: um(mA, `até ${CARTAO_FECHA}/${addMonths(mA, mA === t.slice(0, 7) ? 0 : 0).slice(5)}`), depois: um(addMonths(mA, 1), 'depois do fechamento') };
}
function viewHoje() {
  const h = hojeInfo(), f = faixa(h.saldoHoje), sel = S.diaX || addDaysISO(h.t, 7);
  const alert = h.prox30.saldo < 0 && h.prox30.saldo !== Infinity
    ? `<div class="dsum bad"><b>🔴 Saldo no vermelho previsto</b><span>O menor saldo dos próximos 30 dias é ${brl(h.prox30.saldo)}, em ${fmtDM(h.prox30.date)}. Veja a aba Dias.</span></div>`
    : `<div class="dsum ok"><b>🟢 Sem dia no vermelho nos próximos 30 dias</b><span>O menor saldo previsto é ${brl(h.prox30.saldo === Infinity ? h.saldoHoje : h.prox30.saldo)}.</span></div>`;
  const prox = h.futuros.filter(x => x.date <= addDaysISO(h.t, 10) && (x.ins.length || x.outs.length));
  const proxHtml = prox.length ? prox.map(x => [...x.ins.map(i => `<div class="lrow" ${i.id ? `data-a="edit" data-id="${i.id}"` : ''}><div class="ld"><b>${esc(i.n)}</b><small>${dayLabelFull(x)} · entra</small></div><span class="lv inc">${brl(i.v)}</span></div>`), ...x.outs.map(i => `<div class="lrow" ${i.id ? `data-a="edit" data-id="${i.id}"` : ''}><div class="ld"><b>${esc(i.n)}</b><small>${dayLabelFull(x)} · sai</small></div><span class="lv">${brl(i.v)}</span></div>`)].join('')).join('') : '<div class="empty">Nada previsto nos próximos 10 dias.</div>';
  const a = h.a;
  return `<div class="top"><h1>Olá, Manu</h1></div>
    <div class="gcard ${f}"><small>Na conta hoje (Nubank)</small><b>${brl(h.saldoHoje)}</b><span>${faixaTxt[f]}${h.t <= a.date ? ` · saldo de ${fmtDM(a.date)}` : ' · saldo previsto para hoje'} · fim do mês: ${brl(h.fimMes)}</span></div>
    <div class="card res"><div class="rrow"><span>🔒 Bradesco <small>(reserva, não mexer)</small></span><b>${brl(bradescoOf())}</b></div></div>
    <button class="bigadd" data-a="quick">➕ Anotar gasto</button>
    ${alert}
    <div class="card"><h3>☀️ Resumo do dia</h3><p class="brief">${textoBomDia(h, creditoInfo(h)).map(esc).join('<br>')}</p></div>
    ${creditoCard(h)}
    <div class="duo"><div class="big"><small>Pode gastar por dia</small><b class="${h.podeDia > 0 ? 'inc' : 'exp'}">${brl(h.podeDia)}</b></div>
      <div class="big"><small>Menor saldo no mês</small><b class="${h.minMes.saldo < 0 ? 'exp' : ''}">${h.minMes.saldo === Infinity ? '–' : brl(h.minMes.saldo)}</b></div></div>
    <p class="hint" style="margin-top:-6px">"Pode gastar por dia" é o que dá para gastar a mais, por dia, até o fim do mês sem a conta ficar negativa. O Uber e o mercado já estão contados.</p>
    <div class="lsec"><h3>Quanto vou ter no dia…</h3>
      <div style="padding:6px 0 14px"><input type="date" id="diaX" value="${sel}" min="${h.a.date}" max="${LAST}-31"></div><div id="diaXout">${diaXHtml(h, sel)}</div></div>
    <div class="card"><h3>Saldo previsto nos próximos 30 dias</h3>${saldoChart([{ date: h.t, saldo: h.saldoHoje, past: false }, ...h.futuros.filter(x => x.date <= addDaysISO(h.t, 30))], h.t)}<small>Abaixo da linha cinza, a conta fica no vermelho.</small></div>
    <div class="lsec"><h3>Próximos 10 dias</h3>${proxHtml}</div>
    ${ultimosGastos()}`;
}
function ultimosGastos() {
  const l = S.rows.filter(isGasto).sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id))).slice(0, 6);
  if (!l.length) return '';
  return `<div class="lsec"><h3>Últimos gastos que anotei</h3>${l.map(g => `<div class="lrow" data-a="edit" data-id="${g.id}"><div class="ld"><b>${esc(g.description.slice(7))}</b><small>${fmtDM(g.date)} · ${isCashGasto(g) ? '🏦 saiu do saldo' : '💳 no cartão'}</small></div><span class="lv">${brl(g.amount)}</span></div>`).join('')}</div>`;
}

function textoBomDia(h, ci) {
  const hr = new Date().getHours(), saud = hr < 12 ? 'Bom dia' : hr < 18 ? 'Boa tarde' : 'Boa noite', dt = new Date(Number(h.t.slice(0, 4)), Number(h.t.slice(5, 7)) - 1, Number(h.t.slice(8)));
  const sem = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'][dt.getDay()], L = [];
  L.push(`${saud}, Manu! Hoje é ${sem}, ${fmtDM(h.t)}.`);
  L.push(`Na conta (Nubank): ${brl(h.saldoHoje)} (${faixaTxt[faixa(h.saldoHoje)]}).`);
  const lim = addDaysISO(h.t, 7), prox = h.futuros.filter(x => x.date <= lim), sai = sum(prox.flatMap(x => x.outs), o => o.v), ent = sum(prox.flatMap(x => x.ins), o => o.v);
  L.push(prox.some(x => x.ins.length || x.outs.length) ? `Nos próximos 7 dias: entram ${brl(ent)} e saem ${brl(sai)}.` : 'Nos próximos 7 dias: nada previsto.');
  const proxFat = h.futuros.find(x => x.outs.some(o => /^fatura do cartão/i.test(o.n)));
  if (proxFat) { const f = proxFat.outs.find(o => /^fatura do cartão/i.test(o.n)); L.push(`Próxima fatura do cartão: ${brl(f.v)}, dia ${fmtDM(proxFat.date)}.`); }
  if (h.prox30.saldo < 0 && h.prox30.saldo !== Infinity) L.push(`Atenção: o menor saldo dos próximos 30 dias é ${brl(h.prox30.saldo)}, em ${fmtDM(h.prox30.date)}.`);
  else L.push('Os próximos 30 dias não têm dia no vermelho.');
  if (ci.hoje) L.push(ci.hoje.pode > 0 ? `No cartão dá para gastar até ${brl(ci.hoje.pode)} agora, mantendo ${brl(ci.hoje.piso)} de folga.` : 'No cartão, melhor não gastar a mais agora: não sobra além da folga.');
  const cf = cofresList().filter(c => c.hoje > 0); if (cf.length) L.push(`Guardado nos cofres: ${brl(sum(cf, c => c.hoje))}.`);
  return L;
}
function creditoCard(h) {
  const ci = creditoInfo(h), linha = (x, titulo) => !x ? '' : `<div class="gline2"><div><b>${titulo}</b><small>fatura de ${monthName(x.m).split(' de ')[0].toLowerCase()} (vence ${x.vence})</small></div><span class="gv ${x.pode > 0 ? '' : 'zero'}">${brl(x.pode)}</span></div>
    <small class="gnote">${x.pode > 0 ? `Se gastar tudo isso, ${monthName(x.m).split(' de ')[0].toLowerCase()} termina com ${brl(x.fim)} de sobra.` : `Sem espaço: a sobra de ${monthName(x.m).split(' de ')[0].toLowerCase()} é ${brl(x.sobraFat)} e você quer manter ${brl(x.piso)}.`}${x.novos.length ? ` ⚠️ Mas a conta ficaria negativa a partir do dia ${fmtDM(x.novos[0].date)} por causa dessa compra.` : ''}</small>`;
  return `<div class="card credit"><h3>💳 Quanto posso gastar no cartão de crédito</h3>
    ${linha(ci.hoje, 'Hoje, até o fechamento (dia 4)')}${linha(ci.depois, 'Se comprar depois do dia 4')}
    <div class="soft" style="margin:10px 0 0"><span>Folga que quero manter por mês</span><b>${brl(ci.folga)}</b></div><button class="linkbtn" data-a="folga">Mudar a folga</button></div>`;
}
function diaXHtml(h, iso) {
  const m = ym(iso), x = (h.sim[m] || []).find(d => d.date === iso);
  if (!x) return '<div class="empty">Escolha uma data de dezembro de 2026 a dezembro de 2027.</div>';
  if (x.past) return `<div class="empty">Esse dia já passou. O saldo certo é o do banco.</div>`;
  const f = faixa(x.saldo), items = [...x.ins.map(i => `<span class="n pl">+ ${esc(i.n)} ${brl(i.v)}</span>`), ...x.outs.map(i => `<span class="n mi">− ${esc(i.n)} ${brl(i.v)}</span>`)].join('');
  return `<div class="dsum ${f === 'ok' ? 'ok' : 'bad'}" style="margin:0"><b>${dayLabelFull(x)}: ${brl(x.saldo)}</b><span>${faixaTxt[f]}${items ? '' : ' · só o dia a dia (Uber e mercado)'}</span></div><div class="dm" style="padding:8px 2px 12px">${items}</div>`;
}

/* ---------- cofres: dinheiro guardado (não é gasto) ---------- */
function cofresList() {
  const defs = S.rows.filter(r => r.description.startsWith('__cofre|')).map(r => ({ nome: r.description.slice(8), meta: Number(r.amount), id: r.id }));
  const nomes = new Set(defs.map(d => d.nome)); S.rows.filter(isCofre).forEach(r => nomes.add(cofreNome(r)));
  const t = today();
  return [...nomes].map(nome => {
    const d = defs.find(x => x.nome === nome), mv = S.rows.filter(r => isCofre(r) && cofreNome(r) === nome).sort((a, b) => a.date.localeCompare(b.date));
    const sgn = r => (cofreTipo(r) === 'guardar' ? 1 : -1) * Number(r.amount);
    return { nome, def: d, meta: d ? d.meta : 0, mv, hoje: sum(mv.filter(r => r.date <= t), sgn), previsto: sum(mv, sgn) };
  });
}
function viewCofres() {
  const l = cofresList();
  const cards = l.map(c => { const pct = c.meta > 0 ? Math.min(100, Math.max(0, c.previsto / c.meta * 100)) : 0; return `<div class="card cofre"><div class="rrow"><span>🔒 <b>${esc(c.nome)}</b></span><b>${brl(c.hoje)}</b></div>
    <small>guardado hoje · previsto ${brl(c.previsto)}${c.meta > 0 ? ` · meta ${brl(c.meta)}` : ''}</small>${c.meta > 0 ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
    <div class="mvl">${c.mv.map(r => `<div class="lrow" data-a="edit" data-id="${r.id}"><div class="ld"><b>${cofreTipo(r) === 'guardar' ? '➕ Guardar' : '➖ Retirar'}</b><small>${fmtDM(r.date)}</small></div><span class="lv">${brl(r.amount)}</span></div>`).join('') || '<small>Nenhum movimento ainda.</small>'}</div>
    <div class="actions"><button class="btn sec" data-a="cofre-mov" data-id="guardar|${esc(c.nome)}">Guardar</button><button class="btn sec" data-a="cofre-mov" data-id="retirar|${esc(c.nome)}">Retirar</button></div></div>`; }).join('');
  return `<div class="top"><button class="linkbtn" data-a="goto" data-id="mais">‹ Voltar</button><h1>Cofres</h1></div>
    <p class="hint" style="margin-top:0">Dinheiro que ela guarda para um fim (viagem, contas do mês seguinte). Guardar tira da conta na data escolhida; retirar devolve.</p>
    ${cards || '<div class="card empty">Nenhum cofre ainda.</div>'}<button class="btn block" data-a="cofre-new">+ Novo cofre</button>`;
}
function cofreMovForm(tipo, nome) {
  return `<h2>${tipo === 'guardar' ? 'Guardar em' : 'Retirar de'} ${esc(nome)}</h2><form data-form="cofremov" data-tipo="${tipo}" data-nome="${esc(nome)}">
    <label>Valor</label><input name="amount" inputmode="decimal" placeholder="0,00" required autofocus>
    <label>Dia</label><input type="date" name="data" value="${today()}" min="${FIRST}-01" max="${LAST}-31">
    <small>${tipo === 'guardar' ? 'Sai da conta nesse dia e vai para o cofre.' : 'Volta para a conta nesse dia.'} Se for hoje ou antes, o saldo da conta já muda agora.</small>
    <div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar</button></div></form>`;
}
// muda o saldo da conta agora (movimento de hoje ou do passado já aconteceu)
async function ajustaSaldo(delta) {
  const novo = round2(hojeInfo().saldoHoje + delta), r = S.rows.find(x => x.description === '__saldo'), d = today();
  await chk(r ? sb.from('transactions').update({ amount: novo, date: d }).eq('id', r.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__saldo', novo, d)));
}
function viewDias() {
  const m = S.month, days = simulate()[m], red = redDays(days), a = anchorOf();
  const lvl = x => x.past ? '' : x.status;
  const summary = red.length
    ? `<div class="dsum bad"><b>🔴 ${red.length} ${red.length > 1 ? 'dias' : 'dia'} no vermelho</b><span>${red.length > 1 ? `de ${pad(red[0].d)} a ${pad(red[red.length - 1].d)}` : `dia ${pad(red[0].d)}`}: o saldo da conta fica negativo. Pior saldo: ${brl(Math.min(...red.map(x => x.saldo)))}</span></div>`
    : `<div class="dsum ok"><b>🟢 Nenhum dia no vermelho</b><span>${days.every(x => x.past) ? 'Mês já passou.' : 'O saldo da conta fica positivo o mês todo.'}</span></div>`;
  const rows = days.map(x => {
    // cada conta numa linha, com o nome e o valor dela
    const items = [...x.ins.map(t => `<div class="it pl" ${t.id ? `data-a="edit" data-id="${t.id}"` : ''}><span>+ ${esc(t.n)}</span><b>${brl(t.v)}</b></div>`), ...x.outs.map(t => `<div class="it mi" ${t.id ? `data-a="edit" data-id="${t.id}"` : ''}><span>− ${esc(t.n)}</span><b>${brl(t.v)}</b></div>${(t.sub || []).map(q => `<div class="it sub" ${q.id ? `data-a="edit" data-id="${q.id}"` : ''}><span>↳ ${esc(q.n)}</span><b>${brl(q.v)}</b></div>`).join('')}`)].join('');
    const dow = WEEK[new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, x.d).getDay()];
    return `<div class="drow ${lvl(x)} ${x.past ? 'past' : ''}"><div class="dd" data-a="add-dia" data-id="${x.date}"><b>${pad(x.d)}</b><small>${dow}</small><small class="plus">＋</small></div>
      <div class="dm">${x.past ? '<small>já passou</small>' : items || '<small>sem movimento</small>'}</div>
      <b class="ds">${x.past ? '—' : brl(x.saldo)}</b></div>`;
  }).join('');
  if (S.detail) return viewDetalhe();
  return `<div class="top"><h1>Dia a dia</h1></div>${monthNav()}<button class="btn block" data-a="detail" style="margin-bottom:12px">📋 Detalhar: planilha dia a dia e quanto posso gastar por dia</button>${summary}
    <div class="card dtab"><div class="dhead"><span>Dia</span><span>Saídas e entradas (cada conta e o valor)</span><span>Na conta</span></div>${rows}</div>
    <p class="hint">Saldo previsto na conta, começando com ${brl(a.amount)} em ${a.date.slice(8)}/${a.date.slice(5, 7)}. Uber e mercado vão no cartão e saem da conta junto com a fatura, no dia 11. Vermelho: saldo negativo. Amarelo: abaixo da reserva de segurança. <a href="#" data-a="saldo">Acertar o saldo de hoje</a></p>`;
}

function viewDetalhe() {
  const m = S.month, days = simulate()[m], t = today(), a = anchorOf();
  const cell = (list, cls) => list.length ? list.map(i => `<div class="${cls}" ${i.id ? `data-a="edit" data-id="${i.id}"` : ''}>${esc(i.n)} <b>${brl(i.v)}</b></div>${(i.sub || []).map(q => `<div class="sub" ${q.id ? `data-a="edit" data-id="${q.id}"` : ''}>↳ ${esc(q.n)} <b>${brl(q.v)}</b></div>`).join('')}`).join('') : '<span class="mut">–</span>';
  const hoje = days.find(x => x.date === t), amanha = hoje && days.find(x => x.d === hoje.d + 1 && !x.past);
  const card = hoje && !hoje.past
    ? `<div class="gcard ${hoje.pode > 0 ? 'ok' : 'bad'}"><small>Hoje (${pad(hoje.d)}/${m.slice(5)}) você pode gastar</small><b>${brl(hoje.pode)}</b><span>${hoje.pode > 0 ? `Diária do mês: ${brl(hoje.diaria)}. Se não gastar nada hoje, amanhã serão ${brl(amanha ? Math.max(0, Math.min(amanha.rest + hoje.extra, Math.max(0, amanha.saldo + hoje.extra))) : 0)}.` : 'O saldo da conta está curto hoje: segure os gastos extras.'}</span></div>` : '';
  const free = days.filter(x => !x.past).length;
  const info = `<div class="dsum ${days.diaria > 0 ? 'ok' : 'bad'}"><b>Diária do mês: ${brl(days.diaria)}</b><span>${free ? `Sobra livre de ${brl(days.gross)} ÷ ${free} dias. O que você não gastar num dia soma no seguinte.` : 'Mês já passou.'}</span></div>`;
  const rows = days.map(x => `<tr class="${x.past ? 'past' : x.status}"><td class="sticky" data-a="add-dia" data-id="${x.date}"><b>${pad(x.d)}</b> <small>${WEEK[new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, x.d).getDay()]}</small></td>
      <td>${x.past ? '<span class="mut">já passou</span>' : cell(x.ins, 'pl')}</td><td>${x.past ? '' : cell(x.outs, 'mi')}</td>
      <td class="num">${x.past ? '' : x.est ? '−' + brl(x.est) : '–'}</td><td class="num"><b>${x.past ? '—' : brl(x.saldo)}</b></td>
      <td class="num">${x.past ? '' : brl(x.diaria)}</td><td class="num"><b>${x.past ? '' : brl(x.pode)}</b>${x.past || !x.extra ? '' : `<small> gastei ${brl(x.extra)}</small>`}</td></tr>`).join('');
  return `<div class="top"><button class="linkbtn" data-a="detail-off">‹ Voltar</button><h1>Detalhe dia a dia</h1></div>${monthNav()}${card}${info}
    <div class="card dwrap"><table class="dtbl"><thead><tr><th class="sticky">Dia</th><th>Entradas</th><th>Saídas (contas)</th><th>Dia a dia</th><th>Saldo</th><th>Diária</th><th>Pode gastar</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint"><b>Dia a dia</b> é a estimativa de Uber, mercado etc. espalhada pelos dias. <b>Saldo</b> é o saldo previsto na conta. <b>Diária</b> é o livre do mês dividido pelos dias. <b>Pode gastar</b> é a diária acumulada (o que não gastou antes soma), limitada ao saldo da conta. Parte de ${brl(a.amount)} em ${a.date.slice(8)}/${a.date.slice(5, 7)}.</p>`;
}
function viewTodos() {
  const sim = simulate(), ms = []; for (let m = FIRST; m <= LAST; m = addMonths(m, 1)) ms.push(m);
  return `<div class="top"><h1>Todos os meses</h1></div><div class="card tbl">
    <div class="thead"><span>Mês</span><span>Entra</span><span>Sai</span><span>Débito</span><span>Dias 🔴</span></div>
    ${ms.map(m => { const c = calc(m), r = redDays(sim[m]).length; return `<div class="trow ${c.status}" data-a="open-month" data-id="${m}"><span><i></i>${shortName(m)}</span><span>${brl(c.totIn)}</span><span>${brl(c.totOut)}</span><b>${brl(c.debito)}</b><span class="rd ${r ? 'bad' : ''}">${r || '–'}</span></div>`; }).join('')}</div>
    <p class="hint">Verde: sobra. Amarelo: fecha, sem folga. Vermelho: não fecha. "Dias 🔴" são os dias em que o saldo da conta fica negativo. Toque num mês para abrir; a aba Dias mostra cada dia.</p>`;
}
function viewMais() {
  return `<div class="top"><h1>Mais</h1></div>
    <div class="card"><div class="menuitem" data-a="saldo"><div><b>Saldo na conta hoje</b><small>${brl(anchorOf().amount)} em ${anchorOf().date.slice(8)}/${anchorOf().date.slice(5, 7)} · acerte quando olhar o banco</small></div>›</div>
      <div class="menuitem" data-a="goto" data-id="cofres"><div><b>🔒 Cofres</b><small>Dinheiro guardado: ${brl(sum(cofresList(), c => c.hoje))} hoje</small></div>›</div>
      <div class="menuitem" data-a="goto" data-id="todos"><div><b>📊 Todos os meses</b><small>Entra, sai, débito e dias no vermelho de cada mês</small></div>›</div>
      <div class="menuitem" data-a="folga"><div><b>Folga que quero manter por mês</b><small>${brl(folgaOf())} · o app só deixa gastar no cartão o que passar disso</small></div>›</div>
      <div class="menuitem" data-a="limit"><div><b>Limite do cartão</b><small>${brl(limite())}</small></div>›</div>
      <div class="menuitem" data-a="import"><div><b>Importar da planilha (Excel)</b><small>Atualiza entradas, saídas e reservas dos meses que estiverem na planilha</small></div>›</div></div>
    <input type="file" id="xlsxfile" accept=".xlsx,.xls" hidden>
    <div class="card"><small>${esc(S.user.email)}</small><div class="actions"><button class="btn danger" data-a="logout">Sair</button></div></div>`;
}
function viewVazio() {
  return `<div class="top"><h1>Olá, Manu</h1></div><div class="card"><h3>Primeiro acesso</h3><p>Escolha a planilha do Excel (com uma aba por mês, de dezembro de 2026 a dezembro de 2027). Os dados antigos do app não são apagados.</p><button class="btn block" data-a="import">Escolher a planilha</button><input type="file" id="xlsxfile" accept=".xlsx,.xls" hidden></div>`;
}
const NAV = [['hoje', '🏠', 'Hoje'], ['mes', '📅', 'Mês'], ['quick', '+', 'Anotar gasto'], ['dias', '🗓️', 'Dias'], ['mais', '⋯', 'Mais']];
function render() {
  const app = $('#app');
  if (!sb) { app.innerHTML = '<div class="login"><h1>Falta configurar</h1></div>'; return; }
  if (!S.user) return renderLogin();
  if (!S.loaded) { app.innerHTML = '<div class="login"><p>Carregando…</p></div>'; return; }
  const body = !S.rows.length ? viewVazio() : ({ hoje: viewHoje, mes: viewMes, dias: viewDias, todos: viewTodos, cofres: viewCofres, mais: viewMais }[S.view])();
  app.innerHTML = `<div class="shell"><nav class="nav"><div class="brand">💚 Finanças</div>${NAV.map(([v, i, l]) => v === 'quick' ? `<button class="quick" data-a="quick"><span>${i}</span>${l}</button>` : `<button class="${S.view === v ? 'on' : ''}" data-a="goto" data-id="${v}"><span>${i}</span>${l}</button>`).join('')}</nav><main class="main">${body}</main></div>`;
}
function renderLogin() {
  $('#app').innerHTML = `<div class="login"><h1>💚 Finanças da Manu</h1><p>Entre para ver suas finanças em qualquer aparelho.</p>
    <form data-form="login"><label>E-mail</label><input name="email" type="email" required autocomplete="username"><label>Senha</label><input name="password" type="password" required autocomplete="current-password">
    <div class="err">${esc(S.authErr)}</div><div class="actions"><button class="btn">Entrar</button></div></form></div>`;
}

/* ---------- formulários ---------- */
function lineForm(r, type, opts = {}) {
  const t = r?.type || type || 'expense', m = r ? r.date.slice(0, 7) : (opts.month || S.month), day = r ? dayOf(r) : (opts.day || 10);
  const special = r && (isGasto(r) || isCofre(r)), auto = r && /^separado em /i.test(r.description);
  const meses = []; for (let k = FIRST; k <= LAST; k = addMonths(k, 1)) meses.push(k);
  return `<h2>${r ? 'Editar' : 'Adicionar'}</h2><form data-form="line" data-id="${r?.id || ''}">
    <div class="qacc"><label class="qc"><input type="radio" name="type" value="income" ${t === 'income' ? 'checked' : ''}><span>💚<b>Entrada</b></span></label><label class="qc"><input type="radio" name="type" value="expense" ${t !== 'income' ? 'checked' : ''}><span>🔻<b>Saída</b></span></label></div>
    <label>Descrição</label><input name="description" value="${esc(r ? (special ? r.description.slice(7) : r.description) : '')}" required>
    <div class="two"><div><label>Valor</label><input name="amount" inputmode="decimal" placeholder="0,00" value="${r ? String(r.amount).replace('.', ',') : ''}" required></div>
    <div><label>Dia do mês</label><input name="day" type="number" min="1" max="31" value="${day}" required></div></div>
    <label>Mês</label><select name="month">${meses.map(k => `<option value="${k}" ${k === m ? 'selected' : ''}>${monthName(k)}</option>`).join('')}</select>
    ${auto ? '<small>O valor desta entrada vem do que foi separado no mês anterior.</small>' : ''}
    ${special ? '<small>Gasto anotado: se for do saldo, o valor já foi descontado da conta quando você anotou.</small>' : `<label class="check"><input type="checkbox" name="rep"> ${r ? 'Aplicar também aos meses seguintes (mesmo nome)' : 'Repetir em todos os meses até dezembro de 2027'}</label>`}
    <div class="actions">${r ? '<button type="button" class="btn danger" data-a="del" data-id="' + r.id + '">Excluir</button>' : ''}<button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar</button></div></form>`;
}
const QCATS = [['Uber', '🚕'], ['Mercado', '🛒'], ['Roupas e calçados', '👟'], ['Coisas de casa', '🛋️'], ['Remédios e consultas', '💊'], ['Outro', '📦']];
function quickForm() {
  let last = '', pay = 'cartao'; try { last = localStorage.getItem('qcat') || ''; pay = localStorage.getItem('qpay') || 'cartao'; } catch { }
  return `<h2>Anotar gasto</h2><form data-form="quick">
    <input class="bigamt" name="amount" inputmode="decimal" placeholder="R$ 0,00" required autofocus autocomplete="off">
    <div class="qacc"><label class="qc"><input type="radio" name="pay" value="cartao" ${pay === 'cartao' ? 'checked' : ''}><span>💳<b>No cartão de crédito</b></span></label><label class="qc"><input type="radio" name="pay" value="saldo" ${pay === 'saldo' ? 'checked' : ''}><span>🏦<b>Do saldo (Pix, débito)</b></span></label></div>
    <div class="qgrid">${QCATS.map(([n, i], k) => `<label class="qc"><input type="radio" name="cat" value="${n}" ${(last ? last === n : k === 0) ? 'checked' : ''}><span>${i}<b>${n}</b></span></label>`).join('')}</div>
    <div id="parcBox" ${pay === 'cartao' ? '' : 'hidden'}><label>Parcelou? Em quantas vezes</label>
      <select name="parc">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 18, 24].map(n => `<option value="${n}">${n === 1 ? 'À vista (1x)' : n + 'x'}</option>`).join('')}</select><small id="parcInfo">O valor digitado é o <b>total da compra</b>. Cada parcela cai numa fatura.</small></div>
    <label>Em que dia?</label><input type="date" name="data" value="${today()}" min="${FIRST}-01" max="${LAST}-31">
    <input name="note" placeholder="Anotação (ex.: Pix para o João)" autocomplete="off" style="margin-top:10px">
    <small>No cartão: a 1ª parcela entra na fatura do dia escolhido e as outras nas faturas seguintes. Do saldo: se for hoje ou antes, desconta agora; se for dia futuro, fica agendado e desconta só nesse dia.</small>
    <div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar gasto</button></div></form>`;
}

/* ---------- excluir ---------- */
async function deleteLine(id) {
  const r = S.rows.find(x => x.id === id); if (!r) return;
  const nome = isGasto(r) || isCofre(r) ? r.description.slice(7) : r.description;
  if (!confirm(`Excluir "${nome}" (${brl(r.amount)}) de ${monthName(r.date.slice(0, 7))}?`)) return;
  const ids = [id];
  const later = isGasto(r) || isCofre(r) || isSpecial(r) ? [] : S.rows.filter(x => !isSpecial(x) && !isGasto(x) && x.id !== id && x.type === r.type && x.description === r.description && x.date.slice(0, 7) > r.date.slice(0, 7));
  if (later.length && confirm(`Excluir também dos ${later.length} meses seguintes?\n\nOK = este mês e todos os seguintes\nCancelar = só este mês`)) ids.push(...later.map(x => x.id));
  const mp = isGasto(r) && r.description.match(/^(.*) \((\d+)\/(\d+)\)$/);
  if (mp) {
    const irmas = S.rows.filter(x => isGasto(x) && x.id !== id && x.description.startsWith(mp[1] + ' (') && new RegExp(`\\(\\d+/${mp[3]}\\)$`).test(x.description));
    if (irmas.length && confirm(`Essa compra foi parcelada em ${mp[3]}x.\n\nOK = excluir todas as parcelas\nCancelar = só esta parcela`)) ids.push(...irmas.map(x => x.id));
  }
  const devolve = isCashGasto(r) && confirm(`Esse gasto saiu do saldo. Devolver ${brl(r.amount)} ao saldo da conta?`);
  return run((async () => {
    for (let i = 0; i < ids.length; i += 50) await chk(sb.from('transactions').delete().in('id', ids.slice(i, i + 50)));
    if (devolve) {
      const sr = S.rows.find(x => x.description === '__saldo'), novo = round2((sr ? Number(sr.amount) : anchorOf().amount) + Number(r.amount));
      await chk(sr ? sb.from('transactions').update({ amount: novo }).eq('id', sr.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__saldo', novo, today())));
    }
  })(), ids.length > 1 ? `${ids.length} linhas excluídas` : 'Excluído');
}

/* ---------- gravação ---------- */
async function run(p, ok) {
  try { await p; await fetchRows(); closeModal(); render(); if (ok) toast(ok); }
  catch (e) { console.error(e); toast('Erro: ' + (e.message || e)); }
}
const chk = async q => { const { error } = await q; if (error) throw error; };
async function submitForm(form) {
  const f = Object.fromEntries(new FormData(form)), kind = form.dataset.form;
  if (kind === 'login') {
    const { error } = await sb.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    if (error) { S.authErr = 'E-mail ou senha incorretos.'; return renderLogin(); }
    S.authErr = ''; return boot();
  }
  if (kind === 'line') {
    const v = parseMoney(f.amount), id = form.dataset.id, type = f.type === 'income' ? 'income' : 'expense', desc = f.description.trim();
    if (!(v >= 0) || !desc) return toast('Confira a descrição e o valor');
    const month = f.month && f.month >= FIRST && f.month <= LAST ? f.month : S.month;
    const dateFor = mm => `${mm}-${pad(Math.min(dim(mm), Math.max(1, parseInt(f.day) || 1)))}`;
    const cur = id ? S.rows.find(x => x.id === id) : null;
    const prefix = cur && (isGasto(cur) || isCofre(cur)) ? cur.description.slice(0, 7) : '';
    if (cur) {
      const orig = cur.description, origM = cur.date.slice(0, 7);
      return run((async () => {
        await chk(sb.from('transactions').update({ description: prefix + desc, amount: round2(v), date: dateFor(month), type }).eq('id', id));
        if (f.rep && !prefix) {
          const later = S.rows.filter(x => !isSpecial(x) && !isGasto(x) && x.id !== id && x.type === cur.type && !isCofre(x) && x.description === orig && x.date.slice(0, 7) > origM);
          for (const x of later) await chk(sb.from('transactions').update({ description: desc, amount: round2(v), date: dateFor(x.date.slice(0, 7)), type }).eq('id', x.id));
        }
      })(), 'Salvo');
    }
    const rows = [newRow(month, type, desc, v, dateFor(month))];
    if (f.rep) for (let mm = addMonths(month, 1); mm <= LAST; mm = addMonths(mm, 1)) rows.push(newRow(mm, type, desc, v, dateFor(mm)));
    return run(insertRows(rows), rows.length > 1 ? `Adicionado em ${rows.length} meses` : 'Adicionado');
  }
  if (kind === 'quick') {
    const v = parseMoney(f.amount); if (!(v > 0)) return toast('Informe o valor');
    const pay = f.pay === 'saldo' ? 'saldo' : 'cartao', cat = f.cat || 'Outro';
    try { localStorage.setItem('qcat', cat); localStorage.setItem('qpay', pay); } catch { }
    let d = f.data && /^\d{4}-\d{2}-\d{2}$/.test(f.data) ? f.data : today();
    if (ym(d) < FIRST) d = `${FIRST}-01`; if (ym(d) > LAST) d = `${LAST}-28`;
    const mm = ym(d), futuro = d > today();
    const nParc = pay === 'cartao' ? Math.max(1, Math.min(24, parseInt(f.parc) || 1)) : 1, base = `${pay === 'saldo' ? 'Saldo' : 'Gasto'}: ${cat}${f.note?.trim() ? ' · ' + f.note.trim() : ''}`;
    const desc = nParc > 1 ? `${base} (1/${nParc})` : base;
    if (nParc > 1) {
      const each = round2(v / nParc), rows = [];
      for (let k = 0; k < nParc; k++) {
        const mk_ = addMonths(mm, k); if (mk_ > LAST) break;
        rows.push(newRow(mk_, 'expense', `${base} (${k + 1}/${nParc})`, k === nParc - 1 ? round2(v - each * (nParc - 1)) : each, `${mk_}-${pad(Math.min(Number(d.slice(8)), dim(mk_)))}`));
      }
      return run(insertRows(rows), `${rows.length} parcelas anotadas no cartão ✓${rows.length < nParc ? ' (as que passam de dez/2027 ficaram de fora)' : ''}`);
    }
    return run((async () => {
      const desconta = pay === 'saldo' && !futuro ? round2(hojeInfo().saldoHoje - v) : null;   // hoje ou passado: já saiu da conta
      await chk(sb.from('transactions').insert(newRow(mm, 'expense', desc, v, d)));
      if (desconta !== null) { const r = S.rows.find(x => x.description === '__saldo'); await chk(r ? sb.from('transactions').update({ amount: desconta, date: today() }).eq('id', r.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__saldo', desconta, today()))); }
    })(), pay === 'saldo' ? (futuro ? `Pix agendado para ${fmtDM(d)} ✓` : 'Gasto anotado e descontado do saldo ✓') : `Gasto no cartão anotado (${fmtDM(d)}) ✓`);
  }
  if (kind === 'cofre') {
    const nome = f.nome.trim(), meta = parseMoney(f.meta); if (!nome) return toast('Dê um nome ao cofre');
    return run(chk(sb.from('transactions').insert(newRow('2000-01', 'expense', `__cofre|${nome}`, meta, '2000-01-01'))), 'Cofre criado');
  }
  if (kind === 'cofremov') {
    const v = parseMoney(f.amount); if (!(v > 0)) return toast('Informe o valor');
    const tipo = form.dataset.tipo, nome = form.dataset.nome; let d = f.data || today(); if (ym(d) < FIRST) d = `${FIRST}-01`; if (ym(d) > LAST) d = `${LAST}-28`;
    const agora = d <= today();
    return run((async () => {
      await chk(sb.from('transactions').insert(newRow(ym(d), tipo === 'guardar' ? 'expense' : 'income', `Cofre: ${nome} · ${tipo}`, v, d)));
      if (agora) await ajustaSaldo(tipo === 'guardar' ? -v : v);
    })(), tipo === 'guardar' ? `Guardado no cofre ${nome} ✓` : `Retirado do cofre ${nome} ✓`);
  }
  if (kind === 'saldo') {
    const v = parseMoney(f.amount), r = S.rows.find(x => x.description === '__saldo'), d = today(), vb = parseMoney(f.bradesco), rb = S.rows.find(x => x.description === '__bradesco');
    return run((async () => {
      await chk(r ? sb.from('transactions').update({ amount: round2(v), date: d }).eq('id', r.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__saldo', v, d)));
      await chk(rb ? sb.from('transactions').update({ amount: round2(vb) }).eq('id', rb.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__bradesco', vb, '2000-01-01')));
    })(), 'Saldo atualizado');
  }
  if (kind === 'reserva') {
    const v = parseMoney(f.amount), rr = reservaRow(S.month);
    return run(chk(rr ? sb.from('transactions').update({ amount: round2(v) }).eq('id', rr.id) : sb.from('transactions').insert(newRow(S.month, 'expense', '__reserva', v))), 'Reserva atualizada');
  }
  if (kind === 'folga') {
    const v = parseMoney(f.amount), r = S.rows.find(x => x.description === '__folga');
    return run(chk(r ? sb.from('transactions').update({ amount: round2(v) }).eq('id', r.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__folga', v, '2000-01-01'))), 'Folga atualizada');
  }
  if (kind === 'limit') {
    const v = parseMoney(f.amount), r = S.rows.find(x => x.description === '__limite');
    return run(chk(r ? sb.from('transactions').update({ amount: round2(v) }).eq('id', r.id) : sb.from('transactions').insert(newRow('2000-01', 'expense', '__limite', v, '2000-01-01'))), 'Limite atualizado');
  }
}

/* ---------- importar do Excel (mesmo formato da planilha) ---------- */
const MN = Object.fromEntries(MESES.map((n, i) => [norm(n), i + 1]));
function parseWorkbook(wbk) {
  const out = {};
  wbk.SheetNames.forEach(name => {
    const [nm, ano] = name.trim().split(/\s+/), mes = MN[norm(nm)];
    if (!mes || !/^\d{4}$/.test(ano || '')) return;
    const ws = wbk.Sheets[name], rng = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    rng.s.c = 0; rng.s.r = 0; ws['!ref'] = XLSX.utils.encode_range(rng);     // a planilha começa na coluna B: força começar na A
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    const d = { in: [], out: [], reserva: 0 }; let mode = null;
    aoa.forEach(r => {
      const b = String(r[1] ?? '').trim(), c = r[2];
      if (!b) return;
      if (norm(b).startsWith('entradas do')) { mode = 'in'; return; }
      if (norm(b).startsWith('saidas do')) { mode = 'out'; return; }
      if (norm(b).startsWith('total de')) { mode = null; return; }
      if (norm(b).startsWith('reserva de seguranca')) { d.reserva = Number(c) || 0; return; }
      if (mode && typeof c === 'number') d[mode].push([b.replace(/\s+/g, ' '), round2(c)]);
    });
    out[`${ano}-${pad(mes)}`] = d;
  });
  return out;
}
async function readImport(file) {
  try {
    const wbk = XLSX.read(await file.arrayBuffer(), { type: 'array' }), data = parseWorkbook(wbk);
    const ms = Object.keys(data).filter(m => m >= FIRST && m <= LAST).sort();
    if (!ms.length) return toast('Não achei abas de meses (ex.: "Janeiro 2027")');
    const n = sum(ms, m => data[m].in.length + data[m].out.length);
    if (!confirm(`Importar ${ms.length} meses (${shortName(ms[0])} a ${shortName(ms[ms.length - 1])}) com ${n} linhas?\n\nIsso substitui as entradas, saídas e reservas desses meses. Os gastos que você anotou pelo botão + ficam.`)) return;
    const del = S.rows.filter(r => ms.includes(r.date.slice(0, 7)) && !isGasto(r)).map(r => r.id);
    const rows = [];
    ms.forEach(m => { data[m].in.forEach(([d, v]) => rows.push(newRow(m, 'income', d, v))); data[m].out.forEach(([d, v]) => rows.push(newRow(m, 'expense', d, v))); rows.push(newRow(m, 'expense', '__reserva', data[m].reserva)); });
    return run((async () => { for (let i = 0; i < del.length; i += 100) await chk(sb.from('transactions').delete().in('id', del.slice(i, i + 100))); await insertRows(rows); })(), 'Planilha importada');
  } catch (e) { console.error(e); toast('Não consegui ler a planilha: ' + (e.message || e)); }
}

/* ---------- eventos ---------- */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-a]'); if (!el) return;
  const a = el.dataset.a, id = el.dataset.id, byId = () => S.rows.find(r => r.id === id);
  if (el.tagName === 'BUTTON' && el.disabled) return;
  switch (a) {
    case 'close': return closeModal();
    case 'goto': S.view = id; S.detail = false; return render();
    case 'prev': S.month = addMonths(S.month, -1); return render();
    case 'next': S.month = addMonths(S.month, 1); return render();
    case 'open-month': S.month = id; S.view = 'mes'; return render();
    case 'add': return openModal(lineForm(null, id));
    case 'edit': return openModal(lineForm(byId()));
    case 'del': return deleteLine(id);
    case 'add-dia': return openModal(lineForm(null, 'expense', { month: id.slice(0, 7), day: Number(id.slice(8)) }));
    case 'quick': return openModal(quickForm());
    case 'reserva': return openModal(`<h2>Reserva de segurança</h2><form data-form="reserva"><label>Quanto guardar em ${monthName(S.month)}</label><input name="amount" inputmode="decimal" value="${String(calc(S.month).reserva).replace('.', ',')}" required autofocus><small>É o que você não pretende gastar. Sai do que sobra antes de mostrar o débito e o crédito.</small><div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar</button></div></form>`);
    case 'saldo': e.preventDefault(); return openModal(`<h2>Saldo na conta hoje</h2><form data-form="saldo"><label>Nubank (conta): quanto tem agora (olhe no banco)</label><input name="amount" inputmode="decimal" value="${String(anchorOf().amount).replace('.', ',')}" required autofocus><label>Bradesco (reserva)</label><input name="bradesco" inputmode="decimal" value="${String(bradescoOf()).replace('.', ',')}"><small>A previsão dia a dia começa do saldo do Nubank, a partir de amanhã. Acerte sempre que olhar o banco.</small><div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar</button></div></form>`);
    case 'detail': S.detail = true; return render();
    case 'detail-off': S.detail = false; return render();
    case 'folga': e.preventDefault(); return openModal(`<h2>Folga por mês</h2><form data-form="folga"><label>Quanto quer deixar de sobra em cada mês (R$)</label><input name="amount" inputmode="decimal" value="${String(folgaOf()).replace('.', ',')}" required autofocus><small>É o "colchão" que você não quer gastar. O app mostra quanto dá para gastar no cartão sem passar dele.</small><div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar</button></div></form>`);
    case 'cofre-new': return openModal(`<h2>Novo cofre</h2><form data-form="cofre"><label>Nome</label><input name="nome" placeholder="Ex.: Viagem, Contas de março" required autofocus><label>Meta (opcional)</label><input name="meta" inputmode="decimal" placeholder="0,00"><div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Criar</button></div></form>`);
    case 'cofre-mov': { const [tp, ...nm] = id.split('|'); return openModal(cofreMovForm(tp, nm.join('|'))); }
    case 'limit': return openModal(`<h2>Limite do cartão</h2><form data-form="limit"><label>Limite total</label><input name="amount" inputmode="decimal" value="${String(limite()).replace('.', ',')}" required autofocus><div class="actions"><button type="button" class="btn sec" data-a="close">Cancelar</button><button class="btn">Salvar</button></div></form>`);
    case 'import': return $('#xlsxfile').click();
    case 'logout': await sb.auth.signOut(); S.user = null; S.loaded = false; return render();
  }
});
document.addEventListener('submit', e => { const form = e.target.closest('form[data-form]'); if (!form) return; e.preventDefault(); submitForm(form); });
document.addEventListener('change', e => { if (e.target.id === 'xlsxfile' && e.target.files[0]) { readImport(e.target.files[0]); e.target.value = ''; } });
function parcInfo(form) {
  const box = form.querySelector('#parcBox'); if (!box) return;
  const cartao = form.pay.value === 'cartao'; box.hidden = !cartao;
  const v = parseMoney(form.amount.value), n = parseInt(form.parc.value) || 1, info = box.querySelector('#parcInfo');
  info.innerHTML = n > 1 && v > 0 ? `<b>${n}x de ${brl(v / n)}</b> (total ${brl(v)}). A 1ª parcela cai na fatura do dia escolhido; as outras, nas faturas seguintes.` : 'O valor digitado é o <b>total da compra</b>. Cada parcela cai numa fatura.';
}
document.addEventListener('input', e => { const f = e.target.closest('form[data-form=quick]'); if (f) parcInfo(f); });
document.addEventListener('change', e => { const f = e.target.closest('form[data-form=quick]'); if (f) parcInfo(f); });
document.addEventListener('change', e => { if (e.target.id === 'diaX') { S.diaX = e.target.value; const h = hojeInfo(); $('#diaXout').innerHTML = diaXHtml(h, S.diaX); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

/* ---------- início ---------- */
async function boot() {
  try {
    const { data } = await sb.auth.getSession();
    S.user = data.session?.user || null;
    if (!S.user) return renderLogin();
    S.loaded = false; render();
    await ensureSetup();
    const t = ym(today()); S.month = t >= FIRST && t <= LAST ? t : FIRST;
    S.loaded = true; render();
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="login"><h1>Ops 😕</h1><p>Não consegui carregar os dados: ${esc(e.message || e)}</p><button class="btn" onclick="location.reload()">Tentar de novo</button></div>`;
  }
}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { });
boot();
