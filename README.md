# Plataforma KE

Todos os sistemas da empresa em um só lugar, com um login só e um banco de dados só (Supabase).
Hoje tem: **Orçamentos**, **Carreta** (TMS), **Cotações**, **Romaneios**, **Loja / Site**, **Vendas / PDV** e **Clientes**. Cada sistema novo entra como um módulo.

- Instalável no celular (Android e iPhone) como aplicativo.
- Cada empresa (cada cliente seu) só enxerga os próprios dados: a separação é feita pelo banco (RLS).
- Você, como administrador, cria empresas, libera os sistemas de cada uma e adiciona pessoas.

---

## Estrutura

```
index.html                 tela principal: entrar, escolher empresa, módulos, clientes, equipe, administração
config.js                  URL e chave PÚBLICA do Supabase
core/plataforma.js         núcleo usado por todos os módulos (login, empresa atual, barra do topo)
core/inicio.js, inicio.css tela principal
vendor/supabase.js         biblioteca do Supabase (embutida)
manifest.webmanifest, sw.js, icons/   aplicativo instalável
modulos/orcamentos/        sistema de orçamentos
modulos/carreta/           sistema de carretas (TMS)
modulos/cotacoes/          pesquisa de preços de material nas lojas
modulos/romaneios/         romaneio de entrega e ordem de serviço (pedido do fornecedor → documento da empresa)
modulos/loja/              materiais, estoque e obras do site + pedidos e orçamentos que chegam dele
modulos/pdv/               caixa do balcão: venda, quilo, código de barras, pagamento dividido, fiado e fechamento (mesmo estoque da loja)
site/                      página pública: o site da loja (vitrine em tempo real)
aprovar/                   página pública: cliente aprova o orçamento
cotar/                     página pública: loja responde a cotação
supabase/migrations/       comandos do banco (rodar no SQL Editor, em ordem)
```

## Banco de dados (Supabase)

Rode no **SQL Editor**, em ordem (cada arquivo inteiro → Run):

1. `001_plataforma_base.sql`: núcleo (empresas, perfis, módulos, clientes) e Orçamentos. *(já rodado)*
2. `002_carreta_na_plataforma.sql`: coloca a Carreta dentro da plataforma (tabelas `car_`), cria a empresa
   "Minha Transportadora" com os dados atuais e passa os usuários para ela. Roda numa transação: se der erro, nada muda.
3. `003_orcamento_link_aprovacao.sql`: link para o cliente aprovar e assinar o orçamento sem login.
4. `004_link_curto.sql`: links de aprovação com 16 caracteres.
6. `006_romaneios.sql`: módulo Romaneios (entrega / ordem de serviço com o CNPJ e os preços da empresa). Depois, ligue "Romaneios" em Administração.
5. `005_cotacoes.sql`: módulo Cotações (itens, lojas, preços e pedidos de cotação respondidos por link).
   Depois, em **Administração**, ligue "Cotações" na empresa.
8. `008_sefaz_pelo_banco.sql`: consulta à SEFAZ-SP/Ambiente Nacional pelo banco (certificado no cofre).
7. `007_excluir_cte.sql`: permite ao gestor excluir CT-e (apaga junto a receita do DRE) e excluir viagem (com tudo dela).
10. `010_loja_site.sql`: módulo **Loja / Site** (materiais, estoque, obras, pedidos e pedidos de orçamento do site, em tempo real).
   Depois, em **Administração**, ligue "Loja / Site" na empresa.
11. `011_loja_videos_obras.sql`: vídeos nas obras (arquivo até 50 MB ou link do YouTube), mostrados só nos detalhes da obra.
12. `012_loja_aparencia.sql`: aparência do site (imagens de fundo e textos do topo e do rodapé), em ⚙️ Site → 🎨 Aparência.
13. `013_loja_dominio.sql`: domínio próprio para o site de cada empresa (ex.: lojadamary.com.br abre direto na loja, sem `?l=`). Rode **antes** de publicar os arquivos novos do painel.
14. `014_painel_dev.sql`: **Painel Dev** (`…/dev/`): nome da plataforma, empresas, sistemas, pessoas, sites e a chave "orçamentos do site → módulo Orçamentos" de cada empresa.
19. `019_financeiro_permissao.sql`: corrige o erro "permission denied for function core_plano_tem" no Financeiro.
20. `020_orcamentos_no_financeiro.sql`: orçamentos aprovados entram no Financeiro (valor a receber e custos a pagar) e nos Relatórios. Já inclui a 019.
9. `009_remover_assinatura_link.sql`: botão "Remover assinatura" no orçamento, inclusive para a assinatura feita pelo cliente no link (o orçamento volta para "Enviado" e o link antigo é cancelado).
21. `021_seguranca_ecc.sql`: correções de segurança da auditoria de 2026-12-06. A assinatura do link de aprovação só aceita imagem válida; dono e gerente não religam sistemas desligados pelo administrador; os lançamentos do Financeiro ficam presos à própria empresa; e foram criados índices. Pode rodar mais de uma vez.

> Depois da 002, o app antigo `tms-carretas` para de funcionar. Use a plataforma.

Padrão dos nomes: `core_` = núcleo · `orc_` = Orçamentos · `car_` = Carreta · `cot_` = Cotações · `loj_` = Loja / Site.

### Configurar o login (uma vez)

No Supabase: **Authentication → URL Configuration**
- **Site URL**: o endereço onde a plataforma ficar publicada (ex.: `https://amassapatoo.github.io/plataforma/`)
- **Redirect URLs**: o mesmo endereço

Assim os links de confirmação de e-mail e de "esqueci minha senha" voltam para o app.
Em **Authentication → Sign In / Providers → Email** você escolhe se exige confirmação de e-mail.

## Publicar no GitHub Pages

1. No GitHub, crie um repositório novo, por exemplo `plataforma` (pode ser público).
2. **Add file → Upload files** → arraste **todo o conteúdo desta pasta** (menos a pasta `teste/`, se existir) → *Commit changes*.
3. **Settings → Pages** → *Source*: **Deploy from a branch** → *Branch*: `main` / `/ (root)` → **Save**.
4. Em 1–2 minutos o endereço aparece no topo da página de Pages (ex.: `https://amassapatoo.github.io/plataforma/`).
5. Coloque esse endereço no Supabase (Site URL e Redirect URLs, acima).

Para atualizar depois: suba os arquivos alterados de novo e **aumente o número da `VERSAO` no `sw.js`**
(ex.: `plataforma-v2`). Isso faz os aparelhos baixarem a versão nova.

## Painel Dev (só o administrador)

Endereço: `…/dev/` (também em 👤 Minha conta → 🛠️ Painel Dev). É o único lugar de administração:

- **Plataforma**: o nome que aparece na entrada e no topo.
- **Empresas**: criar, editar, desativar e entrar nelas para dar suporte.
- **Sistemas liberados** de cada empresa (liga e desliga com um toque).
- **Pessoas com acesso**: adicionar pelo e-mail, trocar o papel, remover.
- **Site**: no ar ou fora, link e números (produtos, pedidos, orçamentos novos).
- **Orçamentos do site → módulo Orçamentos**: ligado só onde fizer sentido (a K&E).
  Desligado, os pedidos de orçamento ficam numa caixa de entrada dentro da loja
  (responder no WhatsApp e marcar como atendido).

Nomes das abas da loja (Materiais, Pedidos, Orçamentos do site, Obras, Serviços): cada loja muda em
⚙️ Site → 🎨 Aparência → **Nomes das abas**. Vale no painel e no site.

## Domínio próprio para a loja de um cliente

O GitHub Pages aceita só um domínio por repositório. Para cada cliente ter o próprio endereço
(ex.: `lojadamary.com.br`), publique este mesmo repositório também no **Cloudflare Pages** (grátis):

1. Em dash.cloudflare.com → **Workers & Pages → Create → Pages → Connect to Git** → escolha este repositório.
2. *Framework preset*: **None** · *Build command*: vazio · *Build output directory*: `/` → **Save and Deploy**.
3. No projeto → **Custom domains → Set up a domain** → digite o domínio do cliente e siga as instruções de DNS.
4. Na plataforma, entre na empresa do cliente → ⚙️ Site → **Domínio próprio** → digite o mesmo domínio → Salvar.

Pronto: quem abre `lojadamary.com.br` cai direto no site da loja dela. Cada `git push` atualiza todas as lojas.
O endereço `*.pages.dev` do projeto abre a plataforma (login). Se quiser a plataforma num domínio seu,
coloque-o em `hostsPlataforma` no `config.js`.

## Serviços de cada loja

Em ⚙️ Site → 🎨 Aparência → **Serviços**, cada empresa escolhe o nome do serviço (Instalação, Montagem,
Pintura…) e a lista de serviços. Lista vazia = loja só de produtos (a aba Serviços e os botões somem).

## Primeiro acesso

1. Abra o endereço e entre com o seu e-mail (o que é administrador).
2. Em **Administração**: renomeie "Minha Transportadora", crie as outras empresas e marque os sistemas de cada uma.
3. Para colocar uma pessoa: ela abre o app e toca em **Criar conta**; depois você (ou o dono da empresa)
   adiciona o e-mail em **Equipe** (ou em Administração → **+ Pessoa**).
4. Na Carreta, o gestor define quem é motorista ou gestor em **Usuários**.
5. Nos Orçamentos, quem vinha do app antigo usa **📂 Orçamentos → Importar** com o arquivo de backup do app antigo
   (traz orçamentos, fotos, tabela de preços, Pix e assinatura).

### Papéis

| Onde | Papel | Pode |
|---|---|---|
| Plataforma | **Administrador** (você) | tudo, em todas as empresas |
| Empresa | **Dono** | equipe, dados da empresa, é gestor na Carreta |
| Empresa | **Gerente** | configurações dos Orçamentos (Pix, preços) |
| Empresa | **Usuário** | usar os sistemas liberados |
| Carreta | **Gestor / Motorista / Pendente** | definido dentro da Carreta |

## Link para o cliente aprovar e assinar

- No orçamento, o botão **📤 Enviar** já manda o PDF com o link de aprovação na mensagem.
- Também dá para gerar, copiar, mandar pelo WhatsApp ou cancelar o link em **8 · Aprovação e documentos**.
- O cliente abre o link **sem login**, confere serviços, valores, condições e o Pix, assina com o dedo e aprova.
- O orçamento vira **Aprovado** sozinho, com nome, data/hora e assinatura, e o PDF passa a sair assinado.
- O link nunca mostra custos e lucro internos. Depois de aprovado, não aceita outra assinatura. Orçamento vencido não pode ser aprovado.
- A página do link é `aprovar/index.html` (endereço `…/aprovar/?c=CODIGO`). A prévia do WhatsApp usa `aprovar/previa.png`;
  se o endereço do site mudar, atualize o `og:image` dessa página.

## Loja / Site (vitrine em tempo real)

- **Endereço do site**: `…/site/?l=IDENTIFICADOR` (ex.: `https://amassapatoo.github.io/tms-carretas/site/?l=ke`).
  Sem `?l=` abre a loja de `lojaPadrao` do `config.js`.
- No módulo **Loja / Site** a equipe cadastra **materiais** (preço, estoque, fotos, mostrar/ocultar), **obras** e as
  **configurações** (WhatsApp, Pix, desconto no Pix, parcelas, tempo de reserva, site no ar/fora do ar).
- **Tempo real**: qualquer mudança (preço, estoque, foto, obra, reserva de pedido) troca a `versao` da loja; o site está
  escutando essa linha pelo Supabase Realtime e recarrega o catálogo sozinho (e confere a cada minuto, por segurança).
- **Pedido do site**: o banco confere preço e estoque e **reserva** o material pelo tempo configurado (padrão 15 min).
  No Pix, o cliente recebe QR Code e Pix Copia e Cola com o valor e o código do pedido. Pagamento é **conferido pela equipe**
  (botão "Confirmar pagamento"); depois: separar (checklist) → pronto → saída/retirada, que **baixa o estoque físico**.
  Não pago no prazo → expira e libera a reserva.
- **Pedido de orçamento do site**: chega em "💬 Orçamentos do site"; **Criar orçamento** cadastra o cliente e abre um
  orçamento rascunho no módulo Orçamentos com bairro, área e detalhes já preenchidos.
- O visitante não acessa as tabelas: só as funções `loj_publico_*` (catálogo, pedido, consulta, orçamento), com limites
  (3 pedidos aguardando por WhatsApp, 5 pedidos de orçamento por dia). Fotos ficam no bucket público `loja`.
- Se o Realtime estiver desligado no projeto, o site continua funcionando e se atualiza a cada minuto.

## Cotações (preços do mercado)

- **Itens** e **Lojas**: o que você acompanha e onde pesquisa.
- **Lançar preços**: escolha a loja e digite os preços que pesquisou (telefone, balcão, site, nota).
- **Pedir cotação**: escolha itens e lojas; cada loja recebe pelo WhatsApp um link `cotar/?c=CODIGO`,
  preenche os preços no celular sem login e o comparativo se monta sozinho.
- **Mercado**: menor, média e maior preço de cada item, tendência no período, gráfico e ranking das lojas.

A loja só enxerga o próprio pedido; nada de outros preços, lojas ou custos.

### 🤖 Robô de pesquisa na internet

Uma tarefa agendada do Claude pesquisa toda semana os itens de `robo/itens.json` em sites e anúncios
(seguindo `robo/INSTRUCOES.md`) e grava `robo/achados.json` (+ cópia em `robo/historico/`).
O robô **não acessa o Supabase**: na aba **🤖 Internet** você confere os achados e escolhe o que guardar
no histórico de preços. Para mudar a lista de itens do robô, edite `robo/itens.json` (ou peça ao Claude).

## Instalar no celular

- **Android (Chrome)**: abra o endereço → menu ⋮ → **Instalar app** (ou pelo botão 👤 → Instalar aplicativo).
- **iPhone (Safari)**: abra o endereço → **Compartilhar** → **Adicionar à Tela de Início**.

## Criar um sistema novo (módulo)

1. Crie a pasta `modulos/<codigo>/` com um `index.html` que carregue, nesta ordem:
   ```html
   <script src="../../vendor/supabase.js"></script>
   <script src="../../config.js"></script>
   <script src="../../core/plataforma.js"></script>
   ```
   e no seu código:
   ```js
   const ctx = await Plataforma.exigirModulo('<codigo>');   // confere login e empresa
   if (!ctx) return;
   Plataforma.barraModulo(ctx, 'Nome do sistema');
   const db = ctx.db, empresaId = ctx.empresa.empresa_id;    // use empresa_id em todas as tabelas
   ```
2. No banco: crie as tabelas com prefixo próprio (ex.: `fin_`), sempre com `empresa_id`, e regras de acesso usando
   `core_modulo_liberado(empresa_id, '<codigo>')` (veja `001` como modelo). Registre o módulo:
   ```sql
   insert into core_modulos (codigo, nome, descricao, icone, ordem) values ('<codigo>', 'Nome', 'Descrição', 'file-text', 40);
   ```
3. Em `core/inicio.js`, acrescente o caminho em `APPS` e, em `sw.js`, os arquivos do módulo.
4. Em **Administração**, marque o sistema novo para as empresas que vão usar.

## Segurança

- `config.js` só tem a chave **pública** (publishable/anon), que pode ficar no app. **Nunca** coloque a chave `service_role` / `sb_secret_`.
- Toda proteção está no banco: cada tabela tem regras de acesso por empresa e por papel. Mesmo alguém
  que mexa no código do navegador não consegue ver nem alterar dados de outra empresa.

## Verificação na SEFAZ (NF-e, CT-e e selo da SEFAZ-AM)

A função `supabase/functions/sefaz` consulta, com o **certificado A1** da empresa:
- se a NF-e e o CT-e estão **autorizados** (ou cancelados/denegados) na SEFAZ que os autorizou;
- na **SEFAZ-AM** (API GAF), se a NF-e está **selada/desembaraçada** e quais notas de um CT-e ainda estão sem selo.

Ao abrir a viagem, a consulta é automática: nota ou CT-e **cancelado/denegado bloqueia**; nota sem selo só avisa.
Em "Visualizar CT-e" há o botão **Verificar na SEFAZ agora**. Sem a função instalada, o app avisa e segue funcionando.

**Instalar (uma vez):**
1. Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**. Nome: `sefaz`.
   Cole o conteúdo de `supabase/functions/sefaz/index.ts` e clique em **Deploy**.
2. Supabase → **Edge Functions** → **Secrets** → adicione:
   - `SEFAZ_CERT_PFX`: o certificado .pfx em base64. No Windows (PowerShell):
     `[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\caminho\certificado.pfx")) | Set-Clipboard`
     e cole o valor.
   - `SEFAZ_CERT_SENHA`: a senha do certificado.
   - opcional `SEFAZ_AM_PERFIL`: perfis da SEFAZ-AM em ordem de tentativa (padrão `1,2`:
     1 = emitente do documento, 2 = CNPJ autorizado no XML, 3 = terminal credenciado).

O certificado fica só nos segredos do Supabase; o app nunca o recebe.

### SEFAZ-SP e Ambiente Nacional pelo banco (padrão, sem serviço externo)

Rode `supabase/migrations/008_sefaz_pelo_banco.sql`. A função `sefaz` copia o certificado para o cofre (Vault)
e passa a fazer essas consultas pela extensão `http` do banco (libcurl/OpenSSL), que atende a renegociação.

### Alternativa: intermediário externo (`sefaz-proxy`, Vercel em São Paulo)

A SEFAZ-SP e o Ambiente Nacional pedem o certificado por **renegociação TLS**, que o servidor do Supabase
(Deno/rustls) não suporta: a conexão cai ("connection reset"). A função `sefaz` então manda esses pedidos
para o intermediário em Node (`sefaz-proxy/api/sefaz.js`), que faz a conexão com o certificado e só devolve a resposta.

1. Vercel → **Add New → Project** → importe o repositório `tms-carretas`, **Root Directory**: `sefaz-proxy`. Deploy.
   A região já vem fixada em São Paulo (`gru1`, no `vercel.json`).
2. Vercel → projeto → **Settings → Environment Variables**: `SEFAZ_CERT_PFX`, `SEFAZ_CERT_SENHA` (os mesmos do Supabase)
   e `PROXY_TOKEN` (uma senha longa, 32+ caracteres). Faça **Redeploy**.
3. Supabase → Edge Functions → Secrets: `SEFAZ_PROXY_URL` = `https://SEU-PROJETO.vercel.app/api/sefaz` e
   `SEFAZ_PROXY_TOKEN` = o mesmo `PROXY_TOKEN`.
