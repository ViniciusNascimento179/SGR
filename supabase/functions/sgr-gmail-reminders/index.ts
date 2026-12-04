import {createRemoteJWKSet, jwtVerify} from 'npm:jose@6.2.19';
import {createHandler} from './handler.js';

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const url = Deno.env.get('SUPABASE_URL')!;
const secret = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

Deno.serve(createHandler({
  async verifyGoogle(token: string) {
    const {payload} = await jwtVerify(token, keys, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'], algorithms: ['RS256'],
      requiredClaims: ['sub','aud','email','email_verified','iat','exp'], clockTolerance: 5, maxTokenAge: '65m'
    });
    // A RPC também verifica o client ID (audience), o subject e o e-mail fixados na configuração privada.
    return payload;
  },
  async callWorker(body: Record<string, unknown>) {
    if (!secret) throw new Error('Server configuration unavailable');
    const headers: Record<string, string> = {apikey: secret, 'Content-Type': 'application/json'};
    if (!secret.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + secret;
    const response = await fetch(url + '/rest/v1/rpc/sgr_gmail_worker', {method: 'POST', headers, body: JSON.stringify(body)});
    const data = await response.json();
    if (!response.ok) throw {code: data.code};
    return data;
  }
}));
