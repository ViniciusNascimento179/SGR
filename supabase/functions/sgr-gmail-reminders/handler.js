const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body, status = 200) => Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});

export function createHandler({verifyGoogle, callWorker}) {
  return async function handler(req) {
    if (req.method !== 'POST') return reply({error: 'method_not_allowed'}, 405);
    const auth = req.headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ') || auth.length > 8192) return reply({error: 'unauthorized'}, 401);
    let identity;
    try {
      identity = await verifyGoogle(auth.slice(7));
      if (identity.email_verified !== true || typeof identity.email !== 'string' ||
          typeof identity.aud !== 'string' || typeof identity.sub !== 'string') throw new Error();
    } catch (_) { return reply({error: 'unauthorized'}, 401); }
    let input;
    try {
      const text = await req.text();
      if (text.length > 2048) return reply({error: 'payload_too_large'}, 413);
      input = JSON.parse(text);
    } catch (_) { return reply({error: 'invalid_request'}, 400); }
    if (!input || typeof input !== 'object') return reply({error: 'invalid_request'}, 400);
    let payload = {};
    if (input.action === 'pull') {
      if (!Number.isInteger(input.quota) || input.quota < 0 || input.quota > 100) return reply({error: 'invalid_quota'}, 400);
      payload = {quota: input.quota};
    } else if (input.action === 'ack') {
      if (!UUID.test(input.id) || !UUID.test(input.lease) || !['accepted','uncertain','quota','invalid'].includes(input.outcome)) {
        return reply({error: 'invalid_ack'}, 400);
      }
      payload = {id: input.id, lease: input.lease, outcome: input.outcome};
    } else if (input.action !== 'ping') return reply({error: 'invalid_action'}, 400);
    try {
      // A identidade é obtida EXCLUSIVAMENTE do token Google verificado.
      const result = await callWorker({p_email: identity.email, p_subject: identity.sub,
        p_audience: identity.aud, p_action: input.action, p_payload: payload});
      return reply(result);
    } catch (error) {
      return reply({error: error?.code === '42501' ? 'sender_not_linked' : 'temporarily_unavailable'}, error?.code === '42501' ? 403 : 503);
    }
  };
}
