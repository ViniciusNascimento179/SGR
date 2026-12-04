// SGR: envio pelo Gmail do administrador. Nenhuma senha ou chave é armazenada aqui.
const SGR_ENDPOINT = 'https://bokqoeyfvyuktolwnaur.supabase.co/functions/v1/sgr-gmail-reminders';
const SGR_ACK_PREFIX = 'sgr_ack_';

function autorizarSGR() {
  const token = ScriptApp.getIdentityToken();
  if (!token) throw new Error('Autorize as permissões solicitadas pelo Google.');
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(token.split('.')[1])).getDataAsString());
  // Identificadores para vincular ESTE projeto ao remetente. Nunca registre o token.
  console.log('Vínculo do remetente: ' + JSON.stringify({email: claims.email, audience: claims.aud, subject: claims.sub}));
  console.log('Cota disponível: ' + MailApp.getRemainingDailyQuota());
}

function ativarLembretesSGR() {
  const status = chamarSGR_({action: 'ping'});
  if (!status.active) throw new Error('O remetente ainda precisa ser ativado no SGR.');
  if (!ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'processarLembretesSGR'; })) {
    ScriptApp.newTrigger('processarLembretesSGR').timeBased().everyMinutes(1).create();
  }
  processarLembretesSGR();
  console.log('Lembretes conectados. Verificação automática a cada minuto.');
}

function pausarLembretesSGR() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'processarLembretesSGR') ScriptApp.deleteTrigger(trigger);
  });
  console.log('Verificação automática pausada.');
}

function processarLembretesSGR() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const properties = PropertiesService.getScriptProperties();
    // Confirmações pendentes são reenviadas; mensagens de e-mail nunca são repetidas.
    const saved = properties.getProperties();
    Object.keys(saved).filter(function (key) { return key.indexOf(SGR_ACK_PREFIX) === 0; }).forEach(function (key) {
      const ack = JSON.parse(saved[key]);
      chamarSGR_({action: 'ack', id: ack.id, lease: ack.lease, outcome: ack.outcome});
      properties.deleteProperty(key);
    });
    const quota = Math.max(0, Math.min(100, Math.floor(MailApp.getRemainingDailyQuota())));
    const batch = chamarSGR_({action: 'pull', quota: quota});
    if (!batch.active || !Array.isArray(batch.messages)) return;
    batch.messages.forEach(function (item) {
      const key = SGR_ACK_PREFIX + item.id;
      if (properties.getProperty(key)) return;
      // Persistir ANTES de enviar protege contra repetição após interrupção do script.
      const ack = {id: item.id, lease: item.lease, outcome: 'uncertain'};
      properties.setProperty(key, JSON.stringify(ack));
      if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(item.to) || typeof item.subject !== 'string' || typeof item.body !== 'string') {
        ack.outcome = 'invalid';
      } else if (MailApp.getRemainingDailyQuota() < 1) {
        ack.outcome = 'quota';
      } else {
        try {
          MailApp.sendEmail({to: item.to, subject: item.subject, body: item.body, name: 'SGR · Lembretes'});
          ack.outcome = 'accepted';
        } catch (_) {
          // A exceção não comprova que o Google deixou de enviar: não repetir.
          ack.outcome = 'uncertain';
        }
      }
      properties.setProperty(key, JSON.stringify(ack));
      try {
        chamarSGR_({action: 'ack', id: ack.id, lease: ack.lease, outcome: ack.outcome});
        properties.deleteProperty(key);
      } catch (_) {
        // A próxima execução confirma o resultado salvo, sem reenviar a mensagem.
      }
    });
  } finally {
    lock.releaseLock();
  }
}

function chamarSGR_(payload) {
  const token = ScriptApp.getIdentityToken();
  if (!token) throw new Error('A autorização do Google precisa ser concluída.');
  const response = UrlFetchApp.fetch(SGR_ENDPOINT, {
    method: 'post', contentType: 'application/json',
    headers: {Authorization: 'Bearer ' + token}, payload: JSON.stringify(payload),
    muteHttpExceptions: true, followRedirects: false
  });
  if (response.getResponseCode() !== 200) {
    throw new Error('SGR: conexão indisponível (HTTP ' + response.getResponseCode() + '). Confira o vínculo do remetente.');
  }
  return JSON.parse(response.getContentText());
}
