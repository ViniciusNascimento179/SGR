# Lembretes por e-mail do SGR

A aba **Avisos** permite ativar ou desativar lembretes para o endereço confirmado da própria conta. O envio usa o início do horário da atividade, no fuso `America/Sao_Paulo`, e funciona com o site fechado.

## Estado de implantação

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
- Atividades sem horário continuam disponíveis normalmente no SGR.

## Segurança e operação

As preferências e o histórico usam RLS por `auth.uid()`. Usuários não podem inserir envios diretamente nem chamar o dispatcher. As funções privilegiadas ficam em `sgr_private`, com `search_path` fixo, checagem de autenticação e permissões restritas. As duas RPCs públicas apenas encaminham a consulta da própria conta e o teste para o próprio e-mail, limitado a um a cada cinco minutos.

As credenciais ficam no Vault e não são retornadas às telas. A fila interna de HTTP não é acessível aos papéis `anon` e `authenticated`. Não altere as políticas de acesso para resolver erros de configuração.

Confira a execução em `cron.job_run_details` e os resultados em `public.sgr_email_deliveries`. Para pausar todos os envios durante manutenção, desative o job pelo painel Cron; para uso pessoal, desative a preferência na aba Avisos.

Validação SQL: `supabase/tests/email_reminders.sql`. Esse arquivo pressupõe as tabelas existentes do SGR e desfaz todos os registros temporários. A migração deste repositório acrescenta a funcionalidade ao banco existente, não cria a instalação original do SGR.

Referências: [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net), [Vault](https://supabase.com/docs/guides/database/vault), [Resend Send Email](https://resend.com/docs/api-reference/emails/send-email), [idempotência](https://resend.com/docs/dashboard/emails/idempotency-keys).
