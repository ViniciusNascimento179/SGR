# Brasa (antigo SGR) no Android e no iPhone

O SGR pode ser instalado pelo endereço https://viniciusnascimento179.github.io/SGR/.
O botão **Instalar Brasa**, disponível antes e depois do login, abre a instalação
quando o navegador disponibiliza essa opção. Caso contrário, mostra os passos
para instalar pelo menu. A instalação não exige publicação nas lojas.

- **Android:** abrir no Chrome e tocar em **Instalar Brasa**. Pelo menu do Chrome,
  usar **Instalar e criar atalho → Instalar**. Algumas versões usam
  **Adicionar à tela inicial** ou **Instalar aplicativo**.
- **iPhone/iPad:** abrir no Safari, usar **Compartilhar → Adicionar à Tela de Início**
  e confirmar. Ativar **Abrir como App da Web**, caso essa opção apareça.
- No aplicativo instalado, entrar com a mesma conta do SGR. O navegador e o
  aplicativo podem usar sessões diferentes. Com **Manter conectado** marcado, a sessão fica
  no aparelho; desmarcado (padrão), termina ao fechar a aba ou o aplicativo.

## Conexão e dados

É necessário ter internet para entrar, consultar tarefas ou salvar alterações.
Quando o aplicativo já está aberto e fica sem conexão, um aviso aparece sem
recarregar a página ou apagar os campos preenchidos. Não há fila de gravação offline.
Na abertura sem rede, o service worker exibe uma página pública com a opção de tentar
novamente. Essa página só fica disponível após um primeiro acesso online bem-sucedido.

O único conteúdo salvo no Cache Storage é `offline.html`. Não são armazenados
respostas do SGR, tarefas, tokens, links de recuperação nem chamadas ao Supabase.
O worker controla apenas `/SGR/`; as caches têm um prefixo específico por escopo.
Uma atualização não força recarregamento nem substitui formulários abertos.
Os lembretes continuam usando o envio por e-mail já configurado; esta mudança não
adiciona notificações push ou alarmes do sistema operacional.

## Manutenção e validação

`manifest.webmanifest` define identidade, início limpo sem parâmetros, escopo,
cores e ícones. `pwa.js` controla instalação e estado de conexão sem alterar a
autenticação. `pwa.css` adapta áreas seguras e controles de toque. Os ícones incluem
192 e 512 pixels, uma versão maskable e o ícone Apple de 180 pixels.

Executar `npm test`. Os testes cobrem os fluxos existentes, instalação nativa e
manual, iOS/standalone, preservação dos campos ao reconectar, escopo do worker,
proteção de caches de outros apps e ausência de cache de autenticação/dados.
A instalação física deve ser conferida em um Android/Chrome e um iPhone/Safari.

Referências: [Google Chrome](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=pt-BR),
[Apple](https://support.apple.com/guide/iphone/iphea86e5236/ios),
[critérios de instalação](https://web.dev/articles/install-criteria).

## Sequência, cofrinho e anotações

- O dia conta na sequência com 3 tarefas feitas (`DAILY_GOAL`) ou com todas, se houver menos de 3.
  Fins de semana, feriados nacionais, folgas marcadas e dias sem tarefas não quebram a sequência.
- Sequência, pontos e conquistas são calculados a partir de `sgr_daily`; não há tabela nova.
- Cofrinho (em centavos) e folgas ficam em `user_metadata.sgr`, no perfil da própria conta do Supabase Auth.
  Manter esse conteúdo pequeno, porque ele também vai no token de acesso.
- A página "Sempre à vista" do bloco usa `sgr_notes` com a data reservada `2000-01-01`.
- Ao alterar `jogo.css` ou `pwa.css`, aumentar o `?v=` em `index.html`.
- O endereço, o repositório e os nomes internos continuam `SGR`/`sgr_`, para não quebrar atalhos, sessões e lembretes.
- Hábitos ficam em `sgr_tasks` com `recurrence = 'unscheduled'` e `schedule.habit = true`; `schedule.days` usa 0 = domingo.
  Eles não entram na rotina profissional, na agenda nem nos lembretes. Arquivar usa `active = false`.
- O resumo semanal é calculado na hora. A imagem é criada no navegador e não inclui nomes de tarefas.
