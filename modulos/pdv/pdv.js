/* =====================================================================
   PLATAFORMA KE — MÓDULO VENDAS / PDV (caixa do balcão)
   • Usa o MESMO cadastro de produtos e estoque da Loja / Site (loj_produtos).
   • Venda, recebimento do fiado, sangria e fechamento passam pelas funções
     pdv_* do banco (supabase/migrations/022_pdv.sql). Preço, atacado,
     estoque, limite do fiado e caixa aberto são conferidos lá, não aqui.
   • Esta tela só monta o pedido, mostra os números e chama essas funções.
===================================================================== */
(() => {
'use strict';
const P = window.Plataforma, db = P.db, esc = P.esc;
const $ = s => document.querySelector(s);
let CTX = null, EMP = null, GERENTE = false;
let PRODUTOS = [], CLIENTES = [], CAIXA = null, MOVS = [], VENDAS = [], FECHADOS = [];
const UI = { aba: 'vender', busca: '', buscaProd: '', buscaCli: '' };
let carrinho = {};          // id do produto -> quantidade
let PAG = null;             // pagamento em montagem
let MODAL = '';             // qual janela está aberta (para redesenhar)
let stream = null;          // câmera

/* ---------------- utilitários ---------------- */
const FRAC = ['kg', 'g', 'l', 'lt', 'litro', 'm', 'metro', 'm2', 'm²', 'm3', 'm³'];   // igual a pdv_fracionado no banco
const frac = u => FRAC.includes(String(u || '').trim().toLowerCase());
const money = v => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const num = v => (Number(v) || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const q3 = n => Math.round(n * 1000) / 1000;
const c2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const qtdTxt = (q, u) => num(q) + ' ' + (u || 'un');
const NOME = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito', fiado: 'Fiado' };
const dataHora = d => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
// '5,00' → 5 · '1.234,50' → 1234.5 · '' → null · inválido → NaN
function toNum(s) {
  s = String(s ?? '').trim().replace(/[R$\s]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}
const inNum = v => v === null || v === undefined || v === '' ? '' : String(v).replace('.', ',');
const inMoeda = v => (Number(v) || 0).toFixed(2).replace('.', ',');
const foneBR = d => { d = String(d || ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d; };
function abrirWhats(fone, texto) {
  const f = fone ? (String(fone).length <= 11 ? '55' : '') + fone : '';
  const t = encodeURIComponent(texto || '');
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return window.open('https://wa.me/' + f + '?text=' + t, '_blank');
  window.open('https://web.whatsapp.com/send?' + (f ? 'phone=' + f + '&' : '') + 'text=' + t, 'ke-whatsapp');
}
function toast(m, ms = 2800) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms); }
function abrirModal(html, tipo = '', largo = false) { pararCamera(); MODAL = tipo; $('#modalBox').className = 'modal-box' + (largo ? ' largo' : ''); $('#modalBox').innerHTML = html; $('#modal').hidden = false; document.body.classList.add('lock'); }
function fecharModal() { pararCamera(); MODAL = ''; $('#modal').hidden = true; $('#modalBox').innerHTML = ''; document.body.classList.remove('lock'); }
const cab = t => `<h3>${t}<button class="x" data-act="fechar" aria-label="Fechar">×</button></h3>`;
async function ok(p) { const { data, error } = await p; if (error) throw error; return data; }
function amigavel(e) {
  const m = String((e && e.message) || e || 'Erro');
  if (/loj_produtos_barras_uq/.test(m)) return 'Este código de barras já está em outro produto.';
  if (/loj_produtos_balanca_uq/.test(m)) return 'Este código da balança já está em outro produto.';
  if (/codigo_barras_check/.test(m)) return 'O código de barras tem de 8 a 14 números.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Sem internet. Confira a conexão e tente de novo.';
  return m;
}
function erro(e) { console.error(e); toast(amigavel(e), 5000); }
function erroModal(e) { const el = $('#erroModal'); if (el) { el.textContent = amigavel(e); el.hidden = false; } else erro(e); }
const linhaErro = '<p class="hint" id="erroModal" hidden style="color:var(--danger);font-weight:700"></p>';

/* ---------------- dados ---------------- */
const CAMPOS = 'id,nome,categoria,unidade,preco,estoque,reservado,codigo_barras,codigo_balanca,preco_atacado,atacado_min,grade,variacao,fornecedor,fornecedor_codigo,controla_estoque,publicado';
async function carregar() {
  const [prods, caixa, clis, vendas, fech] = await Promise.all([
    ok(db.from('loj_produtos').select(CAMPOS).eq('empresa_id', EMP).order('nome')),
    P.rpc('pdv_caixa_atual', { p_empresa: EMP }),
    P.rpc('pdv_clientes', { p_empresa: EMP }),
    ok(db.from('pdv_vendas').select('*').eq('empresa_id', EMP).order('criado_em', { ascending: false }).limit(80)),
    ok(db.from('pdv_caixas').select('*').eq('empresa_id', EMP).eq('status', 'fechado').order('numero', { ascending: false }).limit(10))
  ]);
  PRODUTOS = (prods || []).map(p => ({ ...p, preco: +p.preco, estoque: +p.estoque, reservado: +p.reservado, preco_atacado: +p.preco_atacado || 0, atacado_min: +p.atacado_min || 0 }));
  CLIENTES = (clis || []).map(c => ({ ...c, saldo: +c.saldo, fiado_limite: +c.fiado_limite }));
  CAIXA = caixa || null;
  VENDAS = vendas || []; FECHADOS = fech || [];
  MOVS = CAIXA ? await ok(db.from('pdv_movimentos').select('*').eq('caixa_id', CAIXA.id).order('criado_em')) : [];
  Object.keys(carrinho).forEach(id => { if (!prod(id)) delete carrinho[id]; });
}
const prod = id => PRODUTOS.find(p => p.id === id);
const disp = p => p.controla_estoque === false ? Infinity : q3(p.estoque - p.reservado);
// prévia do preço; o valor que vale é o calculado no banco
const precoDe = (p, q) => p.preco_atacado > 0 && p.preco_atacado < p.preco && p.atacado_min > 0 && q >= p.atacado_min ? p.preco_atacado : p.preco;
function linhas() {
  return Object.entries(carrinho).filter(([, q]) => q > 0).map(([id, q]) => {
    const p = prod(id); if (!p) return null;
    const u = precoDe(p, q);
    return { p, q, u, total: c2(u * q), wh: u !== p.preco };
  }).filter(Boolean);
}
const totalCarrinho = () => c2(linhas().reduce((a, l) => a + l.total, 0));

/* ---------------- telas ---------------- */
function render() {
  document.querySelectorAll('#abas button').forEach(b => b.classList.toggle('on', b.dataset.aba === UI.aba));
  const s = $('#seloCaixa'); s.hidden = false;
  s.className = 'cx-selo ' + (CAIXA ? 'aberto' : 'fechado');
  s.textContent = CAIXA ? 'Caixa #' + CAIXA.numero + ' aberto' : 'Caixa fechado';
  $('#conteudo').innerHTML = { vender: telaVender, produtos: telaProdutos, caixa: telaCaixa, clientes: telaClientes, vendas: telaVendas }[UI.aba]();
  barra();
}
function barra() {
  const ls = UI.aba === 'vender' ? linhas() : [], b = $('#barraCarrinho');
  b.hidden = !ls.length;
  if (ls.length) { $('#bQtd').textContent = ls.length + (ls.length === 1 ? ' item · ver pedido' : ' itens · ver pedido'); $('#bTotal').textContent = money(totalCarrinho()); }
}

/* ---- Vender ---- */
function telaVender() {
  return `${!CAIXA ? `<div class="aviso">💵 Caixa fechado. Abra o caixa para começar a vender. <button class="btn sm pri" data-act="aba" data-v="caixa">Abrir caixa</button></div>` : ''}
  <div class="pdv-layout"><div>
    <div class="busca"><input id="busca" type="search" placeholder="Buscar produto ou bipar o código" value="${esc(UI.busca)}" autocomplete="off" enterkeyhint="search">
    ${'BarcodeDetector' in window ? '<button class="btn" data-act="camera" title="Ler código com a câmera">📷</button>' : ''}</div>
    <div class="prods" id="prods">${cartoes()}</div>
  </div><aside class="card pdv-cart" id="cart">${painelCarrinho()}</aside></div>`;
}
function filtrados(t) {
  t = norm(t);
  return PRODUTOS.filter(p => !t || norm(p.nome).includes(t) || norm(p.categoria).includes(t) || (p.codigo_barras || '').includes(t) || p.codigo_balanca === t || norm(p.fornecedor_codigo).includes(t));
}
function cartoes() {
  const out = [], grades = new Map();
  filtrados(UI.busca).forEach(p => {
    if (!p.grade) { out.push(p); return; }
    if (grades.has(p.grade)) { grades.get(p.grade).itens.push(p); return; }
    const g = { grade: p.grade, itens: [p] }; grades.set(p.grade, g); out.push(g);
  });
  return out.map(x => {
    if (x.itens && x.itens.length > 1) {
      const n = x.itens.filter(p => carrinho[p.id]).length, lo = Math.min(...x.itens.map(p => p.preco));
      return `<button class="prod${n ? ' sel' : ''}" data-act="grade" data-v="${esc(x.grade)}" ${!CAIXA ? 'disabled' : ''}>${n ? `<span class="qt">${n}</span>` : ''}<b>${esc(x.grade)}</b>
        <small>${x.itens.length} variações · ${x.itens.map(p => esc(p.variacao || '?')).join(' · ')}</small><div class="preco">${money(lo)}</div></button>`;
    }
    const p = x.itens ? x.itens[0] : x, n = carrinho[p.id] || 0, d = disp(p), sem = !(p.preco > 0), esg = d <= 0;
    return `<button class="prod${n ? ' sel' : ''}" data-act="add" data-v="${p.id}" ${sem || esg || !CAIXA ? 'disabled' : ''}>${n ? `<span class="qt">${num(n)}</span>` : ''}<b>${esc(p.nome)}</b>
      <small>${sem ? 'Sem preço' : p.controla_estoque === false ? esc(p.categoria) : esg ? 'Esgotado' : qtdTxt(d, p.unidade) + ' disponíveis'}</small>
      ${p.preco_atacado > 0 && p.atacado_min > 0 ? `<span class="wh">Atacado ${money(p.preco_atacado)} a partir de ${num(p.atacado_min)}</span>` : ''}
      <div class="preco">${money(p.preco)} <span>/${esc(p.unidade)}</span></div></button>`;
  }).join('') || '<div class="vazio"><b>Nenhum produto</b>Cadastre na aba Produtos ou mude a busca.</div>';
}
function painelCarrinho() {
  const ls = linhas();
  return `<h2>Pedido ${ls.length ? '<button class="btn sm dir" data-act="limpar">Limpar</button>' : ''}</h2>
  ${ls.length ? ls.map(l => `<div class="item"><div class="info"><b>${esc(l.p.nome)}</b><small>${money(l.total)}${frac(l.p.unidade) || l.wh ? ' · ' + money(l.u) + '/' + esc(l.p.unidade) : ''}${l.wh ? ' · <span class="wh">atacado</span>' : ''}</small></div>
    ${frac(l.p.unidade) ? `<button class="btn sm" data-act="pesar" data-v="${l.p.id}">${num(l.q)} ${esc(l.p.unidade)}</button><button class="btn sm perigo" data-act="tirar" data-v="${l.p.id}" aria-label="Remover ${esc(l.p.nome)}">✕</button>`
      : `<div class="qtd"><button data-act="menos" data-v="${l.p.id}" aria-label="Diminuir">−</button><b>${l.q}</b><button data-act="add" data-v="${l.p.id}" aria-label="Aumentar">+</button></div>`}</div>`).join('')
    : '<p class="sub">Toque num produto ou bipe o código.</p>'}
  <div class="total"><span>Total</span><b>${money(totalCarrinho())}</b></div>
  <button class="btn pri" style="width:100%" data-act="pagar" ${!ls.length || !CAIXA ? 'disabled' : ''}>Receber pagamento</button>`;
}
function atualizarVenda() {
  if (UI.aba === 'vender') {
    const pr = $('#prods'); if (pr) pr.innerHTML = cartoes();
    const c = $('#cart'); if (c) c.innerHTML = painelCarrinho();
    barra();
  }
  if (MODAL === 'carrinho') { linhas().length ? abrirModal(cab('Pedido') + painelCarrinho(), 'carrinho') : fecharModal(); }
  else if (MODAL.startsWith('grade:')) janelaGrade(MODAL.slice(6));
}
function adicionar(p, q) {
  if (!(p.preco > 0)) throw Error('Defina o preço de ' + p.nome + ' na aba Produtos.');
  const novo = q3((carrinho[p.id] || 0) + q);
  if (!frac(p.unidade) && !Number.isInteger(novo)) throw Error(p.nome + ' é vendido em unidades inteiras.');
  if (novo > disp(p) + 1e-9) throw Error('Só há ' + qtdTxt(Math.max(0, disp(p)), p.unidade) + ' de ' + p.nome + '.');
  carrinho[p.id] = novo;
}
function janelaPeso(id) {
  const p = prod(id), atual = carrinho[id] || 0;
  abrirModal(cab('Quantidade · ' + esc(p.nome)) + `<form id="fPeso" data-id="${p.id}">
    <label>Quantidade em ${esc(p.unidade)}</label><input id="pesoQ" name="q" inputmode="decimal" autocomplete="off" required placeholder="0,000" value="${atual ? inNum(atual) : ''}">
    <div class="rapidos">${[0.25, 0.5, 1, 2].map(v => `<button type="button" class="btn sm" data-act="rapido" data-v="${v}">${num(v)}</button>`).join('')}</div>
    <p class="hint">${money(p.preco)}/${esc(p.unidade)}${p.controla_estoque === false ? '' : ' · ' + qtdTxt(disp(p), p.unidade) + ' disponíveis'}${p.codigo_balanca ? ' · código da balança ' + esc(p.codigo_balanca) : ''}</p>
    ${linhaErro}<div class="btn-row"><button class="btn pri" style="flex:1">${atual ? 'Atualizar' : 'Adicionar ao pedido'}</button></div></form>`, 'peso');
  setTimeout(() => $('#pesoQ')?.focus(), 60);
}
function janelaGrade(nome) {
  const itens = PRODUTOS.filter(p => p.grade === nome);
  if (!itens.length) { fecharModal(); return; }
  abrirModal(cab(esc(nome)) + itens.map(p => {
    const n = carrinho[p.id] || 0, d = disp(p), bloq = !(p.preco > 0) || d <= n;
    return `<div class="item"><div class="info"><b>${esc(p.variacao || p.nome)}</b><small>${money(p.preco)}${p.controla_estoque === false ? '' : ' · ' + (d > 0 ? qtdTxt(d, p.unidade) + ' disponíveis' : 'esgotado')}</small></div>
      <div class="qtd">${n ? `<button data-act="menos" data-v="${p.id}" aria-label="Diminuir">−</button>` : ''}<b>${n}</b><button data-act="add" data-v="${p.id}" aria-label="Adicionar ${esc(p.nome)}" ${bloq ? 'disabled' : ''}>+</button></div></div>`;
  }).join('') + '<div class="btn-row"><button class="btn pri" style="flex:1" data-act="fechar">Concluir</button></div>', 'grade:' + nome);
}
// Leitor de código (USB/Bluetooth funciona como teclado e manda Enter). Etiqueta da balança (EAN-13): 2 + código (5) + peso ou preço (6) + dígito.
const modoEtiqueta = () => { try { return localStorage.getItem('pdv_etiqueta_' + EMP) || 'peso'; } catch (x) { return 'peso'; } };
function lerCodigo(cod) {
  cod = String(cod || '').replace(/\D/g, '');
  const p = PRODUTOS.find(x => x.codigo_barras && x.codigo_barras === cod);
  if (p) { if (frac(p.unidade)) { janelaPeso(p.id); return; } adicionar(p, 1); toast(p.nome + ' · 1 ' + p.unidade); return depoisDeLer(); }
  const m = /^2(\d{5})(\d{6})\d$/.exec(cod);
  const b = m && PRODUTOS.find(x => x.codigo_balanca && Number(x.codigo_balanca) === Number(m[1]));
  if (b) {
    const v = Number(m[2]);
    let q = modoEtiqueta() === 'preco' ? (b.preco > 0 ? q3(v / 100 / b.preco) : 0) : (frac(b.unidade) ? q3(v / 1000) : v);
    if (!frac(b.unidade)) q = Math.max(1, Math.round(q));
    if (q > 0) { adicionar(b, q); toast(b.nome + ' · ' + qtdTxt(q, b.unidade)); return depoisDeLer(); }
  }
  throw Error('Código ' + cod + ' não cadastrado.');
}
function depoisDeLer() { UI.busca = ''; const el = $('#busca'); if (el) el.value = ''; atualizarVenda(); el?.focus(); }
async function camera() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) throw Error('Este navegador não lê código pela câmera. Use o leitor ou digite o código.');
  abrirModal(cab('Ler código') + '<video class="cam" id="cam" playsinline muted></video><p class="hint">Aponte a câmera para o código de barras.</p>', 'camera');
  const det = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); } catch (x) { fecharModal(); throw Error('Sem acesso à câmera. Libere a permissão no navegador.'); }
  const v = $('#cam'); v.srcObject = stream; await v.play().catch(() => {});
  const passo = async () => {
    if (!stream || MODAL !== 'camera') return;
    try { const [r] = await det.detect(v); if (r) { fecharModal(); try { lerCodigo(r.rawValue); } catch (e) { erro(e); } return; } } catch (x) {}
    setTimeout(passo, 250);
  };
  passo();
}
function pararCamera() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }

/* ---- Pagamento ---- */
function abrirPagamento() {
  if (!CAIXA) throw Error('Abra o caixa antes de vender.');
  if (!linhas().length) throw Error('O pedido está vazio.');
  PAG = { pags: [], forma: 'dinheiro', parte: '', recebido: '', cliente: '' };
  janelaPagamento();
}
const pagoAte = () => c2(PAG.pags.reduce((a, x) => a + x.valor, 0));
const parteDinheiro = resta => c2(PAG.pags.filter(x => x.forma === 'dinheiro').reduce((a, x) => a + x.valor, 0) + (PAG.forma === 'dinheiro' ? resta : 0));
function trocoTxt(din) {
  const v = toNum(PAG.recebido);
  if (v === null) return '';
  if (isNaN(v)) return '<span style="color:var(--danger)">Valor inválido</span>';
  return v < din ? '<span style="color:var(--danger)">Menor que o valor</span>' : 'Troco ' + money(c2(v - din));
}
function janelaPagamento() {
  const total = totalCarrinho(), resta = c2(total - pagoAte()), din = parteDinheiro(resta);
  const precisaCli = PAG.forma === 'fiado' && resta > 0 || PAG.pags.some(x => x.forma === 'fiado');
  const cli = CLIENTES.find(c => c.id === PAG.cliente);
  abrirModal(cab('Receber ' + money(total)) + `
    <div class="cupom">${linhas().map(l => `<div class="linha"><span class="info">${frac(l.p.unidade) ? num(l.q) + ' ' + esc(l.p.unidade) : l.q + '×'} ${esc(l.p.nome)}${l.wh ? ' <span class="wh">atacado</span>' : ''}</span><b>${money(l.total)}</b></div>`).join('')}</div>
    ${PAG.pags.length ? `<div class="pags">${PAG.pags.map((x, i) => `<div class="linha"><span class="info">${NOME[x.forma]}</span><b>${money(x.valor)}</b><button class="btn sm" data-act="tirarPag" data-v="${i}" aria-label="Remover">✕</button></div>`).join('')}</div>
      <div class="falta ${resta ? '' : 'ok'}"><span>${resta ? 'Falta receber' : 'Pagamento completo'}</span><span>${money(resta)}</span></div>` : ''}
    ${resta > 0 ? `<label style="margin-top:10px">${PAG.pags.length ? 'Restante em' : 'Forma de pagamento'}</label>
      <div class="formas">${Object.entries(NOME).map(([k, t]) => `<button data-act="forma" data-v="${k}" class="${PAG.forma === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <details ${PAG.parte ? 'open' : ''}><summary class="hint" style="cursor:pointer">Dividir o pagamento em mais de uma forma</summary>
      <div class="inline"><div><label>Valor em ${NOME[PAG.forma]}</label><input id="pgParte" inputmode="decimal" placeholder="0,00" value="${esc(PAG.parte)}"></div><button class="btn" data-act="addPag">Adicionar</button></div></details>` : ''}
    ${din > 0 ? `<div class="inline"><div><label>Recebido em dinheiro</label><input id="pgRecebido" inputmode="decimal" placeholder="${inMoeda(din)}" value="${esc(PAG.recebido)}"></div><span class="troco" id="pgTroco">${trocoTxt(din)}</span></div>` : ''}
    <label style="margin-top:12px">Cliente ${precisaCli ? '(obrigatório no fiado)' : '(opcional)'}</label>
    <select id="pgCliente"><option value="">${precisaCli ? 'Escolha o cliente' : 'Sem cliente'}</option>${CLIENTES.map(c => `<option value="${c.id}" ${c.id === PAG.cliente ? 'selected' : ''}>${esc(c.nome)}${c.saldo > 0 ? ' · deve ' + money(c.saldo) : ''}</option>`).join('')}</select>
    ${cli && precisaCli && cli.fiado_limite > 0 ? `<p class="hint">Limite ${money(cli.fiado_limite)} · disponível ${money(Math.max(0, cli.fiado_limite - cli.saldo))}</p>` : ''}
    <button class="btn sm" style="margin-top:8px" data-act="novoCliente" data-v="pagamento">＋ Novo cliente</button>
    ${linhaErro}
    <div class="btn-row"><button class="btn pri" style="flex:1" data-act="confirmarVenda">✓ Confirmar venda</button></div>
    <p class="hint">Pix e cartão: confirme o pagamento na maquininha ou no app do banco antes de confirmar aqui. O sistema registra a venda; ele não faz a cobrança.</p>`, 'pagamento');
}
function adicionarPagamento() {
  const resta = c2(totalCarrinho() - pagoAte()), v = toNum(PAG.parte);
  if (!(v > 0)) throw Error('Informe o valor desta parte.');
  if (c2(v) > resta) throw Error('O valor passa do que falta (' + money(resta) + ').');
  if (PAG.forma === 'fiado' && !PAG.cliente) throw Error('Escolha o cliente do fiado.');
  const ex = PAG.pags.find(x => x.forma === PAG.forma);
  ex ? ex.valor = c2(ex.valor + v) : PAG.pags.push({ forma: PAG.forma, valor: c2(v) });
  PAG.parte = '';
  if (c2(v) < resta) PAG.forma = ['dinheiro', 'pix', 'debito', 'credito', 'fiado'].find(f => !PAG.pags.some(x => x.forma === f)) || 'dinheiro';
  janelaPagamento();
}
async function confirmarVenda(btn) {
  const total = totalCarrinho(), resta = c2(total - pagoAte());
  const pags = PAG.pags.map(x => ({ forma: x.forma, valor: x.valor }));
  if (resta > 0) { const ex = pags.find(x => x.forma === PAG.forma); ex ? ex.valor = null : pags.push({ forma: PAG.forma, valor: null }); }
  else if (pags.length) pags[pags.length - 1].valor = null;      // o banco fecha o centavo do arredondamento
  const din = parteDinheiro(resta);
  let recebido = null;
  if (din > 0 && String(PAG.recebido).trim()) {
    recebido = toNum(PAG.recebido);
    if (!(recebido >= din)) throw Error('O valor recebido é menor que a parte em dinheiro.');
  }
  if (pags.some(x => x.forma === 'fiado') && !PAG.cliente) throw Error('Escolha o cliente do fiado.');
  btn.disabled = true; btn.textContent = 'Registrando…';
  try {
    const venda = await P.rpc('pdv_vender', { p_empresa: EMP, p_itens: linhas().map(l => ({ id: l.p.id, qtd: l.q })), p_pagamentos: pags, p_cliente: PAG.cliente || null, p_recebido: recebido });
    carrinho = {}; PAG = null;
    await carregar(); render();
    recibo(venda, true);
  } catch (e) { btn.disabled = false; btn.textContent = '✓ Confirmar venda'; throw e; }
}
function textoRecibo(v) {
  return [CTX.empresa.empresa_nome, 'Venda #' + v.numero + ' · ' + dataHora(v.criado_em), '',
    ...v.itens.map(i => (frac(i.unidade) ? num(i.qtd) + ' ' + i.unidade + ' ' : num(i.qtd) + '× ') + i.nome + ' · ' + money(i.total)), '',
    'Total: ' + money(v.total), ...v.pagamentos.map(p => NOME[p.forma] + ': ' + money(p.valor)),
    ...(+v.troco > 0 ? ['Recebido: ' + money(v.recebido) + ' · Troco: ' + money(v.troco)] : []),
    ...(v.cliente_nome ? ['Cliente: ' + v.cliente_nome] : []), '', 'Obrigado pela preferência!'].join('\n');
}
function recibo(v, nova = false) {
  const cancelada = v.status === 'cancelada';
  abrirModal(cab('Venda #' + v.numero + (cancelada ? ' · cancelada' : '')) + `
    <p class="sub">${dataHora(v.criado_em)}${v.cliente_nome ? ' · ' + esc(v.cliente_nome) : ''}</p>
    <div class="cupom">${v.itens.map(i => `<div class="linha"><span class="info">${frac(i.unidade) ? num(i.qtd) + ' ' + esc(i.unidade) : num(i.qtd) + '×'} ${esc(i.nome)}${i.atacado ? ' <span class="wh">atacado</span>' : ''}</span><b>${money(i.total)}</b></div>`).join('')}
      <div class="total"><span>Total</span><b>${money(v.total)}</b></div>
      ${v.pagamentos.map(p => `<div class="linha"><span class="info">${NOME[p.forma]}</span><b>${money(p.valor)}</b></div>`).join('')}
      ${+v.troco > 0 ? `<div class="linha"><span class="info">Recebido · Troco</span><b>${money(v.recebido)} · ${money(v.troco)}</b></div>` : ''}</div>
    ${cancelada ? `<p class="hint">Cancelada em ${dataHora(v.cancelado_em)} · ${esc(v.cancelamento_motivo || '')}</p>` : ''}
    ${linhaErro}
    <div class="btn-row">
      ${!cancelada ? `<button class="btn zap" data-act="zapRecibo" data-v="${v.id}">Enviar pelo WhatsApp</button>` : ''}
      ${!cancelada && GERENTE && !nova ? `<button class="btn perigo" data-act="cancelarVenda" data-v="${v.id}">Cancelar venda</button>` : ''}
      <button class="btn pri" style="flex:1" data-act="fechar">${nova ? 'Nova venda' : 'Fechar'}</button>
    </div>`, 'recibo');
}

/* ---- Produtos ---- */
function telaProdutos() {
  const lista = filtrados(UI.buscaProd);
  return `<div class="card"><h2>Produtos <span class="dir"><button class="btn sm pri" data-act="produto">＋ Novo</button></span></h2>
    <p class="sub">${PRODUTOS.length} produtos. É o mesmo cadastro da Loja / Site: o estoque é um só.</p>
    <div class="barra-filtros"><input id="buscaProd" type="search" placeholder="Buscar por nome, categoria ou código" value="${esc(UI.buscaProd)}"><button class="btn sm" data-act="importar">📋 Colar da planilha</button><button class="btn sm" data-act="reposicao">📤 Lista de reposição</button></div>
    <div class="tab-wrap" style="margin-top:10px"><table class="t"><thead><tr><th>Produto</th><th>Un.</th><th class="n">Preço</th><th class="n">Estoque</th><th></th></tr></thead><tbody>
    ${lista.map(p => `<tr><td><b>${esc(p.nome)}</b><br><small style="color:var(--muted)">${[esc(p.categoria), p.codigo_barras && 'EAN ' + p.codigo_barras, p.codigo_balanca && 'Balança ' + esc(p.codigo_balanca), p.fornecedor_codigo && esc(p.fornecedor || 'Forn.') + ' ' + esc(p.fornecedor_codigo), p.preco_atacado > 0 && 'Atacado ' + money(p.preco_atacado) + ' ≥ ' + num(p.atacado_min), !p.publicado && 'fora do site'].filter(Boolean).join(' · ')}</small></td>
      <td>${esc(p.unidade)}</td><td class="n">${p.preco > 0 ? money(p.preco) : '<span style="color:var(--danger)">sem preço</span>'}</td>
      <td class="n">${p.controla_estoque === false ? '—' : num(p.estoque)}${p.reservado > 0 ? `<br><small style="color:var(--muted)">${num(p.reservado)} reserv.</small>` : ''}</td>
      <td class="n"><button class="btn sm" data-act="produto" data-v="${p.id}">Editar</button></td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhum produto.</td></tr>'}
    </tbody></table></div></div>`;
}
function janelaProduto(id) {
  const p = prod(id) || { unidade: 'un', categoria: 'Outros', controla_estoque: true, preco: '', estoque: 0 };
  const f = (rot, nome, val, extra = '', cls = '') => `<div class="${cls}"><label>${rot}</label><input name="${nome}" value="${esc(val ?? '')}" autocomplete="off" ${extra}></div>`;
  abrirModal(cab(id ? 'Editar produto' : 'Novo produto') + `<form id="fProduto" data-id="${id || ''}"><div class="grid">
    ${f('Nome', 'nome', p.nome, 'required maxlength="120"', 'full')}
    ${f('Categoria', 'categoria', p.categoria, 'required maxlength="40"')}${f('Unidade (un, kg, m², saco…)', 'unidade', p.unidade, 'required maxlength="12"')}
    ${f('Preço (R$)', 'preco', p.preco === '' ? '' : inMoeda(p.preco), 'required inputmode="decimal"')}${f('Estoque', 'estoque', inNum(p.estoque), 'required inputmode="decimal"')}
    ${f('Preço de atacado (R$)', 'preco_atacado', p.preco_atacado > 0 ? inMoeda(p.preco_atacado) : '', 'inputmode="decimal" placeholder="Opcional"')}${f('Atacado a partir de', 'atacado_min', p.atacado_min > 0 ? inNum(p.atacado_min) : '', 'inputmode="decimal" placeholder="Ex. 10"')}
    ${f('Código de barras', 'codigo_barras', p.codigo_barras, 'inputmode="numeric" maxlength="14" placeholder="EAN"')}${f('Código da balança', 'codigo_balanca', p.codigo_balanca, 'inputmode="numeric" maxlength="5" placeholder="Ex. 101"')}
    ${f('Grade (agrupa variações)', 'grade', p.grade, 'maxlength="40" placeholder="Ex. Camiseta básica"')}${f('Variação', 'variacao', p.variacao, 'maxlength="20" placeholder="Ex. M azul"')}
    ${f('Fornecedor', 'fornecedor', p.fornecedor, 'maxlength="40"')}${f('Código no fornecedor', 'fornecedor_codigo', p.fornecedor_codigo, 'maxlength="30"')}
    <label class="chk full"><input type="checkbox" name="controla_estoque" ${p.controla_estoque !== false ? 'checked' : ''}> Controlar estoque (desligue para serviço, frete, lanche feito na hora)</label>
  </div>
  <p class="hint">Quilo, litro e metro aceitam até 3 casas (0,750). Produto novo criado aqui não aparece no site; para mostrar, ligue na Loja / Site.${p.reservado > 0 ? ' Há ' + num(p.reservado) + ' reservados por pedidos do site.' : ''}</p>
  ${linhaErro}<div class="btn-row"><button class="btn pri" style="flex:1">Salvar produto</button></div></form>`, 'produto', true);
}
async function salvarProduto(form) {
  const d = Object.fromEntries(new FormData(form)), id = form.dataset.id;
  const preco = toNum(d.preco), estoque = toNum(d.estoque), pa = toNum(d.preco_atacado), am = toNum(d.atacado_min);
  const un = String(d.unidade || '').trim();
  if (!String(d.nome).trim()) throw Error('Informe o nome.');
  if (!(preco >= 0)) throw Error('Confira o preço.');
  if (!(estoque >= 0)) throw Error('Confira o estoque.');
  if (!frac(un) && !Number.isInteger(estoque)) throw Error('Estoque em ' + un + ' precisa ser inteiro.');
  if (Math.abs(q3(estoque) - estoque) > 1e-9) throw Error('Use até 3 casas no estoque.');
  if (pa !== null && (isNaN(pa) || pa < 0 || (pa > 0 && pa >= preco))) throw Error('O preço de atacado precisa ser menor que o de varejo.');
  if (pa > 0 && !(am > 0)) throw Error('Informe a partir de quantos o atacado vale.');
  const cb = String(d.codigo_barras || '').replace(/\D/g, ''), bal = String(d.codigo_balanca || '').replace(/\D/g, '');
  if (cb && (cb.length < 8 || cb.length > 14)) throw Error('O código de barras tem de 8 a 14 números.');
  if (bal.length > 5) throw Error('O código da balança tem até 5 números.');
  const t = v => String(v || '').trim() || null;
  const reg = { nome: String(d.nome).trim(), categoria: t(d.categoria) || 'Outros', unidade: un || 'un', preco: c2(preco), estoque: q3(estoque),
    preco_atacado: pa > 0 ? c2(pa) : 0, atacado_min: pa > 0 ? q3(am) : 0, codigo_barras: cb || null, codigo_balanca: bal ? String(Number(bal)) : null,
    grade: t(d.grade), variacao: t(d.variacao), fornecedor: t(d.fornecedor), fornecedor_codigo: t(d.fornecedor_codigo), controla_estoque: !!d.controla_estoque };
  if (id) await ok(db.from('loj_produtos').update(reg).eq('id', id).eq('empresa_id', EMP));
  else await ok(db.from('loj_produtos').insert({ ...reg, empresa_id: EMP, publicado: false }));
  await carregar(); fecharModal(); render(); toast('Produto salvo.');
}
// Planilha no layout da Central de Pedidos BDC: Fornecedor | Código | Descrição | Unidade [| Preço | Estoque | Código de barras]
function lerPlanilha(txt) {
  return String(txt || '').split(/\r?\n/).map(l => l.split(/\t|;/).map(c => c.trim())).filter(c => c.length >= 3 && c[2] && !/^descri/i.test(c[2])).map(c => {
    const pr = toNum(c[4]), es = toNum(c[5]), u = (c[3] || 'un').toLowerCase().slice(0, 12);
    return { fornecedor: c[0].slice(0, 40), fornecedor_codigo: c[1].slice(0, 30), nome: c[2].slice(0, 120), unidade: u, preco: pr >= 0 ? c2(pr) : null, estoque: es >= 0 ? (frac(u) ? q3(es) : Math.round(es)) : null, codigo_barras: String(c[6] || '').replace(/\D/g, '') || null };
  });
}
function janelaImportar() {
  abrirModal(cab('Colar da planilha') + `<p class="sub">Copie as linhas da planilha e cole abaixo. Colunas: <b>Fornecedor · Código · Descrição · Unidade</b> (o mesmo layout da Central de Pedidos). Opcionais: Preço · Estoque · Código de barras.</p>
    <form id="fImportar"><textarea name="texto" id="impTexto" rows="9" placeholder="VOTORANTIM&#9;1020&#9;CIMENTO CP II 50KG&#9;SACO&#9;38,90&#9;100"></textarea>
    <p class="hint" id="impPrev">Nenhuma linha reconhecida.</p><p class="hint">Produto com o mesmo código de barras ou mesmo fornecedor + código é atualizado. Sem preço, entra com R$ 0,00 e fica fora da venda até você definir. Os novos não aparecem no site.</p>
    ${linhaErro}<div class="btn-row"><button class="btn pri" style="flex:1">Importar</button></div></form>`, 'importar', true);
}
async function importar(form, btn) {
  const linhasP = lerPlanilha(new FormData(form).get('texto'));
  if (!linhasP.length) throw Error('Nenhuma linha reconhecida. Confira as colunas.');
  btn.disabled = true;
  let novos = 0, atual = 0;
  try {
    for (const r of linhasP) {
      btn.textContent = `Importando ${novos + atual + 1} de ${linhasP.length}…`;
      const ex = PRODUTOS.find(p => (r.codigo_barras && p.codigo_barras === r.codigo_barras) || (r.fornecedor_codigo && p.fornecedor_codigo === r.fornecedor_codigo && (p.fornecedor || '') === r.fornecedor));
      const reg = { nome: r.nome, fornecedor: r.fornecedor || null, fornecedor_codigo: r.fornecedor_codigo || null };
      if (r.codigo_barras) reg.codigo_barras = r.codigo_barras;
      if (r.preco !== null) reg.preco = r.preco;
      if (r.estoque !== null) reg.estoque = r.estoque;
      if (ex) { await ok(db.from('loj_produtos').update(reg).eq('id', ex.id).eq('empresa_id', EMP)); atual++; }
      else { const novo = await ok(db.from('loj_produtos').insert({ categoria: 'Outros', unidade: r.unidade || 'un', preco: 0, estoque: 0, ...reg, empresa_id: EMP, publicado: false }).select(CAMPOS).single()); PRODUTOS.push(novo); novos++; }
    }
  } catch (e) { await carregar(); render(); throw Error(`Parou na linha ${novos + atual + 1}: ${amigavel(e)} (${novos} novos e ${atual} atualizados já foram salvos)`); }
  await carregar(); fecharModal(); render(); toast(`${novos} novos · ${atual} atualizados`);
}
function janelaReposicao() {
  const lim = 5, lista = PRODUTOS.filter(p => p.controla_estoque !== false && p.estoque <= lim);
  const txt = ['Fornecedor\tCódigo\tDescrição\tUnidade\tEstoque', ...lista.map(p => [p.fornecedor || '', p.fornecedor_codigo || '', p.nome, String(p.unidade).toUpperCase(), inNum(p.estoque)].join('\t'))].join('\n');
  abrirModal(cab('Lista de reposição') + (lista.length ? `<p class="sub">${lista.length} produtos com estoque de ${lim} ou menos. As quatro primeiras colunas seguem o layout da Central de Pedidos.</p>
    <textarea id="repTexto" rows="10" readonly>${esc(txt)}</textarea><div class="btn-row"><button class="btn pri" style="flex:1" data-act="copiarRep">Copiar lista</button></div>` : `<p class="sub">Nenhum produto com estoque de ${lim} ou menos.</p>`), 'reposicao', true);
}

/* ---- Caixa ---- */
function telaCaixa() {
  const fech = FECHADOS.map(c => `<div class="linha"><div class="info"><b>Caixa #${c.numero} · ${dataHora(c.fechado_em)}</b><small>${c.resumo?.vendas || 0} vendas · ${money(c.resumo?.total)} · esperado ${money(c.esperado)} · contado ${money(c.contado)}</small></div><b class="dif ${c.contado - c.esperado < 0 ? 'neg' : c.contado - c.esperado > 0 ? 'pos' : ''}">${c.contado - c.esperado > 0 ? '+' : ''}${money(c.contado - c.esperado)}</b></div>`).join('');
  if (!CAIXA) return `<div class="card"><h2>💵 Caixa fechado</h2><p class="sub">Informe o dinheiro de troco que está na gaveta para começar.</p>
    <form id="fAbrir" class="inline"><div><label>Troco inicial (R$)</label><input name="troco" inputmode="decimal" value="0,00"></div><button class="btn pri">Abrir caixa</button></form></div>
    ${fech ? `<div class="card"><h2>Fechamentos anteriores</h2>${fech}</div>` : ''}`;
  const r = CAIXA.resumo || {}, fo = r.formas || {}, fr = r.fiado_recebido || {};
  const lin = (t, v, s = '') => `<div class="linha"><span class="info">${t}</span><b>${s}${money(v)}</b></div>`;
  return `<div class="card"><h2>💵 Caixa #${CAIXA.numero} <span class="dir"><button class="btn sm pri" data-act="fecharCaixa">Fechar caixa</button></span></h2>
    <p class="sub">Aberto em ${dataHora(CAIXA.aberto_em)} · ${r.vendas || 0} vendas · ${money(r.total)}</p>
    <div class="tiles">${Object.entries(NOME).map(([k, t]) => `<div class="tile"><small>${t}</small><b>${money(fo[k] || 0)}</b></div>`).join('')}</div></div>
  <div class="card"><h2>Dinheiro na gaveta</h2>${lin('Troco inicial', r.troco)}${lin('Vendas em dinheiro', fo.dinheiro || 0, '+ ')}${fr.dinheiro ? lin('Fiado recebido em dinheiro', fr.dinheiro, '+ ') : ''}${r.suprimentos ? lin('Suprimentos', r.suprimentos, '+ ') : ''}${r.sangrias ? lin('Sangrias', r.sangrias, '− ') : ''}
    <div class="total"><span>Esperado na gaveta</span><b>${money(r.esperado)}</b></div>
    ${(fr.pix || 0) + (fr.debito || 0) + (fr.credito || 0) ? `<p class="hint">Fiado recebido em Pix ou cartão: ${money((fr.pix || 0) + (fr.debito || 0) + (fr.credito || 0))}</p>` : ''}
    <div class="btn-row"><button class="btn" data-act="movimento" data-v="sangria">− Sangria</button><button class="btn" data-act="movimento" data-v="suprimento">＋ Suprimento</button></div>
    ${MOVS.length ? `<div class="grupo-tit">Movimentos</div>${MOVS.map(m => `<div class="linha"><div class="info"><b>${m.tipo === 'sangria' ? 'Sangria' : 'Suprimento'}${m.motivo ? ' · ' + esc(m.motivo) : ''}</b><small>${dataHora(m.criado_em)}</small></div><b>${m.tipo === 'sangria' ? '− ' : '+ '}${money(m.valor)}</b></div>`).join('')}` : ''}</div>
  ${fech ? `<div class="card"><h2>Fechamentos anteriores</h2>${fech}</div>` : ''}`;
}

/* ---- Clientes e fiado ---- */
function telaClientes() {
  const t = norm(UI.buscaCli), lista = CLIENTES.filter(c => !t || norm(c.nome).includes(t) || String(c.telefone || '').includes(t.replace(/\D/g, '') || '#'));
  const total = CLIENTES.reduce((a, c) => a + Math.max(0, c.saldo), 0);
  return `<div class="card"><h2>📒 Clientes e fiado <span class="dir"><button class="btn sm pri" data-act="novoCliente">＋ Novo cliente</button></span></h2>
    <p class="sub">${CLIENTES.length} clientes · ${money(total)} a receber no fiado. Mesmo cadastro de clientes da plataforma.</p>
    <div class="barra-filtros"><input id="buscaCli" type="search" placeholder="Buscar cliente" value="${esc(UI.buscaCli)}"></div>
    <div id="listaCli">${lista.map(c => `<div class="cot-card" data-act="cliente" data-v="${c.id}"><div class="info"><b>${esc(c.nome)}</b><small>${c.telefone ? foneBR(c.telefone) : 'Sem telefone'}${c.fiado_limite > 0 ? ' · limite ' + money(c.fiado_limite) : ''}</small></div>
      <span class="saldo ${c.saldo > 0 ? 'deve' : c.saldo < 0 ? 'credito' : ''}">${c.saldo > 0 ? 'Deve ' + money(c.saldo) : c.saldo < 0 ? 'Crédito ' + money(-c.saldo) : 'Em dia'}</span></div>`).join('') || '<div class="vazio">Nenhum cliente.</div>'}</div></div>`;
}
async function janelaCliente(id) {
  const c = CLIENTES.find(x => x.id === id); if (!c) return;
  const ext = await ok(db.from('pdv_fiado').select('*').eq('cliente_id', id).order('criado_em', { ascending: false }).limit(30));
  abrirModal(cab(esc(c.nome)) + `<div class="tiles"><div class="tile"><small>Saldo no fiado</small><b class="saldo ${c.saldo > 0 ? 'deve' : c.saldo < 0 ? 'credito' : ''}">${c.saldo < 0 ? 'Crédito ' + money(-c.saldo) : money(c.saldo)}</b></div>
    <div class="tile"><small>Limite</small><b>${c.fiado_limite > 0 ? money(c.fiado_limite) : 'Sem limite'}</b></div></div>
    ${c.saldo > 0 ? `<form id="fReceber" data-id="${c.id}" class="grid" style="margin-top:12px"><div><label>Valor recebido (R$)</label><input name="valor" inputmode="decimal" required value="${inMoeda(c.saldo)}"></div>
      <div><label>Forma</label><select name="forma"><option value="dinheiro">Dinheiro</option><option value="pix">Pix</option><option value="debito">Débito</option><option value="credito">Crédito</option></select></div>
      <div class="full"><button class="btn pri" style="width:100%">Receber pagamento</button></div></form>` : ''}
    ${linhaErro}
    <div class="btn-row">${c.telefone && c.saldo > 0 ? `<button class="btn zap" data-act="cobrar" data-v="${c.id}">Lembrar pelo WhatsApp</button>` : ''}<button class="btn" data-act="novoCliente" data-v="${c.id}">Editar cliente</button></div>
    <div class="grupo-tit">Caderneta</div>${ext.map(f => `<div class="linha"><div class="info"><b>${f.tipo === 'compra' ? 'Compra' + (f.venda_id ? ' #' + (VENDAS.find(v => v.id === f.venda_id)?.numero || '') : '') : 'Pagamento · ' + NOME[f.forma]}</b><small>${dataHora(f.criado_em)}</small></div><b class="${f.tipo === 'compra' ? 'saldo deve' : ''}">${f.tipo === 'compra' ? '+ ' : '− '}${money(f.valor)}</b></div>`).join('') || '<p class="sub">Sem movimentos.</p>'}`, 'cliente');
}
function janelaNovoCliente(id, volta) {
  const c = CLIENTES.find(x => x.id === id);
  abrirModal(cab(c ? 'Editar cliente' : 'Novo cliente') + `<form id="fCliente" data-id="${c ? c.id : ''}" data-volta="${volta || ''}" class="grid">
    <div class="full"><label>Nome</label><input name="nome" required maxlength="100" value="${esc(c?.nome || '')}" placeholder="Ex. Seu João Pedreiro"></div>
    <div><label>WhatsApp com DDD</label><input name="telefone" inputmode="tel" value="${esc(foneBR(c?.telefone || ''))}" placeholder="(92) 99999-0000"></div>
    <div><label>Limite do fiado (R$)</label><input name="limite" inputmode="decimal" value="${inMoeda(c?.fiado_limite || 0)}"></div>
    <p class="hint full">Limite 0,00 = sem limite.</p>${linhaErro}<div class="full"><button class="btn pri" style="width:100%">Salvar cliente</button></div></form>`, 'novoCliente');
}
async function salvarCliente(form) {
  const d = Object.fromEntries(new FormData(form)), id = form.dataset.id, tel = String(d.telefone || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''), lim = toNum(d.limite) ?? 0;
  if (!String(d.nome).trim()) throw Error('Informe o nome.');
  if (tel && (tel.length < 10 || tel.length > 11)) throw Error('Confira o telefone com DDD.');
  if (!(lim >= 0)) throw Error('Confira o limite.');
  const reg = { nome: String(d.nome).trim(), telefone: tel || null, fiado_limite: c2(lim) };
  let novoId = id;
  if (id) await ok(db.from('core_clientes').update(reg).eq('id', id).eq('empresa_id', EMP));
  else novoId = (await ok(db.from('core_clientes').insert({ ...reg, empresa_id: EMP, criado_por: CTX.usuario.id }).select('id').single())).id;
  CLIENTES = (await P.rpc('pdv_clientes', { p_empresa: EMP })).map(c => ({ ...c, saldo: +c.saldo, fiado_limite: +c.fiado_limite }));
  toast('Cliente salvo.');
  if (form.dataset.volta === 'pagamento' && PAG) { PAG.cliente = novoId; janelaPagamento(); return; }
  fecharModal(); render();
}

/* ---- Vendas ---- */
function telaVendas() {
  return `<div class="card"><h2>🧾 Últimas vendas</h2><p class="sub">${GERENTE ? 'Toque numa venda para ver, reenviar o comprovante ou cancelar.' : 'Toque numa venda para ver ou reenviar o comprovante. Só o dono ou o gerente cancela.'}</p>
    ${VENDAS.map(v => `<div class="cot-card" data-act="venda" data-v="${v.id}"><div class="info"><b>#${v.numero} · ${money(v.total)}${v.status === 'cancelada' ? ' <span class="tag">cancelada</span>' : ''}</b>
      <small>${dataHora(v.criado_em)} · ${v.pagamentos.map(p => NOME[p.forma]).join(' + ')}${v.cliente_nome ? ' · ' + esc(v.cliente_nome) : ''} · ${v.itens.length} ${v.itens.length === 1 ? 'item' : 'itens'}</small></div><span>›</span></div>`).join('') || '<div class="vazio"><b>Nenhuma venda ainda</b>As vendas do balcão aparecem aqui.</div>'}</div>`;
}

/* ---------------- eventos ---------------- */
async function acao(a, v, el) {
  switch (a) {
    case 'fechar': fecharModal(); if (UI.aba === 'vender') atualizarVenda(); break;
    case 'atualizar': await carregar(); render(); toast('Atualizado.'); break;
    case 'aba': UI.aba = v; fecharModal(); render(); window.scrollTo(0, 0); break;
    case 'add': { const p = prod(v); if (!p) break; if (frac(p.unidade)) { janelaPeso(p.id); break; } adicionar(p, 1); atualizarVenda(); break; }
    case 'menos': carrinho[v] = (carrinho[v] || 0) - 1; if (carrinho[v] <= 0) delete carrinho[v]; atualizarVenda(); break;
    case 'tirar': delete carrinho[v]; atualizarVenda(); break;
    case 'limpar': carrinho = {}; atualizarVenda(); break;
    case 'pesar': janelaPeso(v); break;
    case 'rapido': { const i = $('#pesoQ'); if (i) { i.value = inNum(v); i.focus(); } break; }
    case 'grade': janelaGrade(v); break;
    case 'verCarrinho': abrirModal(cab('Pedido') + painelCarrinho(), 'carrinho'); break;
    case 'camera': await camera(); break;
    case 'pagar': abrirPagamento(); break;
    case 'forma': PAG.forma = v; janelaPagamento(); break;
    case 'addPag': adicionarPagamento(); break;
    case 'tirarPag': PAG.pags.splice(Number(v), 1); janelaPagamento(); break;
    case 'confirmarVenda': await confirmarVenda(el); break;
    case 'zapRecibo': { const vd = VENDAS.find(x => x.id === v); if (vd) abrirWhats(CLIENTES.find(c => c.id === vd.cliente_id)?.telefone || '', textoRecibo(vd)); break; }
    case 'venda': { const vd = VENDAS.find(x => x.id === v); if (vd) recibo(vd); break; }
    case 'cancelarVenda': abrirModal(cab('Cancelar venda') + `<form id="fCancelar" data-id="${v}"><p class="sub">O estoque volta, a venda sai do fiado e do financeiro. Esta ação fica registrada com o seu nome.</p><label>Motivo</label><input name="motivo" required minlength="3" maxlength="200" placeholder="Ex. cliente desistiu">${linhaErro}<div class="btn-row"><button class="btn perigo" style="flex:1">Cancelar venda</button></div></form>`, 'cancelar'); break;
    case 'produto': janelaProduto(v); break;
    case 'importar': janelaImportar(); break;
    case 'reposicao': janelaReposicao(); break;
    case 'copiarRep': { const t = $('#repTexto'); t.select(); try { await navigator.clipboard.writeText(t.value); toast('Lista copiada.'); } catch (x) { toast('Selecione o texto e copie.'); } break; }
    case 'movimento': abrirModal(cab(v === 'sangria' ? 'Sangria' : 'Suprimento') + `<form id="fMov" data-tipo="${v}" class="grid"><p class="sub full">${v === 'sangria' ? 'Dinheiro retirado da gaveta (depósito, pagamento).' : 'Dinheiro colocado na gaveta (mais troco).'}</p>
      <div><label>Valor (R$)</label><input name="valor" inputmode="decimal" required placeholder="0,00"></div><div><label>Motivo (opcional)</label><input name="motivo" maxlength="60"></div>${linhaErro}<div class="full"><button class="btn pri" style="width:100%">Registrar</button></div></form>`, 'mov'); break;
    case 'fecharCaixa': abrirModal(cab('Fechar caixa #' + CAIXA.numero) + `<div class="tiles"><div class="tile"><small>Esperado na gaveta</small><b>${money(CAIXA.resumo?.esperado)}</b></div><div class="tile"><small>Vendas</small><b>${CAIXA.resumo?.vendas || 0} · ${money(CAIXA.resumo?.total)}</b></div></div>
      <form id="fFechar" class="inline" style="margin-top:12px"><div><label>Dinheiro contado (R$)</label><input name="contado" inputmode="decimal" required placeholder="${inMoeda(CAIXA.resumo?.esperado)}"></div><button class="btn pri">Fechar caixa</button></form>${linhaErro}`, 'fecharCaixa'); break;
    case 'cliente': await janelaCliente(v); break;
    case 'novoCliente': janelaNovoCliente(v && v !== 'pagamento' ? v : null, v === 'pagamento' ? 'pagamento' : ''); break;
    case 'cobrar': { const c = CLIENTES.find(x => x.id === v); abrirWhats(c.telefone, `Olá, ${c.nome}! Aqui é da ${CTX.empresa.empresa_nome}. Seu saldo na caderneta está em ${money(c.saldo)}. Qualquer dúvida, é só chamar.`); break; }
  }
}
async function enviar(form, btn) {
  const d = Object.fromEntries(new FormData(form));
  switch (form.id) {
    case 'fPeso': {
      const p = prod(form.dataset.id), q = toNum(d.q);
      if (!(q > 0) || Math.abs(q3(q) - q) > 1e-9) throw Error('Informe a quantidade, como 0,750.');
      if (q > disp(p) + 1e-9) throw Error('Só há ' + qtdTxt(disp(p), p.unidade) + ' disponíveis.');
      if (!(p.preco > 0)) throw Error('Defina o preço de ' + p.nome + '.');
      carrinho[p.id] = q3(q); fecharModal(); atualizarVenda(); toast(p.nome + ' · ' + qtdTxt(q3(q), p.unidade)); break;
    }
    case 'fProduto': await salvarProduto(form); break;
    case 'fImportar': await importar(form, btn); break;
    case 'fAbrir': { const t = toNum(d.troco) ?? 0; if (!(t >= 0)) throw Error('Confira o troco.'); await P.rpc('pdv_abrir_caixa', { p_empresa: EMP, p_troco: c2(t) }); await carregar(); render(); toast('Caixa aberto.'); break; }
    case 'fMov': { const v = toNum(d.valor); if (!(v > 0)) throw Error('Informe o valor.'); await P.rpc('pdv_movimento', { p_empresa: EMP, p_tipo: form.dataset.tipo, p_valor: c2(v), p_motivo: d.motivo || null }); await carregar(); fecharModal(); render(); toast('Registrado.'); break; }
    case 'fFechar': {
      const v = toNum(d.contado); if (!(v >= 0)) throw Error('Informe o dinheiro contado.');
      const r = await P.rpc('pdv_fechar_caixa', { p_empresa: EMP, p_contado: c2(v) }), dif = +r.diferenca;
      await carregar(); render();
      abrirModal(cab('Caixa #' + r.numero + ' fechado') + `<div class="tiles"><div class="tile"><small>Diferença</small><b class="dif ${dif < 0 ? 'neg' : dif > 0 ? 'pos' : ''}">${dif > 0 ? '+' : ''}${money(dif)}</b></div><div class="tile"><small>Esperado · Contado</small><b>${money(r.esperado)} · ${money(r.contado)}</b></div></div>
        <p class="sub" style="margin-top:10px">${dif < 0 ? 'Faltou dinheiro na gaveta.' : dif > 0 ? 'Sobrou dinheiro na gaveta.' : 'O dinheiro confere.'}</p>
        <div class="cupom">${Object.entries(r.resumo?.formas || {}).map(([k, val]) => `<div class="linha"><span class="info">${NOME[k] || k}</span><b>${money(val)}</b></div>`).join('') || 'Nenhuma venda.'}</div>
        <div class="btn-row"><button class="btn pri" style="flex:1" data-act="fechar">Concluir</button></div>`, 'fechado'); break;
    }
    case 'fReceber': { const v = toNum(d.valor); if (!(v > 0)) throw Error('Informe o valor.'); await P.rpc('pdv_receber_fiado', { p_empresa: EMP, p_cliente: form.dataset.id, p_valor: c2(v), p_forma: d.forma }); await carregar(); render(); await janelaCliente(form.dataset.id); toast('Pagamento recebido.'); break; }
    case 'fCliente': await salvarCliente(form); break;
    case 'fCancelar': { const vd = await P.rpc('pdv_cancelar_venda', { p_venda: form.dataset.id, p_motivo: d.motivo }); await carregar(); render(); recibo(vd); toast('Venda cancelada.'); break; }
  }
}
document.addEventListener('click', async ev => {
  const ab = ev.target.closest('#abas button[data-aba]');
  if (ab) { UI.aba = ab.dataset.aba; render(); window.scrollTo(0, 0); return; }
  if (ev.target.id === 'modal') { fecharModal(); if (UI.aba === 'vender') atualizarVenda(); return; }
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  try { await acao(el.dataset.act, el.dataset.v, el); } catch (e) { MODAL ? erroModal(e) : erro(e); }
});
document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = ev.target.querySelector('button:not([type=button])');
  if (btn) btn.disabled = true;
  try { await enviar(ev.target, btn); } catch (e) { erroModal(e); } finally { if (btn && document.body.contains(btn)) btn.disabled = false; }
});
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.id === 'busca') { UI.busca = t.value; $('#prods').innerHTML = cartoes(); }
  if (t.id === 'buscaProd') { UI.buscaProd = t.value; const pos = t.selectionStart; render(); const n = $('#buscaProd'); n.focus(); n.setSelectionRange(pos, pos); }
  if (t.id === 'buscaCli') { UI.buscaCli = t.value; const pos = t.selectionStart; render(); const n = $('#buscaCli'); n.focus(); n.setSelectionRange(pos, pos); }
  if (t.id === 'pgParte') PAG.parte = t.value;
  if (t.id === 'pgRecebido') { PAG.recebido = t.value; const resta = c2(totalCarrinho() - pagoAte()); $('#pgTroco').innerHTML = trocoTxt(parteDinheiro(resta)); }
  if (t.id === 'impTexto') { const n = lerPlanilha(t.value).length; $('#impPrev').textContent = n ? n + (n === 1 ? ' produto reconhecido' : ' produtos reconhecidos') : 'Nenhuma linha reconhecida.'; }
});
document.addEventListener('change', ev => { if (ev.target.id === 'pgCliente') { PAG.cliente = ev.target.value; janelaPagamento(); } });
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && MODAL) { fecharModal(); if (UI.aba === 'vender') atualizarVenda(); return; }
  if (ev.key !== 'Enter' || ev.target.id !== 'busca') return;
  ev.preventDefault();
  const cod = ev.target.value.trim(); if (!cod) return;
  try {
    if (/^\d{4,14}$/.test(cod)) return lerCodigo(cod);
    const l = filtrados(cod).filter(p => p.preco > 0 && disp(p) > 0);
    if (l.length === 1) { acao('add', l[0].id); UI.busca = ''; ev.target.value = ''; }
  } catch (e) { erro(e); }
});

/* ---------------- início ---------------- */
(async function iniciar() {
  try {
    CTX = await P.exigirModulo('pdv'); if (!CTX) return;
    EMP = CTX.empresa.empresa_id;
    GERENTE = !!CTX.admin || ['dono', 'gerente'].includes(CTX.empresa.papel);
    P.barraModulo(CTX, 'Vendas / PDV');
    $('#subtitulo').textContent = CTX.empresa.empresa_nome;
    await carregar(); render();
  } catch (e) {
    console.error(e);
    $('#conteudo').innerHTML = `<div class="card vazio"><b>Não foi possível abrir o sistema de vendas</b>${esc(amigavel(e))}</div>`;
  }
})();
})();
