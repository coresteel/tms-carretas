-- =====================================================================
--  PLATAFORMA KE — 022: MÓDULO VENDAS / PDV (caixa do balcão)
--  Rodar DEPOIS da 021. Pode ser rodado de novo sem erro.
--  Só ACRESCENTA: não apaga tabela, coluna nem regra existente.
--
--  • Usa o MESMO cadastro de produtos e estoque da Loja / Site (loj_produtos):
--    venda no balcão e pedido do site descontam do mesmo saldo.
--  • Fiado usa o cadastro de clientes da empresa (core_clientes).
--  • O que entra de dinheiro vai para o Financeiro (planos com financeiro),
--    como já acontece com as vendas do site.
--  • Preço, atacado, estoque, limite do fiado e caixa aberto são conferidos
--    AQUI, nas funções pdv_*. A tela não consegue burlar.
--
--  Mudanças em tabelas existentes (todas compatíveis com o que já roda):
--   loj_produtos   + colunas opcionais do balcão; estoque e reservado com
--                    3 casas (0,750 kg). Nova regra de acesso para quem tem o
--                    módulo pdv (a regra da loja continua igual).
--   core_clientes  + fiado_limite (0 = sem limite)
--   fin_lancamentos + pdv_venda_id e pdv_fiado_id (ligação com o balcão)
--
--  Depois de rodar: em Administração, ligue "Vendas / PDV" na empresa.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. PRODUTOS: campos do balcão (todos opcionais)
-- ---------------------------------------------------------------------
alter table public.loj_produtos
  add column if not exists codigo_barras     text check (codigo_barras ~ '^\d{8,14}$'),
  add column if not exists codigo_balanca    text check (codigo_balanca ~ '^\d{1,5}$'),
  add column if not exists preco_atacado     numeric(12,2) not null default 0 check (preco_atacado >= 0),
  add column if not exists atacado_min       numeric(12,3) not null default 0 check (atacado_min >= 0),
  add column if not exists grade             text check (length(grade) <= 40),
  add column if not exists variacao          text check (length(variacao) <= 20),
  add column if not exists fornecedor        text check (length(fornecedor) <= 40),
  add column if not exists fornecedor_codigo text check (length(fornecedor_codigo) <= 30),
  add column if not exists controla_estoque  boolean not null default true;

-- Quilo, litro e metro com até 3 casas (0,750 kg). Só aumenta a precisão: nenhum valor muda.
alter table public.loj_produtos
  alter column estoque   type numeric(12,3),
  alter column reservado type numeric(12,3);

create unique index if not exists loj_produtos_barras_uq  on public.loj_produtos(empresa_id, codigo_barras)  where codigo_barras  is not null;
create unique index if not exists loj_produtos_balanca_uq on public.loj_produtos(empresa_id, codigo_balanca) where codigo_balanca is not null;

-- Quem tem o PDV (mesmo sem a Loja / Site) usa o cadastro de produtos.
drop policy if exists "pdv: equipe usa produtos" on public.loj_produtos;
create policy "pdv: equipe usa produtos" on public.loj_produtos for all to authenticated
  using (public.core_modulo_liberado(empresa_id, 'pdv'))
  with check (public.core_modulo_liberado(empresa_id, 'pdv'));

-- Valor em reais para mensagens (1234.5 → 1234,50), sem depender do idioma do servidor
create or replace function public.pdv_brl(p numeric)
returns text language sql immutable set search_path = '' as $$
  select replace(to_char(coalesce(p, 0), 'FM999999990.00'), '.', ',')
$$;

-- Unidades vendidas com casas decimais
create or replace function public.pdv_fracionado(p_unidade text)
returns boolean language sql immutable set search_path = '' as $$
  select lower(btrim(coalesce(p_unidade, ''))) in ('kg','g','l','lt','litro','m','metro','m2','m²','m3','m³')
$$;

-- ---------------------------------------------------------------------
-- 2. CLIENTES: limite do fiado
-- ---------------------------------------------------------------------
alter table public.core_clientes
  add column if not exists fiado_limite numeric(12,2) not null default 0 check (fiado_limite >= 0);

-- ---------------------------------------------------------------------
-- 3. TABELAS DO PDV
-- ---------------------------------------------------------------------
create table if not exists public.pdv_caixas (
  id           uuid primary key default gen_random_uuid(),
  empresa_id   uuid not null references public.core_empresas(id) on delete cascade,
  numero       int  not null,
  status       text not null default 'aberto' check (status in ('aberto','fechado')),
  troco        numeric(12,2) not null default 0 check (troco >= 0),
  aberto_por   uuid references auth.users(id) on delete set null,
  aberto_em    timestamptz not null default now(),
  fechado_por  uuid references auth.users(id) on delete set null,
  fechado_em   timestamptz,
  esperado     numeric(12,2),
  contado      numeric(12,2),
  resumo       jsonb,
  unique (empresa_id, numero)
);
-- Um caixa aberto por empresa
create unique index if not exists pdv_caixas_um_aberto on public.pdv_caixas(empresa_id) where status = 'aberto';
create index if not exists pdv_caixas_lista_idx on public.pdv_caixas(empresa_id, numero desc);

create table if not exists public.pdv_movimentos (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references public.core_empresas(id) on delete cascade,
  caixa_id    uuid not null references public.pdv_caixas(id) on delete cascade,
  tipo        text not null check (tipo in ('sangria','suprimento')),
  valor       numeric(12,2) not null check (valor > 0),
  motivo      text check (length(motivo) <= 60),
  criado_por  uuid references auth.users(id) on delete set null default auth.uid(),
  criado_em   timestamptz not null default now()
);
create index if not exists pdv_movimentos_caixa_idx on public.pdv_movimentos(caixa_id, criado_em);

create table if not exists public.pdv_vendas (
  id                  uuid primary key default gen_random_uuid(),
  empresa_id          uuid not null references public.core_empresas(id) on delete cascade,
  numero              int  not null,
  caixa_id            uuid references public.pdv_caixas(id) on delete set null,
  cliente_id          uuid references public.core_clientes(id) on delete set null,
  cliente_nome        text,
  itens               jsonb not null,          -- [{id,nome,unidade,qtd,preco,total,atacado,baixa}]
  total               numeric(12,2) not null check (total > 0),
  pagamentos          jsonb not null,          -- [{forma,valor}]  forma: dinheiro|pix|debito|credito|fiado
  recebido            numeric(12,2) not null default 0,
  troco               numeric(12,2) not null default 0,
  status              text not null default 'paga' check (status in ('paga','cancelada')),
  cancelado_por       uuid references auth.users(id) on delete set null,
  cancelado_em        timestamptz,
  cancelamento_motivo text check (length(cancelamento_motivo) <= 200),
  criado_por          uuid references auth.users(id) on delete set null default auth.uid(),
  criado_em           timestamptz not null default now(),
  unique (empresa_id, numero)
);
create index if not exists pdv_vendas_lista_idx on public.pdv_vendas(empresa_id, criado_em desc);
create index if not exists pdv_vendas_caixa_idx on public.pdv_vendas(caixa_id);

-- Caderneta: compra no fiado soma, pagamento abate
create table if not exists public.pdv_fiado (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references public.core_empresas(id) on delete cascade,
  cliente_id  uuid not null references public.core_clientes(id) on delete cascade,
  tipo        text not null check (tipo in ('compra','pagamento')),
  valor       numeric(12,2) not null check (valor > 0),
  venda_id    uuid references public.pdv_vendas(id) on delete cascade,
  forma       text check (forma in ('dinheiro','pix','debito','credito')),
  caixa_id    uuid references public.pdv_caixas(id) on delete set null,
  criado_por  uuid references auth.users(id) on delete set null default auth.uid(),
  criado_em   timestamptz not null default now()
);
create index if not exists pdv_fiado_cliente_idx on public.pdv_fiado(empresa_id, cliente_id, criado_em desc);

-- Financeiro: ligação com a venda do balcão e com o fiado recebido
alter table public.fin_lancamentos
  add column if not exists pdv_venda_id uuid unique references public.pdv_vendas(id) on delete cascade,
  add column if not exists pdv_fiado_id uuid unique references public.pdv_fiado(id) on delete cascade;

create or replace function public.pdv_fin_confere()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.pdv_venda_id is not null and new.empresa_id is distinct from (select empresa_id from public.pdv_vendas where id = new.pdv_venda_id) then
    raise exception 'A venda precisa ser da mesma empresa do lançamento';
  end if;
  if new.pdv_fiado_id is not null and new.empresa_id is distinct from (select empresa_id from public.pdv_fiado where id = new.pdv_fiado_id) then
    raise exception 'O recebimento precisa ser da mesma empresa do lançamento';
  end if;
  return new;
end $$;
drop trigger if exists pdv_fin_confere on public.fin_lancamentos;
create trigger pdv_fin_confere before insert or update on public.fin_lancamentos
  for each row execute function public.pdv_fin_confere();

-- ---------------------------------------------------------------------
-- 4. ACESSO: a equipe LÊ; tudo que grava passa pelas funções abaixo
-- ---------------------------------------------------------------------
alter table public.pdv_caixas     enable row level security;
alter table public.pdv_movimentos enable row level security;
alter table public.pdv_vendas     enable row level security;
alter table public.pdv_fiado      enable row level security;

drop policy if exists "pdv: equipe lê" on public.pdv_caixas;
drop policy if exists "pdv: equipe lê" on public.pdv_movimentos;
drop policy if exists "pdv: equipe lê" on public.pdv_vendas;
drop policy if exists "pdv: equipe lê" on public.pdv_fiado;
create policy "pdv: equipe lê" on public.pdv_caixas     for select to authenticated using (public.core_modulo_liberado(empresa_id, 'pdv') or public.core_e_admin());
create policy "pdv: equipe lê" on public.pdv_movimentos for select to authenticated using (public.core_modulo_liberado(empresa_id, 'pdv') or public.core_e_admin());
create policy "pdv: equipe lê" on public.pdv_vendas     for select to authenticated using (public.core_modulo_liberado(empresa_id, 'pdv') or public.core_e_admin());
create policy "pdv: equipe lê" on public.pdv_fiado      for select to authenticated using (public.core_modulo_liberado(empresa_id, 'pdv') or public.core_e_admin());

revoke all on public.pdv_caixas, public.pdv_movimentos, public.pdv_vendas, public.pdv_fiado from anon, authenticated;
grant select on public.pdv_caixas, public.pdv_movimentos, public.pdv_vendas, public.pdv_fiado to authenticated;

-- ---------------------------------------------------------------------
-- 5. FUNÇÕES (regras do caixa, da venda e do fiado)
-- ---------------------------------------------------------------------
create or replace function public.pdv_exige(p_empresa uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  -- membro da empresa com o módulo ligado, ou o administrador da plataforma (como nos outros módulos)
  if not (public.core_modulo_liberado(p_empresa, 'pdv')
          or (public.core_e_admin() and exists (select 1 from public.core_empresa_modulos em
                where em.empresa_id = p_empresa and em.modulo = 'pdv' and em.ativo))) then
    raise exception 'O sistema de vendas não está liberado para esta empresa.' using errcode = 'P0001';
  end if;
end $$;

create or replace function public.pdv_saldo(p_cliente uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when tipo = 'compra' then valor else -valor end), 0)
    from public.pdv_fiado where cliente_id = p_cliente
$$;

-- Resumo de um caixa: vendas por forma, fiado recebido, sangrias e dinheiro esperado na gaveta
create or replace function public.pdv_resumo(p_caixa uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with c as (select * from public.pdv_caixas where id = p_caixa),
  v as (select count(*) n, coalesce(sum(total), 0) total from public.pdv_vendas where caixa_id = p_caixa and status = 'paga'),
  f as (select p->>'forma' forma, sum((p->>'valor')::numeric) valor
          from public.pdv_vendas, jsonb_array_elements(pagamentos) p
         where caixa_id = p_caixa and status = 'paga' group by 1),
  r as (select forma, sum(valor) valor from public.pdv_fiado where caixa_id = p_caixa and tipo = 'pagamento' group by 1),
  m as (select coalesce(sum(valor) filter (where tipo = 'suprimento'), 0) sup, coalesce(sum(valor) filter (where tipo = 'sangria'), 0) san
          from public.pdv_movimentos where caixa_id = p_caixa)
  select jsonb_build_object(
    'vendas', v.n, 'total', v.total,
    'formas', coalesce((select jsonb_object_agg(forma, valor) from f), '{}'::jsonb),
    'fiado_recebido', coalesce((select jsonb_object_agg(forma, valor) from r), '{}'::jsonb),
    'suprimentos', m.sup, 'sangrias', m.san, 'troco', c.troco,
    'esperado', c.troco + coalesce((select valor from f where forma = 'dinheiro'), 0)
              + coalesce((select valor from r where forma = 'dinheiro'), 0) + m.sup - m.san)
  from c, v, m
$$;

-- Caixa aberto da empresa (com o resumo) ou null
create or replace function public.pdv_caixa_atual(p_empresa uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v public.pdv_caixas%rowtype;
begin
  perform public.pdv_exige(p_empresa);
  select * into v from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto';
  if not found then return null; end if;
  return to_jsonb(v) || jsonb_build_object('resumo', public.pdv_resumo(v.id));
end $$;

create or replace function public.pdv_abrir_caixa(p_empresa uuid, p_troco numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.pdv_caixas%rowtype;
begin
  perform public.pdv_exige(p_empresa);
  if p_troco is null or p_troco < 0 or p_troco > 1000000 then raise exception 'Confira o troco inicial.'; end if;
  perform pg_advisory_xact_lock(hashtext('pdv-caixa-' || p_empresa::text));
  if exists (select 1 from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto') then
    raise exception 'Já existe um caixa aberto. Feche antes de abrir outro.';
  end if;
  insert into public.pdv_caixas (empresa_id, numero, troco, aberto_por)
  values (p_empresa, (select coalesce(max(numero), 0) + 1 from public.pdv_caixas where empresa_id = p_empresa), round(p_troco, 2), auth.uid())
  returning * into v;
  return to_jsonb(v);
end $$;

create or replace function public.pdv_movimento(p_empresa uuid, p_tipo text, p_valor numeric, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.pdv_caixas%rowtype; v_val numeric := round(p_valor, 2);
begin
  perform public.pdv_exige(p_empresa);
  select * into c from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto' for update;
  if not found then raise exception 'Abra o caixa primeiro.'; end if;
  if p_tipo not in ('sangria','suprimento') then raise exception 'Movimento inválido.'; end if;
  if v_val is null or v_val <= 0 or v_val > 1000000 then raise exception 'Informe o valor.'; end if;
  if p_tipo = 'sangria' and v_val > (public.pdv_resumo(c.id)->>'esperado')::numeric then
    raise exception 'A sangria passa do dinheiro que está no caixa.';
  end if;
  insert into public.pdv_movimentos (empresa_id, caixa_id, tipo, valor, motivo, criado_por)
  values (p_empresa, c.id, p_tipo, v_val, nullif(left(btrim(coalesce(p_motivo, '')), 60), ''), auth.uid());
  return public.pdv_resumo(c.id);
end $$;

create or replace function public.pdv_fechar_caixa(p_empresa uuid, p_contado numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.pdv_caixas%rowtype; v_res jsonb;
begin
  perform public.pdv_exige(p_empresa);
  select * into c from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto' for update;
  if not found then raise exception 'O caixa já está fechado.'; end if;
  if p_contado is null or p_contado < 0 or p_contado > 10000000 then raise exception 'Informe o dinheiro contado.'; end if;
  v_res := public.pdv_resumo(c.id);
  update public.pdv_caixas
     set status = 'fechado', fechado_por = auth.uid(), fechado_em = now(), contado = round(p_contado, 2),
         esperado = (v_res->>'esperado')::numeric, resumo = v_res
   where id = c.id returning * into c;
  return to_jsonb(c) || jsonb_build_object('diferenca', c.contado - c.esperado);
end $$;

-- VENDA. p_itens: [{id, qtd}]  p_pagamentos: [{forma, valor}] (um valor null = o que faltar)
create or replace function public.pdv_vender(p_empresa uuid, p_itens jsonb, p_pagamentos jsonb,
                                             p_cliente uuid default null, p_recebido numeric default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c public.pdv_caixas%rowtype; p public.loj_produtos%rowtype; cli public.core_clientes%rowtype; v public.pdv_vendas%rowtype;
  it jsonb; pg jsonb; v_qtd numeric; v_preco numeric; v_linha numeric; v_total numeric := 0; v_itens jsonb := '[]';
  v_ids uuid[] := '{}'; v_formas text[] := '{}'; v_pags jsonb := '[]'; v_soma numeric := 0; v_resto int := 0;
  v_forma text; v_val numeric; v_fiado numeric := 0; v_din numeric := 0; v_rec numeric; v_num int; v_recebido_agora numeric;
begin
  perform public.pdv_exige(p_empresa);
  select * into c from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto' for update;
  if not found then raise exception 'Abra o caixa antes de vender.'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 then raise exception 'O pedido está vazio.'; end if;
  if jsonb_array_length(p_itens) > 300 then raise exception 'Pedido grande demais.'; end if;

  -- itens em ordem de id: trava os produtos sempre na mesma ordem (evita travamento entre dois caixas)
  for it in select value from jsonb_array_elements(p_itens) order by value->>'id' loop
    begin v_qtd := (it->>'qtd')::numeric; exception when others then v_qtd := null; end;
    select * into p from public.loj_produtos where id = (it->>'id')::uuid and empresa_id = p_empresa for update;
    if not found then raise exception 'Um produto do pedido não existe mais. Atualize a tela.'; end if;
    if p.id = any(v_ids) then raise exception 'Produto repetido no pedido: %', p.nome; end if;
    v_ids := v_ids || p.id;
    if v_qtd is null or v_qtd <= 0 or v_qtd > 9999 or v_qtd <> round(v_qtd, 3)
       or (not public.pdv_fracionado(p.unidade) and v_qtd <> trunc(v_qtd)) then
      raise exception 'Quantidade inválida de %.', p.nome;
    end if;
    if p.preco <= 0 then raise exception 'Defina o preço de % antes de vender.', p.nome; end if;
    if p.controla_estoque and p.estoque - p.reservado < v_qtd then
      raise exception 'Estoque insuficiente de % (disponível: %).', p.nome, replace(rtrim(rtrim(to_char(greatest(p.estoque - p.reservado, 0), 'FM999999990.000'), '0'), '.'), '.', ',');
    end if;
    v_preco := case when p.preco_atacado > 0 and p.preco_atacado < p.preco and p.atacado_min > 0 and v_qtd >= p.atacado_min
                    then p.preco_atacado else p.preco end;
    v_linha := round(v_preco * v_qtd, 2);
    v_total := v_total + v_linha;
    if p.controla_estoque then
      update public.loj_produtos set estoque = estoque - v_qtd where id = p.id;
    end if;
    v_itens := v_itens || jsonb_build_object('id', p.id, 'nome', p.nome, 'unidade', p.unidade, 'qtd', v_qtd,
      'preco', v_preco, 'total', v_linha, 'atacado', v_preco <> p.preco, 'baixa', p.controla_estoque);
  end loop;

  -- pagamentos
  if jsonb_typeof(p_pagamentos) is distinct from 'array' or jsonb_array_length(p_pagamentos) not between 1 and 5 then
    raise exception 'Escolha a forma de pagamento.';
  end if;
  for pg in select value from jsonb_array_elements(p_pagamentos) loop
    v_forma := pg->>'forma';
    if v_forma is null or v_forma not in ('dinheiro','pix','debito','credito','fiado') then raise exception 'Forma de pagamento inválida.'; end if;
    if v_forma = any(v_formas) then raise exception 'Forma de pagamento repetida.'; end if;
    v_formas := v_formas || v_forma;
    if pg->>'valor' is null then v_resto := v_resto + 1; continue; end if;
    v_val := round((pg->>'valor')::numeric, 2);
    if v_val <= 0 then raise exception 'Confira os valores do pagamento.'; end if;
    v_soma := v_soma + v_val;
    v_pags := v_pags || jsonb_build_object('forma', v_forma, 'valor', v_val);
  end loop;
  if v_resto > 1 then raise exception 'Só uma forma pode ficar com o restante.'; end if;
  if v_resto = 1 then
    if v_total - v_soma <= 0 then raise exception 'Os valores informados já passam do total.'; end if;
    select value->>'forma' into v_forma from jsonb_array_elements(p_pagamentos) where value->>'valor' is null;
    v_pags := v_pags || jsonb_build_object('forma', v_forma, 'valor', v_total - v_soma);
    v_soma := v_total;
  end if;
  if v_soma <> v_total then
    raise exception 'A soma dos pagamentos (R$ %) precisa ser igual ao total (R$ %).', public.pdv_brl(v_soma), public.pdv_brl(v_total);
  end if;
  select coalesce(sum((x->>'valor')::numeric) filter (where x->>'forma' = 'fiado'), 0),
         coalesce(sum((x->>'valor')::numeric) filter (where x->>'forma' = 'dinheiro'), 0)
    into v_fiado, v_din from jsonb_array_elements(v_pags) x;

  -- cliente e fiado
  if p_cliente is not null then
    select * into cli from public.core_clientes where id = p_cliente and empresa_id = p_empresa for update;
    if not found then raise exception 'Cliente não encontrado.'; end if;
  end if;
  if v_fiado > 0 then
    if cli.id is null then raise exception 'Escolha o cliente do fiado.'; end if;
    if cli.fiado_limite > 0 and public.pdv_saldo(cli.id) + v_fiado > cli.fiado_limite then
      raise exception 'O fiado passa do limite de % (disponível: R$ %).', cli.nome,
        public.pdv_brl(greatest(cli.fiado_limite - public.pdv_saldo(cli.id), 0));
    end if;
  end if;

  -- troco
  v_rec := case when v_din > 0 then round(coalesce(p_recebido, v_din), 2) else 0 end;
  if v_din > 0 and v_rec < v_din then raise exception 'O valor recebido é menor que a parte em dinheiro.'; end if;

  perform pg_advisory_xact_lock(hashtext('pdv-venda-' || p_empresa::text));
  select coalesce(max(numero), 0) + 1 into v_num from public.pdv_vendas where empresa_id = p_empresa;
  insert into public.pdv_vendas (empresa_id, numero, caixa_id, cliente_id, cliente_nome, itens, total, pagamentos, recebido, troco, criado_por)
  values (p_empresa, v_num, c.id, cli.id, cli.nome, v_itens, v_total, v_pags, v_rec, v_rec - v_din, auth.uid())
  returning * into v;

  if v_fiado > 0 then
    insert into public.pdv_fiado (empresa_id, cliente_id, tipo, valor, venda_id, caixa_id, criado_por)
    values (p_empresa, cli.id, 'compra', v_fiado, v.id, c.id, auth.uid());
  end if;

  -- Financeiro: entra o que foi recebido agora (o fiado entra quando o cliente pagar)
  v_recebido_agora := v_total - v_fiado;
  if v_recebido_agora > 0 and public.core_plano_tem(p_empresa, 'financeiro') then
    insert into public.fin_lancamentos (empresa_id, tipo, descricao, categoria, valor, vencimento, pago_em, forma, obs, pdv_venda_id, criado_por)
    values (p_empresa, 'entrada', left('Venda no balcão #' || v_num || coalesce(' · ' || cli.nome, ''), 120), 'Vendas do balcão',
            v_recebido_agora, current_date, current_date,
            (select case when count(*) > 1 then 'outro'
                         when min(x->>'forma') = 'dinheiro' then 'dinheiro'
                         when min(x->>'forma') = 'pix' then 'pix' else 'cartao' end
               from jsonb_array_elements(v_pags) x where x->>'forma' <> 'fiado'),
            left((select string_agg(x->>'forma' || ' ' || public.pdv_brl((x->>'valor')::numeric), ' + ')
                    from jsonb_array_elements(v_pags) x), 500),
            v.id, auth.uid());
  end if;

  return to_jsonb(v);
end $$;

-- Cancelar venda (dono ou gerente): devolve o estoque, tira do fiado e do financeiro
create or replace function public.pdv_cancelar_venda(p_venda uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.pdv_vendas%rowtype; it jsonb;
begin
  select * into v from public.pdv_vendas where id = p_venda for update;
  if not found then raise exception 'Venda não encontrada.'; end if;
  perform public.pdv_exige(v.empresa_id);
  if coalesce(public.core_papel(v.empresa_id), '') not in ('dono','gerente') and not public.core_e_admin() then
    raise exception 'Só o dono ou o gerente pode cancelar uma venda.';
  end if;
  if v.status <> 'paga' then raise exception 'Esta venda já foi cancelada.'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Informe o motivo do cancelamento.'; end if;
  for it in select value from jsonb_array_elements(v.itens) order by value->>'id' loop
    if coalesce((it->>'baixa')::boolean, true) then
      update public.loj_produtos set estoque = estoque + (it->>'qtd')::numeric
       where id = (it->>'id')::uuid and empresa_id = v.empresa_id;
    end if;
  end loop;
  delete from public.pdv_fiado where venda_id = v.id;
  delete from public.fin_lancamentos where pdv_venda_id = v.id;
  update public.pdv_vendas set status = 'cancelada', cancelado_por = auth.uid(), cancelado_em = now(),
         cancelamento_motivo = left(btrim(p_motivo), 200)
   where id = v.id returning * into v;
  return to_jsonb(v);
end $$;

-- Receber pagamento do fiado
create or replace function public.pdv_receber_fiado(p_empresa uuid, p_cliente uuid, p_valor numeric, p_forma text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare cli public.core_clientes%rowtype; c public.pdv_caixas%rowtype; v_val numeric := round(p_valor, 2); v_saldo numeric; f public.pdv_fiado%rowtype;
begin
  perform public.pdv_exige(p_empresa);
  select * into cli from public.core_clientes where id = p_cliente and empresa_id = p_empresa for update;
  if not found then raise exception 'Cliente não encontrado.'; end if;
  if p_forma is null or p_forma not in ('dinheiro','pix','debito','credito') then raise exception 'Escolha a forma do recebimento.'; end if;
  v_saldo := public.pdv_saldo(cli.id);
  if v_val is null or v_val <= 0 then raise exception 'Informe o valor recebido.'; end if;
  if v_val > v_saldo then raise exception 'O valor passa da dívida de % (R$ %).', cli.nome, public.pdv_brl(v_saldo); end if;
  select * into c from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto';
  if p_forma = 'dinheiro' and c.id is null then raise exception 'Abra o caixa para receber em dinheiro.'; end if;
  insert into public.pdv_fiado (empresa_id, cliente_id, tipo, valor, forma, caixa_id, criado_por)
  values (p_empresa, cli.id, 'pagamento', v_val, p_forma, c.id, auth.uid()) returning * into f;
  if public.core_plano_tem(p_empresa, 'financeiro') then
    insert into public.fin_lancamentos (empresa_id, tipo, descricao, categoria, valor, vencimento, pago_em, forma, pdv_fiado_id, criado_por)
    values (p_empresa, 'entrada', left('Fiado recebido · ' || cli.nome, 120), 'Vendas do balcão', v_val, current_date, current_date,
            case p_forma when 'dinheiro' then 'dinheiro' when 'pix' then 'pix' else 'cartao' end, f.id, auth.uid());
  end if;
  return jsonb_build_object('saldo', v_saldo - v_val);
end $$;

-- Clientes com o saldo do fiado
create or replace function public.pdv_clientes(p_empresa uuid)
returns table (id uuid, nome text, telefone text, fiado_limite numeric, saldo numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.pdv_exige(p_empresa);
  return query
    select c.id, c.nome, c.telefone, c.fiado_limite,
           coalesce(sum(case when f.tipo = 'compra' then f.valor else -f.valor end), 0)::numeric
      from public.core_clientes c
      left join public.pdv_fiado f on f.cliente_id = c.id
     where c.empresa_id = p_empresa
     group by c.id
     order by 5 desc, c.nome;
end $$;

-- Permissões das funções
revoke all on function public.pdv_brl(numeric), public.pdv_exige(uuid), public.pdv_saldo(uuid), public.pdv_resumo(uuid), public.pdv_fin_confere(),
  public.pdv_caixa_atual(uuid), public.pdv_abrir_caixa(uuid, numeric), public.pdv_movimento(uuid, text, numeric, text),
  public.pdv_fechar_caixa(uuid, numeric), public.pdv_vender(uuid, jsonb, jsonb, uuid, numeric),
  public.pdv_cancelar_venda(uuid, text), public.pdv_receber_fiado(uuid, uuid, numeric, text), public.pdv_clientes(uuid)
  from public, anon;
-- No Supabase as funções novas já nascem liberadas para 'authenticated': as internas
-- (saldo e resumo sem checagem de empresa) ficam só para uso dentro das outras funções.
revoke all on function public.pdv_brl(numeric), public.pdv_exige(uuid), public.pdv_saldo(uuid), public.pdv_resumo(uuid), public.pdv_fin_confere()
  from authenticated;
grant execute on function public.pdv_fracionado(text) to authenticated;
grant execute on function public.pdv_caixa_atual(uuid), public.pdv_abrir_caixa(uuid, numeric), public.pdv_movimento(uuid, text, numeric, text),
  public.pdv_fechar_caixa(uuid, numeric), public.pdv_vender(uuid, jsonb, jsonb, uuid, numeric),
  public.pdv_cancelar_venda(uuid, text), public.pdv_receber_fiado(uuid, uuid, numeric, text), public.pdv_clientes(uuid)
  to authenticated;

-- ---------------------------------------------------------------------
-- 6. REGISTRA O MÓDULO
-- ---------------------------------------------------------------------
insert into public.core_modulos (codigo, nome, descricao, icone, ordem) values
  ('pdv', 'Vendas / PDV', 'Caixa do balcão: venda rápida, código de barras, quilo, pagamento dividido, fiado e fechamento de caixa. Usa o mesmo estoque da Loja / Site.', 'cart', 13)
on conflict (codigo) do update
  set nome = excluded.nome, descricao = excluded.descricao, icone = excluded.icone, ordem = excluded.ordem;

commit;
