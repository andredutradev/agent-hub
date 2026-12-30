# Agent Hub

Painel local para ver e organizar as skills dos seus agentes (Claude Code, Codex, Antigravity e GitHub Copilot) neste Mac. Mostra uma matriz de skills por agente, o que está ativo, ligado, desativado ou fora do padrão, e deixa ativar, desativar, criar, editar e remover skills com prévia e desfazer.

## Requisitos

- macOS com Node 26.
- Para os testes de ponta a ponta: Google Chrome instalado (o Playwright usa o Chrome do sistema, sem baixar navegador).

## Como usar

```bash
npm install
npm start
```

`npm start` compila a interface, sobe o servidor e abre o navegador já com o link com token. O link impresso no terminal (`Agent Hub: http://127.0.0.1:4317/#token=…`) é a única forma de entrar: sem o token, a página só mostra "Abra pelo link impresso no terminal". O token muda a cada execução e fica só na memória da aba; ao recarregar a página ou reiniciar o servidor, abra o link de novo.

A porta padrão é `4317`. Para trocar: `AGENT_HUB_PORT=4500 npm start`. Se a porta estiver ocupada, o programa avisa ("Agent Hub já está rodando em …" ou "porta 4317 ocupada, use AGENT_HUB_PORT") e encerra.

### Rodar em uma home falsa (desenvolvimento)

`npm run dev:fake` cria uma home temporária com skills de exemplo e sobe o painel nela, sem tocar em `~`. Ela é apagada ao encerrar. (`AGENT_HUB_HOME` só vale fora de `npm start`, que força `NODE_ENV=production`.)

## Tela Skills

- **Tabela** (skills por agente) ou **Árvore** (skills pela pasta onde estão guardadas). A visualização e os filtros ficam salvos no navegador.
- Clique no estado de uma skill para ver onde ela está, copiar o caminho ou abrir a pasta no VS Code. O ícone de informação ao lado de "Estado" explica cada um.
- O que você edita no VS Code não passa pela prévia nem pelo Histórico do painel.

## Onde ficam os dados do painel

Tudo fica em `~/.agent-hub/`:

- **Lixeira:** `~/.agent-hub/trash/<AAAAMMDD-HHmmss>-<op>/`, com um `manifest.json`. Tela "Lixeira".
- **Histórico:** `~/.agent-hub/journal/<id>.json`. Guarda só caminhos, hashes e o caminho da cópia de segurança, nunca o conteúdo dos arquivos. Tela "Histórico".
- **Cópias de segurança:** `~/.agent-hub/backups/<id>/`, com permissão `0600`.

## Segurança

- O servidor escuta só em `127.0.0.1` (nunca `0.0.0.0`) e não faz nenhuma requisição de rede para fora da máquina.
- Todo `/api/*` exige o token da execução (no fragmento da URL, limpo logo ao abrir); `Host` e `Origin` só aceitam `127.0.0.1` e `localhost`; não há CORS.
- Toda mudança tem prévia antes de confirmar e pode ser desfeita pelo Histórico.
- Nada é apagado de vez, exceto "Esvaziar Lixeira", que exige digitar `esvaziar`.
- O painel nunca escreve fora das pastas permitidas. Pastas de apps gerenciadas (plugins, `.system`, `synced`, `builtin` do Antigravity) e agentes somente leitura (Copilot) nunca são alterados.
- Nunca reescreve `~/.agents/.skill-lock.json`.
- Remover ou desativar um link usa `unlink` no próprio link, nunca apaga o destino.
- Segredos (tokens, chaves, senhas, `Bearer …`, `Basic …`) aparecem mascarados.
- A única execução de programa externo é `codex debug prompt-input` (para conferir o que o Codex enxerga), sem shell e sem entrada do usuário nos argumentos; além de `open` para abrir o navegador na inicialização.

## O que o painel nunca faz

- Varrer `~/dev` ou pastas de agentes dentro de repositórios (só pastas globais).
- Apagar definitivamente qualquer coisa fora de "Esvaziar Lixeira".
- Alterar arquivos fora das pastas permitidas ou nas pastas somente leitura.
- Reescrever `.skill-lock.json`.
- Enviar dados para fora do seu computador.

## Testes

```bash
npx vitest run        # testes unitários e de segurança (sempre em home falsa)
npx tsc --noEmit      # tipos
npm run build         # build da interface
npm run test:e2e      # smoke Playwright (Chrome do sistema, servidor em home falsa)
```

Nenhum teste toca a sua home real.

## Licença

MIT. Veja [LICENSE](LICENSE).
