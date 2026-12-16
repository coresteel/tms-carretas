-- =====================================================================
--  PLATAFORMA KE — 023: VENDAS / PDV v2
--  Rodar DEPOIS da 022. Pode ser rodado de novo sem erro. Só acrescenta.
--
--  • Maquininha: a venda com Pix ou cartão termina como APROVADA, RECUSADA
--    ou PENDENTE (o que a maquininha mostrou). Pendente segura o estoque e
--    só entra no fiado/financeiro quando for aprovada depois.
--  • Cozinha e entrega: venda paga pode entrar no quadro de pedidos
--    (em preparo → pronto → saiu para entrega → entregue), conforme a
--    configuração da empresa (core_empresa_modulos.config do módulo pdv:
--    {"cozinha": true|false, "entrega": true|false, "estoque_baixo": 5}).
--  • Detalhe da venda: cada item guarda o estoque antes e depois.
--  • pdv_vender continua aceitando a chamada antiga (parâmetros novos têm padrão).
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Vendas: situação da maquininha, entrega e etapa do pedido
-- ---------------------------------------------------------------------
alter table public.pdv_vendas drop constraint if exists pdv_vendas_status_check;
alter table public.pdv_vendas add constraint pdv_vendas_status_check
  check (status in ('paga','pendente','recusada','cancelada'));
alter table public.pdv_vendas
  add column if not exists entrega        boolean not null default false,
  add column if not exists endereco       text check (length(endereco) <= 200),
  add column if not exists obs            text check (length(obs) <= 200),
  add column if not exists etapa          text check (etapa in ('preparo','pronto','saiu','entregue')),
  add column if not exists etapa_em       timestamptz,
  add column if not exists confirmado_em  timestamptz,
  add column if not exists confirmado_por uuid references auth.users(id) on delete set null;
create index if not exists pdv_vendas_etapa_idx    on public.pdv_vendas(empresa_id, etapa) where etapa in ('preparo','pronto','saiu');
create index if not exists pdv_vendas_pendente_idx on public.pdv_vendas(empresa_id) where status = 'pendente';

-- ---------------------------------------------------------------------
-- 2. Funções internas
-- ---------------------------------------------------------------------
create or replace function public.pdv_cfg(p_empresa uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select config from public.core_empresa_modulos where empresa_id = p_empresa and modulo = 'pdv'), '{}'::jsonb)
$$;

-- Venda aprovada: entra no fiado e no financeiro e, se for o caso, no quadro de pedidos
create or replace function public.pdv_efetivar(p_venda uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v public.pdv_vendas%rowtype; cli public.core_clientes%rowtype; cfg jsonb; v_fiado numeric; v_receb numeric; v_forma text;
begin
  select * into v from public.pdv_vendas where id = p_venda for update;
  cfg := public.pdv_cfg(v.empresa_id);
  select coalesce(sum((x->>'valor')::numeric) filter (where x->>'forma' = 'fiado'), 0) into v_fiado from jsonb_array_elements(v.pagamentos) x;
  if v_fiado > 0 then
    select * into cli from public.core_clientes where id = v.cliente_id for update;
    if cli.id is null then raise exception 'Escolha o cliente do fiado.'; end if;
    if cli.fiado_limite > 0 and public.pdv_saldo(cli.id) + v_fiado > cli.fiado_limite then
      raise exception 'O fiado passa do limite de % (disponível: R$ %).', cli.nome,
        public.pdv_brl(greatest(cli.fiado_limite - public.pdv_saldo(cli.id), 0));
    end if;
    insert into public.pdv_fiado (empresa_id, cliente_id, tipo, valor, venda_id, caixa_id, criado_por)
    values (v.empresa_id, cli.id, 'compra', v_fiado, v.id, v.caixa_id, auth.uid());
  end if;
  v_receb := v.total - v_fiado;
  if v_receb > 0 and public.core_plano_tem(v.empresa_id, 'financeiro') then
    select case when count(*) > 1 then 'outro' when min(x->>'forma') = 'dinheiro' then 'dinheiro'
                when min(x->>'forma') = 'pix' then 'pix' else 'cartao' end
      into v_forma from jsonb_array_elements(v.pagamentos) x where x->>'forma' <> 'fiado';
    insert into public.fin_lancamentos (empresa_id, tipo, descricao, categoria, valor, vencimento, pago_em, forma, obs, pdv_venda_id, criado_por)
    values (v.empresa_id, 'entrada', left('Venda no balcão #' || v.numero || coalesce(' · ' || v.cliente_nome, ''), 120), 'Vendas do balcão',
            v_receb, current_date, current_date, v_forma,
            left((select string_agg(x->>'forma' || ' ' || public.pdv_brl((x->>'valor')::numeric), ' + ') from jsonb_array_elements(v.pagamentos) x), 500),
            v.id, auth.uid())
    on conflict (pdv_venda_id) do nothing;
  end if;
  update public.pdv_vendas
     set status = 'paga', confirmado_em = now(), confirmado_por = auth.uid(),
         etapa = case when coalesce((cfg->>'cozinha')::boolean, false) then 'preparo' when v.entrega then 'pronto' end,
         etapa_em = now()
   where id = v.id;
end $$;

-- Resumo do caixa (agora com as vendas pendentes)
create or replace function public.pdv_resumo(p_caixa uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with c as (select * from public.pdv_caixas where id = p_caixa),
  v as (select count(*) filter (where status = 'paga') n, coalesce(sum(total) filter (where status = 'paga'), 0) total,
               count(*) filter (where status = 'pendente') np, coalesce(sum(total) filter (where status = 'pendente'), 0) tp
          from public.pdv_vendas where caixa_id = p_caixa),
  f as (select p->>'forma' forma, sum((p->>'valor')::numeric) valor
          from public.pdv_vendas, jsonb_array_elements(pagamentos) p
         where caixa_id = p_caixa and status = 'paga' group by 1),
  r as (select forma, sum(valor) valor from public.pdv_fiado where caixa_id = p_caixa and tipo = 'pagamento' group by 1),
  m as (select coalesce(sum(valor) filter (where tipo = 'suprimento'), 0) sup, coalesce(sum(valor) filter (where tipo = 'sangria'), 0) san
          from public.pdv_movimentos where caixa_id = p_caixa)
  select jsonb_build_object(
    'vendas', v.n, 'total', v.total, 'pendentes', v.np, 'total_pendente', v.tp,
    'formas', coalesce((select jsonb_object_agg(forma, valor) from f), '{}'::jsonb),
    'fiado_recebido', coalesce((select jsonb_object_agg(forma, valor) from r), '{}'::jsonb),
    'suprimentos', m.sup, 'sangrias', m.san, 'troco', c.troco,
    'esperado', c.troco + coalesce((select valor from f where forma = 'dinheiro'), 0)
              + coalesce((select valor from r where forma = 'dinheiro'), 0) + m.sup - m.san)
  from c, v, m
$$;

-- ---------------------------------------------------------------------
-- 3. VENDA (substitui a da 022; a chamada antiga continua funcionando)
--    p_situacao: 'paga' | 'pendente' | 'recusada' (resultado da maquininha)
-- ---------------------------------------------------------------------
drop function if exists public.pdv_vender(uuid, jsonb, jsonb, uuid, numeric);
create or replace function public.pdv_vender(p_empresa uuid, p_itens jsonb, p_pagamentos jsonb,
    p_cliente uuid default null, p_recebido numeric default null, p_situacao text default 'paga',
    p_entrega boolean default false, p_endereco text default null, p_obs text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c public.pdv_caixas%rowtype; p public.loj_produtos%rowtype; cli public.core_clientes%rowtype; v public.pdv_vendas%rowtype;
  cfg jsonb := public.pdv_cfg(p_empresa);
  it jsonb; pg jsonb; v_qtd numeric; v_preco numeric; v_linha numeric; v_total numeric := 0; v_itens jsonb := '[]';
  v_ids uuid[] := '{}'; v_formas text[] := '{}'; v_pags jsonb := '[]'; v_soma numeric := 0; v_resto int := 0;
  v_forma text; v_val numeric; v_fiado numeric := 0; v_din numeric := 0; v_rec numeric; v_num int; v_baixa boolean;
  v_sit text := coalesce(p_situacao, 'paga');
begin
  perform public.pdv_exige(p_empresa);
  if v_sit not in ('paga','pendente','recusada') then raise exception 'Situação da venda inválida.'; end if;
  select * into c from public.pdv_caixas where empresa_id = p_empresa and status = 'aberto' for update;
  if not found then raise exception 'Abra o caixa antes de vender.'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 then raise exception 'O pedido está vazio.'; end if;
  if jsonb_array_length(p_itens) > 300 then raise exception 'Pedido grande demais.'; end if;
  if coalesce(p_entrega, false) then
    if not coalesce((cfg->>'entrega')::boolean, false) then raise exception 'A entrega não está ligada para esta empresa.'; end if;
    if length(btrim(coalesce(p_endereco, ''))) < 5 then raise exception 'Informe o endereço da entrega.'; end if;
  end if;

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
    v_baixa := p.controla_estoque and v_sit <> 'recusada';
    if v_baixa and p.estoque - p.reservado < v_qtd then
      raise exception 'Estoque insuficiente de % (disponível: %).', p.nome,
        replace(rtrim(rtrim(to_char(greatest(p.estoque - p.reservado, 0), 'FM999999990.000'), '0'), '.'), '.', ',');
    end if;
    v_preco := case when p.preco_atacado > 0 and p.preco_atacado < p.preco and p.atacado_min > 0 and v_qtd >= p.atacado_min
                    then p.preco_atacado else p.preco end;
    v_linha := round(v_preco * v_qtd, 2);
    v_total := v_total + v_linha;
    if v_baixa then update public.loj_produtos set estoque = estoque - v_qtd where id = p.id; end if;
    v_itens := v_itens || jsonb_build_object('id', p.id, 'nome', p.nome, 'unidade', p.unidade, 'qtd', v_qtd,
      'preco', v_preco, 'total', v_linha, 'atacado', v_preco <> p.preco, 'baixa', v_baixa,
      'antes', case when p.controla_estoque then p.estoque end,
      'depois', case when v_baixa then p.estoque - v_qtd when p.controla_estoque then p.estoque end);
  end loop;

  -- pagamentos (um valor null = o que faltar)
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
  if v_sit <> 'paga' and not exists (select 1 from jsonb_array_elements(v_pags) x where x->>'forma' in ('pix','debito','credito')) then
    raise exception 'Só venda com Pix ou cartão fica pendente ou recusada na maquininha.';
  end if;
  select coalesce(sum((x->>'valor')::numeric) filter (where x->>'forma' = 'fiado'), 0),
         coalesce(sum((x->>'valor')::numeric) filter (where x->>'forma' = 'dinheiro'), 0)
    into v_fiado, v_din from jsonb_array_elements(v_pags) x;

  -- cliente e fiado
  if p_cliente is not null then
    select * into cli from public.core_clientes where id = p_cliente and empresa_id = p_empresa;
    if not found then raise exception 'Cliente não encontrado.'; end if;
  end if;
  if v_fiado > 0 then
    if cli.id is null then raise exception 'Escolha o cliente do fiado.'; end if;
    if cli.fiado_limite > 0 and public.pdv_saldo(cli.id) + v_fiado > cli.fiado_limite then
      raise exception 'O fiado passa do limite de % (disponível: R$ %).', cli.nome,
        public.pdv_brl(greatest(cli.fiado_limite - public.pdv_saldo(cli.id), 0));
    end if;
  end if;

  v_rec := case when v_din > 0 then round(coalesce(p_recebido, v_din), 2) else 0 end;
  if v_din > 0 and v_rec < v_din then raise exception 'O valor recebido é menor que a parte em dinheiro.'; end if;

  perform pg_advisory_xact_lock(hashtext('pdv-venda-' || p_empresa::text));
  select coalesce(max(numero), 0) + 1 into v_num from public.pdv_vendas where empresa_id = p_empresa;
  insert into public.pdv_vendas (empresa_id, numero, caixa_id, cliente_id, cliente_nome, itens, total, pagamentos, recebido, troco,
                                 status, entrega, endereco, obs, criado_por)
  values (p_empresa, v_num, c.id, cli.id, cli.nome, v_itens, v_total, v_pags, v_rec, v_rec - v_din,
          v_sit, coalesce(p_entrega, false), nullif(left(btrim(coalesce(p_endereco, '')), 200), ''),
          nullif(left(btrim(coalesce(p_obs, '')), 200), ''), auth.uid())
  returning * into v;

  if v_sit = 'paga' then perform public.pdv_efetivar(v.id); end if;
  select * into v from public.pdv_vendas where id = v.id;
  return to_jsonb(v);
end $$;

-- Resposta final de uma venda pendente
create or replace function public.pdv_confirmar_venda(p_venda uuid, p_aprovado boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.pdv_vendas%rowtype; it jsonb;
begin
  select * into v from public.pdv_vendas where id = p_venda for update;
  if not found then raise exception 'Venda não encontrada.'; end if;
  perform public.pdv_exige(v.empresa_id);
  if v.status <> 'pendente' then raise exception 'Esta venda não está pendente.'; end if;
  if p_aprovado then
    perform public.pdv_efetivar(v.id);
  else
    for it in select value from jsonb_array_elements(v.itens) order by value->>'id' loop
      if coalesce((it->>'baixa')::boolean, false) then
        update public.loj_produtos set estoque = estoque + (it->>'qtd')::numeric where id = (it->>'id')::uuid and empresa_id = v.empresa_id;
      end if;
    end loop;
    update public.pdv_vendas
       set status = 'recusada', confirmado_em = now(), confirmado_por = auth.uid(),
           itens = (select jsonb_agg(i || jsonb_build_object('baixa', false, 'devolvido', coalesce((i->>'baixa')::boolean, false)))
                      from jsonb_array_elements(v.itens) i)
     where id = v.id;
  end if;
  select * into v from public.pdv_vendas where id = v.id;
  return to_jsonb(v);
end $$;

-- Quadro de pedidos: preparo → pronto → saiu → entregue (pronto → entregue na retirada)
create or replace function public.pdv_avancar_etapa(p_venda uuid, p_etapa text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.pdv_vendas%rowtype;
begin
  select * into v from public.pdv_vendas where id = p_venda for update;
  if not found then raise exception 'Venda não encontrada.'; end if;
  perform public.pdv_exige(v.empresa_id);
  if v.status <> 'paga' then raise exception 'Só venda paga anda no quadro de pedidos.'; end if;
  if not ((v.etapa = 'preparo' and p_etapa = 'pronto')
       or (v.etapa = 'pronto' and p_etapa = 'saiu' and v.entrega)
       or (v.etapa = 'pronto' and p_etapa = 'entregue')
       or (v.etapa = 'saiu' and p_etapa = 'entregue')) then
    raise exception 'Não é possível passar o pedido de "%" para "%".', coalesce(v.etapa, 'sem etapa'), p_etapa;
  end if;
  update public.pdv_vendas set etapa = p_etapa, etapa_em = now() where id = v.id returning * into v;
  return to_jsonb(v);
end $$;

-- Cancelar: agora também tira a venda do quadro de pedidos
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
  if v.status <> 'paga' then raise exception 'Só venda paga pode ser cancelada.'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Informe o motivo do cancelamento.'; end if;
  for it in select value from jsonb_array_elements(v.itens) order by value->>'id' loop
    if coalesce((it->>'baixa')::boolean, true) then
      update public.loj_produtos set estoque = estoque + (it->>'qtd')::numeric
       where id = (it->>'id')::uuid and empresa_id = v.empresa_id;
    end if;
  end loop;
  delete from public.pdv_fiado where venda_id = v.id;
  delete from public.fin_lancamentos where pdv_venda_id = v.id;
  update public.pdv_vendas set status = 'cancelada', etapa = null, cancelado_por = auth.uid(), cancelado_em = now(),
         cancelamento_motivo = left(btrim(p_motivo), 200)
   where id = v.id returning * into v;
  return to_jsonb(v);
end $$;

-- ---------------------------------------------------------------------
-- 4. Permissões
-- ---------------------------------------------------------------------
revoke all on function public.pdv_cfg(uuid), public.pdv_efetivar(uuid), public.pdv_resumo(uuid) from public, anon, authenticated;
revoke all on function public.pdv_vender(uuid, jsonb, jsonb, uuid, numeric, text, boolean, text, text),
  public.pdv_confirmar_venda(uuid, boolean), public.pdv_avancar_etapa(uuid, text), public.pdv_cancelar_venda(uuid, text) from public, anon;
grant execute on function public.pdv_vender(uuid, jsonb, jsonb, uuid, numeric, text, boolean, text, text),
  public.pdv_confirmar_venda(uuid, boolean), public.pdv_avancar_etapa(uuid, text), public.pdv_cancelar_venda(uuid, text) to authenticated;

commit;
