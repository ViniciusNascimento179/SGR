# Lembretes por e-mail do SGR

A aba **Avisos** permite ativar ou desativar lembretes para o endereço confirmado da própria conta. O envio usa o início do horário da atividade, no fuso `America/Sao_Paulo`, e funciona com o site fechado.

## Gmail gratuito (Google Apps Script)

A integração gratuita usa os e-mails **confirmados do cadastro no SGR** como destinatários. Cada usuário ativa sua preferência em **Avisos**; somente uma conta Google, a do remetente, precisa autorizar o script. O limite do Apps Script para uma conta Gmail pessoal é de 100 destinatários por dia, compartilhado entre todos os lembretes. Cada aviso usa um único destinatário.

Arquivos do Google: `google-apps-script/Code.gs` e `google-apps-script/appsscript.json`. Não publique o script como aplicativo da Web: ele usa um acionador privado a cada minuto. As permissões solicitadas são identificação da conta Google, envio de e-mail, chamadas ao SGR e execução por acionadores. Não há permissão para ler a caixa de entrada.

1. Aplique a migração `sgr_gmail_reminders` e implante `supabase/functions/sgr-gmail-reminders`, com `verify_jwt=false`. Essa função faz sua própria autenticação usando tokens de identidade assinados pelo Google; não aceita chamadas sem autenticação. A migração mantém o Resend ativo até a troca explícita de provedor.
2. Na conta Google que enviará os avisos, crie um projeto Apps Script e copie os dois arquivos. Ative a exibição do manifesto nas configurações do projeto.
3. Execute `autorizarSGR` e revise as permissões. A função mostra apenas os identificadores do remetente (`email`, `audience`, `subject`) e a cota; nunca imprime tokens.
4. Pelo acesso administrativo ao Supabase, grave esses três identificadores em `sgr_private.email_provider_settings`. Não há senha do Gmail, senha de aplicativo ou chave de serviço no script. A função do servidor valida assinatura, emissor e validade do token; o banco confere também o remetente, o client ID e o identificador Google vinculados.
5. Com o agendador protegido pelo lock `sgr-email-dispatch`, confirme que não há envios Resend em `pending` ou `sending` antes de alterar `provider` para `gmail`. Não reenvie registros antigos. Execute `ativarLembretesSGR` no Google; ele cria somente um acionador e faz a primeira consulta.
6. No SGR, solicite um teste para a própria conta e confira o histórico e a mensagem. Nenhuma preferência de outro usuário é ativada automaticamente.

O Apps Script consulta a cota real do Google antes de buscar mensagens e antes de cada envio. Os avisos sem cota ficam pendentes enquanto são atuais e depois expiram; não são enviados em lote no dia seguinte. A cota é renovada conforme a janela de uso do Google, não necessariamente à meia-noite.

O Gmail não oferece chave de idempotência no `MailApp`. Por isso, cada aviso é reservado uma única vez, e o script salva localmente o resultado antes de confirmar no SGR. Uma falha na confirmação repete somente a confirmação. Se houver interrupção ou resultado incerto no envio, a mensagem fica marcada como falha/sem confirmação e não é repetida automaticamente. Isso privilegia evitar duplicidade; em uma interrupção, um aviso pode deixar de ser enviado. A chegada à caixa de entrada depende dos servidores destinatários.

Para pausar, execute `pausarLembretesSGR`. Para desconectar, remova a autorização Google do projeto e limpe o vínculo privado do remetente. Para voltar ao Resend, pause primeiro o acionador Gmail e trate os registros pendentes; depois configure `provider='resend'` mantendo as credenciais válidas no Vault.

Testes: `npm test`, `supabase/tests/email_reminders.sql` e `supabase/tests/gmail_reminders.sql`. Os testes SQL desfazem todas as alterações com `ROLLBACK` e não chamam APIs de envio. A confirmação final depende de executar o projeto Google autorizado e conferir um envio real solicitado pelo usuário.

Referências: [cotas do Apps Script](https://developers.google.com/apps-script/guides/services/quotas), [MailApp](https://developers.google.com/apps-script/reference/mail/mail-app), [identidade Google](https://developers.google.com/apps-script/reference/script/script-app#getIdentityToken()), [validação de tokens Google](https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken).

## Configuração original com Resend

A migração de e-mail foi aplicada ao projeto Supabase do SGR. O agendador está instalado, mas não envia sem as credenciais do serviço e a ativação individual de cada conta. Nenhuma conta foi ativada automaticamente. Os testes de integração usam transação com `ROLLBACK`; não enviam e-mails.

## Conectar o provedor

1. Acesse a conta do [Resend](https://resend.com/api-keys) e crie uma chave com permissão de envio, limitada ao domínio utilizado quando possível.
2. Defina um remetente permitido pelo Resend. Para produção, use um domínio verificado. O remetente de desenvolvimento está sujeito às restrições do provedor; não o trate como remetente geral.
3. No **Vault** do projeto Supabase `bokqoeyfvyuktolwnaur`, crie os dois segredos abaixo pela interface protegida. Não coloque a chave no HTML, no Git, em capturas de tela ou em mensagens.

| Nome no Vault | Conteúdo |
| --- | --- |
| `sgr_resend_api_key` | Chave de envio do Resend |
| `sgr_email_from` | Remetente autorizado, por exemplo `SGR <avisos@dominio-verificado>` |

4. Entre no SGR, abra **Avisos** e use **Atualizar situação**. O destinatário vem da conta autenticada, não de um campo livre.
5. Use **Enviar e-mail de teste** para solicitar uma mensagem para a própria conta. Esse é um envio real, feito somente quando solicitado. O histórico distingue solicitação, processamento, aceitação pelo provedor e falha.
6. Após conferir a mensagem, marque **Receber lembretes por e-mail** e salve a preferência. Somente os horários posteriores à ativação geram novos lembretes.

## Comportamento e limites

- O job `sgr-email-reminders` roda a cada minuto. A chegada à caixa de entrada depende do provedor e do servidor destinatário.
- Inclui tarefas ativas e pendências não concluídas com data e horário. Usa o início dos intervalos; descrições como “Manhã” e “30 min · flexível” não são horários de disparo.
- Cada tarefa ou pendência gera no máximo um lembrete por data. Alterar o horário depois de um envio não produz um segundo aviso no mesmo dia.
- O agendador recupera horários perdidos nos últimos cinco minutos. Não envia um lote de atividades antigas depois de uma indisponibilidade prolongada.
- Até três tentativas são feitas para erros temporários. A chave de idempotência e o corpo fixo evitam duplicações em novas tentativas. A fila é limitada a 25 solicitações por execução.
- A rotina verifica novamente conclusão, pausa, horário e ativação antes de cada tentativa. Uma requisição que já saiu para o provedor pode chegar mesmo se a tarefa for concluída logo depois.
- “Aceito pelo serviço de e-mail” não comprova entrega na caixa de entrada. O painel do Resend deve ser consultado para verificar rejeições e entrega.
- Novas atividades e pendências exigem uma data escolhida e horário de início. O término é opcional. Nas atividades recorrentes, a programação e os lembretes começam a partir da data selecionada. Cadastros antigos sem horário continuam disponíveis no SGR até serem ajustados.

## Segurança e operação

As preferências e o histórico usam RLS por `auth.uid()`. Usuários não podem inserir envios diretamente nem chamar o dispatcher. As funções privilegiadas ficam em `sgr_private`, com `search_path` fixo, checagem de autenticação e permissões restritas. As duas RPCs públicas apenas encaminham a consulta da própria conta e o teste para o próprio e-mail, limitado a um a cada cinco minutos.

As credenciais ficam no Vault e não são retornadas às telas. A fila interna de HTTP não é acessível aos papéis `anon` e `authenticated`. Não altere as políticas de acesso para resolver erros de configuração.

Confira a execução em `cron.job_run_details` e os resultados em `public.sgr_email_deliveries`. Para pausar todos os envios durante manutenção, desative o job pelo painel Cron; para uso pessoal, desative a preferência na aba Avisos.

Validação SQL: `supabase/tests/email_reminders.sql`. Esse arquivo pressupõe as tabelas existentes do SGR e desfaz todos os registros temporários. A migração deste repositório acrescenta a funcionalidade ao banco existente, não cria a instalação original do SGR.

Referências: [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net), [Vault](https://supabase.com/docs/guides/database/vault), [Resend Send Email](https://resend.com/docs/api-reference/emails/send-email), [idempotência](https://resend.com/docs/dashboard/emails/idempotency-keys).
