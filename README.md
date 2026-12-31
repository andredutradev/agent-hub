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

## App para Mac

`npm run mac:app` cria o **Agent Hub.app** em `~/Applications`, com ícone e janela própria. Precisa das ferramentas de linha de comando do Xcode (`xcode-select --install`).

- O app só mostra o painel. Quem roda o servidor é um serviço de login (launchd) com o rótulo `com.andredutradev.agent-hub`, que imprime o link em `StandardOutPath`. O serviço não vem pronto neste repositório; sem ele, o app avisa que não está instalado.
- Ele lê o link com token no registro do serviço, então **⌘R** funciona e a janela se reconecta sozinha se o servidor reiniciar.
- Fechar a janela encerra o app, não o serviço. **Reiniciar Serviço** e **Parar Serviço** ficam no menu "Agent Hub".
- Links para fora do painel abrem no navegador padrão.
- Depois de mudar algo em `mac/`, rode o comando de novo. Mudanças na interface só pedem `npm run build` e ⌘R.
- Para testar com a home falsa, com `npm run dev:fake > /tmp/hub.log` rodando: `open -n ~/Applications/"Agent Hub.app" --args --log /tmp/hub.log`.

## Tela Skills

- **Tabela** (skills por agente) ou **Árvore** (skills pela pasta onde estão guardadas). A visualização e os filtros ficam salvos no navegador.
- Clique no estado de uma skill para ver onde ela está, copiar o caminho ou abrir a pasta no VS Code. O ícone de informação ao lado de "Estado" explica cada um.
- O que você edita no VS Code não passa pela prévia nem pelo Histórico do painel.
- As skills da pasta de pacotes aparecem no grupo **Pacotes**, no fim da lista. Dá para ativá-las em um agente ali mesmo.

## Tela Pacotes

Um canva com a sua biblioteca de skills, guardada fora das pastas dos agentes em `~/dev/skill-packages/<grupo>/<pacote>`. O caminho fica em `packages`, no `agents.config.json`. Sem essa pasta, a tela explica como configurar.

- **Biblioteca:** cada pacote e cada playbook é um objeto. Arraste para organizar; o título de uma área leva tudo o que está nela. Um clique mostra as skills e as linhas até quem as usa.
- **Abas de trabalho (+):** crie pastas novas, abra **Skills** e arraste as que quiser para cima da pasta, ou puxe uma linha até ela. Para fazer sem arrastar, use o botão ao lado de cada skill da lista.
- **Salvar pasta** mostra a prévia e grava `playbooks/<nome>/PLAYBOOK.md`, só com a lista de referências. Salvar de novo troca apenas o trecho entre as marcas `agent-hub:skills`; o resto do texto é seu. Playbooks sem essas marcas não são alterados pelo painel.
- **Ativar em um agente** cria um link para a skill, com prévia e desfazer. Nada é copiado.
- Posições, abas e rascunhos são salvos sozinhos em `~/.agent-hub/canvas.json`.

## Onde ficam os dados do painel

Tudo fica em `~/.agent-hub/`:

- **Lixeira:** `~/.agent-hub/trash/<AAAAMMDD-HHmmss>-<op>/`, com um `manifest.json`. Tela "Lixeira".
- **Histórico:** `~/.agent-hub/journal/<id>.json`. Guarda só caminhos, hashes e o caminho da cópia de segurança, nunca o conteúdo dos arquivos. Tela "Histórico".
- **Cópias de segurança:** `~/.agent-hub/backups/<id>/`, com permissão `0600`.
- **Canva:** `~/.agent-hub/canvas.json`. Se o arquivo estiver corrompido, o painel guarda uma cópia e começa outro.

## Segurança

- O servidor escuta só em `127.0.0.1` (nunca `0.0.0.0`) e não faz nenhuma requisição de rede para fora da máquina.
- Todo `/api/*` exige o token da execução (no fragmento da URL, limpo logo ao abrir); `Host` e `Origin` só aceitam `127.0.0.1` e `localhost`; não há CORS.
- Toda mudança tem prévia antes de confirmar e pode ser desfeita pelo Histórico.
- Nada é apagado de vez, exceto "Esvaziar Lixeira", que exige digitar `esvaziar`.
- Na pasta de pacotes, só `playbooks/` aceita escrita; os pacotes são somente leitura.
- O painel nunca escreve fora das pastas permitidas. Pastas de apps gerenciadas (plugins, `.system`, `synced`, `builtin` do Antigravity) e agentes somente leitura (Copilot) nunca são alterados.
- Nunca reescreve `~/.agents/.skill-lock.json`.
- Remover ou desativar um link usa `unlink` no próprio link, nunca apaga o destino.
- Segredos (tokens, chaves, senhas, `Bearer …`, `Basic …`) aparecem mascarados.
- A única execução de programa externo é `codex debug prompt-input` (para conferir o que o Codex enxerga), sem shell e sem entrada do usuário nos argumentos; além de `open` para abrir o navegador na inicialização.

## O que o painel nunca faz

- Varrer `~/dev` ou pastas de agentes dentro de repositórios (só pastas globais e a pasta de pacotes configurada).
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
