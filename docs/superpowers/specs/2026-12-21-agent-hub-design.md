# Agent Hub — painel local para gerenciar agentes, skills e instruções

Data: 2026-12-21 · Status: rascunho para aprovação

## 1. Intenção

O Mac do usuário tem vários agentes de IA (Claude Code, Codex, Antigravity/Gemini, Copilot), cada um lendo
instruções, skills e plugins de pastas diferentes. Hoje, entender "qual agente enxerga o quê" e mover uma
skill de um agente para outro exige terminal, links simbólicos feitos à mão e cuidado para não apagar nada
(numa limpeza feita em 2026-12-21, um `rm` com variável quase removeu o alvo errado).

O usuário quer um **sistema web local, com visual sofisticado**, que dê **visão completa** de tudo isso e
permita o **gerenciamento padrão** (ver, ativar/desativar, mover, copiar, criar, editar, renomear, remover)
de skills entre agentes, **com todas as proteções de segurança**. Referências de mercado: SkillDeck,
Skill Forge, Skills Manager / Skills Desktop, skills-manage, Skill Cabinet e o CLI `npx skills` (Vercel).

## 2. Objetivos

1. Uma tela que mostre, para cada skill, **onde ela mora de verdade** e **quais agentes a enxergam**.
2. Ativar/desativar uma skill por agente com um clique (matriz skill × agente).
3. Mover, copiar, promover para "compartilhada", tornar "própria de um agente", renomear, criar e remover
   skills — sempre com prévia do que vai acontecer e confirmação.
4. Ver e editar as instruções globais (`~/.agents/AGENTS.md`), mostrando quais agentes as carregam.
5. Ver plugins de cada agente e ativar/desativar os de Claude Code e Codex.
6. Painel de saúde: links quebrados, skills duplicadas no mesmo agente, frontmatter inválido, backups
   esquecidos, segredos em arquivos de configuração.
7. Histórico de tudo que o painel fez, com **desfazer**.

## 3. Não-objetivos (fora desta versão)

- Instalar skills/plugins da internet (marketplaces, GitHub). Pode vir depois.
- Executar agentes, ler/apagar histórico de sessões, gerenciar worktrees.
- Gerenciar servidores MCP (só exibição somente leitura nesta versão).
- Uso por mais de uma pessoa, acesso remoto, nuvem, login.
- **Pastas de agentes dentro dos repositórios** (decisão do usuário, 2026-12-21: "Só as globais").
  O painel não procura nem lê `.claude/skills`, `.claude/agents`, `.agents/skills`, `.codex/skills`
  ou `AGENTS.md` dentro de `~/dev` (hoje 24 pastas e 7 arquivos). A única exceção é seguir um link
  que já está numa pasta global e aponta para um repositório (ex.: `monisystem-desk`), mostrado como
  skill **Externa**. Projetos ficam para uma segunda versão; o código de descoberta deve aceitar
  novas raízes sem reescrita.

## 4. Anti-objetivos (falha mesmo que "funcione")

- Apagar qualquer coisa de forma definitiva.
- Escrever fora das pastas permitidas, ou seguir um link e escrever no destino fora delas.
- Alterar pastas controladas pelos apps (caches de plugins, `~/.claude/skills/synced`,
  `~/.codex/skills/.system`, `~/.gemini/antigravity-acp/builtin`).
- Corromper `~/.agents/.skill-lock.json` (pertence ao `npx skills`), `settings.json` do Claude ou
  `config.toml` do Codex (perder comentários/formatação ou deixar inválido).
- Igualar à força cópias que são variantes de um agente (ex.: graphify do Codex usa `spawn_agent`).
- Ficar acessível a outra máquina da rede ou a sites abertos no navegador.

## 5. Mapa do que existe hoje (levantado em 2026-12-21)

| Fonte | Caminho | Quem lê | Tratamento no painel |
|---|---|---|---|
| Skills compartilhadas | `~/.agents/skills/` (pastas reais + link `monisystem-desk`) | Codex lê direto (verificado com `codex debug prompt-input`); Claude via links | Editável — **fonte principal** |
| Skills do Claude | `~/.claude/skills/` (links para `~/.agents/skills`, `graphify` real, `synced/`) | Claude Code | Editável, exceto `synced/` e `.trash/` |
| Skills do Codex | `~/.codex/skills/` (`graphify` variante, `.system/`) | Codex | Editável, exceto `.system/` |
| Skills de plugins Claude | `~/.claude/plugins/cache/<mkt>/<plugin>/<ver>/skills/` | Claude, se o plugin está em `enabledPlugins` | Somente leitura |
| Skills de plugins Codex | `~/.codex/plugins/cache/<mkt>/<plugin>/…/skills/` | Codex, se `[plugins."x@y"] enabled = true` | Somente leitura |
| Skills internas Antigravity | `~/.gemini/antigravity-acp/builtin/skills/` | Antigravity | Somente leitura |
| Instruções globais | `~/.agents/AGENTS.md`; `~/.claude/CLAUDE.md` e `~/.codex/AGENTS.md` são links para ele | Claude e Codex (verificado nos dois) | Editável |
| Plugins Claude | `~/.claude/settings.json` → `enabledPlugins` | Claude Code | Liga/desliga |
| Plugins Codex | `~/.codex/config.toml` → `[plugins."nome@mkt"] enabled` | Codex | Liga/desliga |
| Plugin pessoal Codex | `~/.agents/plugins/marketplace.json` + `chat-status/` (caminho relativo à home) | Codex | Somente leitura nesta versão |
| Lock do `npx skills` | `~/.agents/.skill-lock.json` | `npx skills` | Somente leitura; nunca reescrever |
| Copilot | `~/.copilot/` | Copilot | Detectado; somente leitura |

Agentes desconhecidos no futuro (Cursor, Windsurf, OpenCode…) entram por um arquivo de definição de
agentes (`agents.config.json`), sem mudar código.

## 6. Abordagens consideradas

- **A. Node + React local (escolhida pelo usuário).** Servidor Node em `127.0.0.1` faz todas as operações
  de arquivo; interface React rica (matriz, arrastar, atualização ao vivo). Mesmo modelo de SkillDeck e
  Skills Desktop. Custo: mais dependências.
- **B. Python + páginas do servidor (HTMX).** Menos dependências, interface mais limitada — não atende ao
  "estilo sofisticado".
- **C. Instalar ferramenta pronta.** Mais rápido, mas não conhece as particularidades desta máquina
  (variante do graphify, instruções unificadas, plugins do Codex, links para repositório) e tira o
  controle da segurança.

## 7. Conceito central: como uma skill "fica ativa" num agente

O sistema de arquivos é o banco de dados (como as referências). Não existe banco próprio além do
histórico de operações.

Estados de uma skill para um agente:

| Estado | Significado | Exemplo |
|---|---|---|
| **Compartilhada** | Pasta real em `~/.agents/skills`; agente a vê (Codex direto; Claude por link) | `ui-review` |
| **Ligada** | Link no diretório do agente apontando para a fonte | `~/.claude/skills/ui-review →` |
| **Própria** | Pasta real só no diretório do agente | `graphify` no Codex e no Claude |
| **Variante** | Própria, com mesmo nome de outra cópia e conteúdo diferente | `graphify` (Claude × Codex) |
| **De plugin** | Vem de um plugin ativo; não se mexe | `superpowers:brainstorming` |
| **Externa** | Link para fora das pastas de agentes (ex.: repositório) | `monisystem-desk` |
| **Quebrada** | Link cujo destino não existe | — |
| **Duplicada** | Agente enxerga duas skills com o mesmo nome | Codex vendo `graphify` em duas pastas |

Ações e o que fazem no disco:

- **Ativar para Claude** uma skill compartilhada → cria link `~/.claude/skills/<n> → ~/.agents/skills/<n>`.
- **Desativar para Claude** → remove só o link (com `unlink`), nunca a pasta.
- **Codex e compartilhadas:** o Codex lê `~/.agents/skills` inteiro, então "desativar só no Codex" não é
  feito com links, e sim com configuração. **Verificado em 2026-12-21 (Codex 0.164):** com
  `skills.config = [{ path = "<caminho absoluto do SKILL.md>", enabled = false }]` a skill some do prompt
  (`codex debug prompt-input` antes/depois). No `config.toml` isso vira um bloco
  `[[skills.config]]` com `path` e `enabled = false`. Desativar no Codex = acrescentar esse bloco;
  reativar = remover o bloco. Vale para qualquer skill que o Codex enxerga (compartilhada, própria ou de
  plugin). Depois de gravar, o painel confere com `codex debug prompt-input` se o resultado bateu.
- **Promover para compartilhada** (própria → compartilhada): move a pasta para `~/.agents/skills` e deixa
  link no agente de origem. Bloqueado se já existe outra com o mesmo nome (sugere renomear ou comparar).
- **Tornar própria de um agente:** move de `~/.agents/skills` para a pasta do agente, removendo links dos
  outros agentes (com aviso de quem perde acesso).
- **Copiar para outro agente** (criar variante): copia a pasta para o diretório do agente destino.
- **Comparar variantes:** diff lado a lado de duas cópias com o mesmo nome.
- **Remover:** move a pasta (ou o link) para a Lixeira do painel; links que apontavam para ela são
  listados e removidos junto, na mesma operação.
- **Criar:** a partir de um modelo com frontmatter válido (`name` em minúsculas e hífens, `description`).
- **Renomear:** renomeia a pasta, ajusta `name:` do frontmatter e recria os links dos agentes.

## 8. Telas

Visual: tema escuro por padrão (com claro), tipografia refinada, densidade de informação de ferramenta
profissional (referência visual: Linear / Raycast), ícone e cor próprios para cada agente. O construtor
deve usar as skills de design instaladas (`frontend-design`, `impeccable`) para o acabamento.

1. **Visão geral** — cartões por agente (nº de skills por estado, plugins ativos, instruções carregadas,
   alertas de saúde), linha do tempo das últimas operações.
2. **Skills (matriz)** — linhas = skills, colunas = agentes; cada célula mostra o estado com ícone e
   permite ligar/desligar. Busca, filtros (agente, estado, origem), agrupamento por origem.
   Seleção múltipla para ações em lote (cada lote vira uma única operação com um único desfazer).
3. **Detalhe da skill** — SKILL.md renderizado e em modo edição (editor com realce de Markdown/YAML),
   validação do frontmatter, lista de arquivos, tamanho, caminho real, quem enxerga, histórico.
   Ações: mover, copiar, promover, tornar própria, comparar, renomear, remover.
4. **Instruções** — editor do `~/.agents/AGENTS.md` com prévia, mostrando quais arquivos são links para
   ele e quais agentes o carregam; alerta se um link foi substituído por arquivo comum.
5. **Plugins** — por agente: nome, marketplace, versão, ativo/inativo, quantas skills traz; liga/desliga
   para Claude (`enabledPlugins`) e Codex (`[plugins."…"] enabled`). Servidores MCP: lista somente leitura.
6. **Saúde** — achados com explicação e correção sugerida (cada correção passa pelo mesmo fluxo de prévia):
   links quebrados, duplicadas por agente, frontmatter inválido, arquivos `.bak` soltos em pastas de agentes,
   segredos em `settings.json`/`config.toml` (mostrados mascarados), links de instruções desfeitos.
7. **Histórico** — todas as operações com data, o que mudou, e botão **Desfazer** (enquanto o estado do
   disco ainda bater com o pós-operação).

Toda ação que altera arquivos abre uma **prévia** antes: lista exata do que será criado, movido, ligado,
desligado e enviado para a Lixeira; o usuário confirma; o resultado aparece em notificação com "Desfazer".

## 9. Segurança (obrigatório)

**Acesso**
- Servidor escuta só em `127.0.0.1` (nunca `0.0.0.0`).
- Token aleatório gerado a cada início, exigido em toda chamada da API (cabeçalho); a página recebe o
  token pela URL de abertura e o guarda só em memória.
- Rejeitar requisições com `Host` diferente de `127.0.0.1:<porta>`/`localhost:<porta>` (contra DNS
  rebinding) e com `Origin` diferente da própria origem; sem CORS.
- Cabeçalhos: CSP restritiva (sem scripts de terceiros, sem `eval`), `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`.
- O painel não faz nenhuma chamada de rede para fora da máquina.

**Sistema de arquivos**
- Lista fixa de raízes permitidas para escrita (pastas de skills editáveis da seção 5, `~/.agents/AGENTS.md`,
  `~/.claude/settings.json`, `~/.codex/config.toml`) e lista fixa de raízes somente leitura.
- Todo caminho recebido é normalizado e resolvido com `realpath`; escrita só se o caminho resolvido estiver
  dentro de uma raiz permitida. Nomes de skill validados (`^[a-z0-9][a-z0-9-]{0,63}$`), sem `..`, `/`, nulos.
- Links: ao remover/desativar, usar `unlink` no próprio link; nunca operar recursivamente no destino de um
  link. Não escrever através de um link cujo destino está fora das raízes (ex.: `monisystem-desk` no
  repositório: edição do SKILL.md permitida só se o usuário confirmar explicitamente "editar no repositório").
- **Nada de exclusão definitiva:** "remover" = mover para a Lixeira do painel (seção 9.1),
  preservando o caminho original num manifesto, o que permite desfazer.
- Antes de editar um arquivo, guardar cópia no diretório de histórico do painel.
- Escrita atômica (arquivo temporário + `rename`) e verificação de conflito: se o arquivo mudou no disco
  desde que a tela o leu (mtime/hash), recusar e pedir recarga.
- `settings.json`: ler/alterar como JSON preservando as demais chaves; validar antes de gravar.
- `config.toml`: alterar só a linha `enabled = …` da seção do plugin, por edição pontual de texto,
  preservando comentários e formatação; validar o resultado com um parser TOML antes de gravar.
- `.skill-lock.json`: nunca reescrever.
- Pastas controladas pelos apps são somente leitura (seção 5).
- Nenhuma execução de shell nem de scripts das skills. Única exceção: `codex debug prompt-input`, chamado
  com `execFile` (sem shell), argumentos fixos, tempo limite, só para conferir o resultado de uma mudança
  no Codex; nenhuma entrada do usuário entra nos argumentos.

**Dados sensíveis**
- Ao exibir arquivos de configuração, mascarar valores que parecem segredos (chaves `token`, `key`,
  `secret`, `password`, `authorization`, cabeçalhos `Basic`/`Bearer`, strings longas em base64).
- Logs e histórico não guardam conteúdo de segredos.

**Operações**
- Cada operação é planejada (lista de passos), mostrada, confirmada e então executada; se um passo falha,
  os passos já feitos são revertidos.
- Uma operação por vez (trava global no servidor).
- Histórico em `~/.agent-hub/journal/` (JSON por operação: passos, antes/depois, hashes).

## 9.1 Decisões tomadas na revisão (escolha do assistente, o usuário pode corrigir)

- **Lixeira própria do painel**: "remover" move para `~/.agent-hub/trash/<data-hora>-<operação>/` com
  manifesto (não para `~/.Trash`, que o macOS pode bloquear a um processo Node e que, ao ser esvaziada,
  quebraria o Desfazer). A tela "Lixeira" lista, restaura e oferece "Esvaziar", que é a única exclusão
  definitiva do sistema e exige confirmação digitada. `~/.agent-hub/` entra na lista de escrita.
- **Colunas da matriz**: Claude Code e Codex são graváveis. Antigravity e Copilot aparecem como colunas
  somente leitura (hoje não existe `~/.gemini/skills` nem `~/.copilot/skills`); o `agents.config.json`
  permite torná-las graváveis no futuro sem código.
- **Skills registradas no `.skill-lock.json`** (`npx skills`): ações permitidas com aviso de que o lock
  ficará dessincronizado; o painel continua sem reescrever o arquivo. Hoje o lock está vazio.
- **`config.toml`**: além de trocar `enabled = …`, o painel pode **acrescentar e remover** blocos
  `[[skills.config]]` e seções `[plugins."x@y"]` inteiras, sempre por edição pontual de texto no fim do
  arquivo/na seção, validando o resultado com parser TOML antes de gravar e guardando cópia no histórico.

## 10. Decisões técnicas (escolha do assistente, o usuário pode corrigir)

- Node 26 (já instalado) + TypeScript; servidor Fastify; interface React + Vite; estilos com Tailwind e
  componentes próprios; editor com CodeMirror 6; ícones Lucide.
- Atualização ao vivo: observador de arquivos (chokidar) nas raízes; mudanças feitas por fora (pelos
  próprios agentes ou pelo terminal) aparecem na tela.
- Testes: unitários das regras de estado e das operações de disco (com um "home" falso em pasta temporária,
  nunca a home real), e testes de segurança (caminho fora da raiz, link para fora, token ausente,
  Host/Origin inválidos).
- Comando único para subir: `npm start` → sobe o servidor, imprime e abre a URL com o token.
- Local do projeto: começa numa pasta criada para esta sessão; o usuário pode guardá-la onde quiser
  (sugestão: `~/dev/local/agent-hub`, ao lado do `monisystem-desk`).
- Configuração dos agentes em `agents.config.json` (caminhos de skills, instruções, plugins, regras de
  quem lê o quê), para adicionar novos agentes sem código.

## 11. Deixado ao construtor

- Detalhes de layout, animações e microinterações dentro da direção visual da seção 8.
- Formato exato do manifesto da Lixeira e do histórico.
- Como detectar skills de plugins ativos em cada agente (estrutura dos caches pode variar por plugin).
