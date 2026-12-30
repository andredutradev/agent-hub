# Tela "Pacotes": canva dos pacotes de skills — design

Estende `2026-12-21-agent-hub-design.md`. Todas as regras de segurança de lá valem aqui.

## Intenção

Uma pasta guarda pacotes de skills (repositórios clonados, agrupados por função) **fora** das pastas ativas, para não
encher o contexto dos agentes. A tela mostra essa pasta num canva: cada pacote é um objeto que a pessoa posiciona, as
skills são nós ligados por linhas a tudo que as contém, e abas de trabalho servem para montar conjuntos novos.

## Decisões da pessoa

- Uma aba de trabalho guarda várias pastas novas; a mesma skill pode se ligar a várias.
- A aba é rascunho; a pasta só vai ao disco em **Salvar**, com prévia e desfazer.
- Pastas novas ficam em `playbooks/`, dentro da pasta de pacotes, com um único `.md`.
- Numa skill: ver detalhes, abrir no VS Code, ativar em um agente, destacar conexões.

## Configuração

`agents.config.json` ganha `packages?: { root, playbooks }`. Os dois ficam dentro da home e `playbooks` fica dentro de
`root`. Sem o campo, ou sem a pasta no disco, a tela explica como configurar.

- Só `playbooks` é pasta de escrita. O resto de `root` nunca é alterado.
- `root` **não** é "pasta conhecida": um link de agente para lá continua no estado "Externa".

## Catálogo (`GET /api/packages`)

- Grupo = subpasta de `root` (menos `playbooks`); pacote = subpasta do grupo. Uma subpasta de `root` que já é um pacote
  (tem `SKILL.md` ou `skills/`) entra no grupo `''`.
- Skills de um pacote: `SKILL.md` na raiz do pacote → só ele; senão `skills/`; senão `<subpasta>/skills/`. Dentro de
  `skills/`, busca até 4 níveis. Pastas ocultas, `node_modules` e links são ignorados. Cópias em outros lugares do
  repositório (traduções, espelhos para outros agentes) não contam.
- Nome da skill = `name:` do frontmatter; sem ele, o nome da pasta. Id = o mesmo `copyId` das outras telas.
- Fica fora de `buildInventory`: não muda estados, saúde nem operações das skills instaladas.
- As rotas de leitura e de abrir no editor aceitam ids do catálogo; as operações de escrita não.

## Playbooks

Arquivo: `playbooks/<nome>/PLAYBOOK.md`. Referências lidas de dois jeitos:

1. **Trecho gerado**, entre `<!-- agent-hub:skills -->` e `<!-- /agent-hub:skills -->`: uma linha de tabela por skill.
   Editável pelo canva.
2. **Texto livre**: todo caminho de skill do catálogo citado no arquivo. Só leitura no canva.

O id de uma referência vem do caminho **escrito no arquivo** e não muda quando a skill muda de lugar; é ele que guarda a
posição no canva. A skill é procurada, em ordem: pelo caminho; pelo nome dentro da pasta do playbook; pelo nome, se único
no catálogo. Sem resultado, aparece como "não encontrada". Skills soltas dentro da pasta do playbook também entram.

Salvar de novo troca só o trecho entre as marcas; linhas mantidas ficam idênticas.

## Posições (`GET`/`POST /api/canvas`)

`~/.agent-hub/canvas.json`: `{ version, rev, library, tabs }`. É estado do próprio painel, então grava sozinho, sem prévia
nem histórico. `rev` diferente do gravado → 409. Arquivo ilegível é renomeado para `canvas.json.corrompido-<data>`.

## Operações

- `savePlaybook { name, description, refs, baseHash }`: `baseHash: null` cria; senão atualiza o trecho.
- `activatePackage { skillId, target }`: link com o nome da skill em `~/.agents/skills` ou na pasta de um agente gravável.

## Fora desta versão

Mover ou copiar skills para a pasta nova, apagar ou renomear playbooks, `git pull`, linhas para skills citadas só pelo
nome, física de rede.
