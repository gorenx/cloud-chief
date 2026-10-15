import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { runInNewContext, Script } from 'node:vm';
import { createLocalJWKSet, jwtVerify } from 'jose';

const base = process.env.AUTH_BASE_URL || 'http://localhost:8790';
const email = `auth-smoke-${Date.now()}-${randomBytes(4).toString('hex')}@example.com`;
const password = randomBytes(24).toString('base64url');
let cookie = '';
let userId;
let clientId;
async function request(path, { body, method, authenticated = true, headers = {}, ...options } = {}) {
  const response = await fetch(new URL(path, base), {
    ...options,
    redirect: 'manual',
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { Origin: base, ...(authenticated && cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const cookies = response.headers.getSetCookie();
  const session = cookies.find(value => /^(?:__Secure-)?better-auth.session_token=/.test(value));
  if (session) cookie = session.split(';')[0];
  return response;
}
async function json(path, options, status = 200) {
  const response = await request(path, options);
  const text = await response.text();
  assert.equal(response.status, status, `${path}: ${text.slice(0, 350)}`);
  return text ? JSON.parse(text) : null;
}
async function submitPage(path, fields) {
  const response = await request(path);
  assert.equal(response.status, 200);
  const html = await response.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  let submit;
  const location = { href: '' };
  const element = { addEventListener: (_event, callback) => { submit = callback; } };
  runInNewContext(scripts[0][1], {
    document: { getElementById: () => element },
    FormData: class { get(key) { return fields[key]; } },
    location,
    fetch: (url, options) => request(url, { ...options, body: options.body }),
  });
  await submit({ preventDefault() {} });
  assert.ok(location.href, `Page submission failed: ${element.textContent}`);
  return location.href;
}
try {
  assert.equal(await (await request('/health')).text(), 'ok');
  assert.equal((await json('/api/session')).authenticated, false);
  await json('/api/protected/session', {}, 401);
  await json('/api/protected/jwt', {}, 401);
  await json('/api/protected/jwt', { headers: { Authorization: 'Bearer invalid' } }, 401);
  const metadata = await json('/api/auth/.well-known/openid-configuration');
  assert.equal(metadata.issuer, `${base}/api/auth`);
  assert.equal((await json('/.well-known/openid-configuration')).issuer, metadata.issuer);
  assert.equal((await json('/.well-known/oauth-authorization-server/api/auth')).issuer, metadata.issuer);
  const preflight = await request('/api/auth/sign-in/email', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'access-control-request-method': 'POST' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  const untrusted = await request('/api/session', { headers: { Origin: 'https://untrusted.example' } });
  assert.equal(untrusted.headers.get('access-control-allow-origin'), null);
  await json('/api/auth/sign-in/email', { body: { email, password }, headers: { Origin: 'https://untrusted.example' } }, 403);
  const signedUp = await json('/api/auth/sign-up/email', { body: { name: 'Auth Smoke Test', email, password } });
  userId = signedUp.user.id;
  assert.ok(cookie);
  assert.ok((await json('/api/session')).authenticated);
  assert.equal((await json('/api/protected/session')).user.id, userId);
  assert.ok((await json('/api/session', { authenticated: false, headers: { Authorization: `Bearer ${signedUp.token}` } })).authenticated);
  const { token } = await json('/api/auth/token');
  const jwks = await json('/api/auth/jwks');
  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), { issuer: base, audience: base });
  assert.equal(payload.sub, userId);
  assert.equal((await json('/api/protected/jwt', { headers: { Authorization: `Bearer ${token}` } })).payload.sub, userId);
  console.log('PASS: signup, cookie/bearer sessions, JWT signature/JWKS, protected routes, discovery and CORS');

  for (const next of ['//evil.example', '/\\evil.example', '/</script><script>alert(1)</script>', '/?a=1&b=2']) {
    const response = await request(`/sign-in?${new URLSearchParams({ next })}`);
    const html = await response.text();
    assert.equal([...html.matchAll(/<script>/g)].length, 1);
    if (next.includes("</script>")) continue;
    const destination = await submitPage(`/sign-in?${new URLSearchParams({ next })}`, { email, password });
    assert.equal(new URL(destination, base).origin, base);
    if (next === '/?a=1&b=2') assert.equal(destination, next);
  }
  const consentHTML = await (await request(`/consent?${new URLSearchParams({ scope: '</script><script>alert(1)</script>' })}`)).text();
  const consentScripts = [...consentHTML.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(consentScripts.length, 1);
  new Script(consentScripts[0][1]);
  console.log('PASS: page script escaping, redirect validation and query preservation');
  const client = await json('/api/auth/oauth2/register', { body: {
    client_name: 'Auth Smoke Client', redirect_uris: ['http://localhost:9876/callback'],
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], scope: 'openid profile email offline_access',
  } });
  clientId = client.client_id;
  await json('/api/auth/sign-out', { body: {} });
  assert.equal((await json('/api/session')).authenticated, false);
  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL('/api/auth/oauth2/authorize', base);
  authorize.search = new URLSearchParams({
    client_id: clientId, redirect_uri: 'http://localhost:9876/callback', response_type: 'code',
    scope: 'openid profile email offline_access', state: 'smoke-state',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }).toString();
  const start = await request(authorize, { headers: { Accept: 'text/html', 'sec-fetch-mode': 'navigate' } });
  assert.ok([200, 302].includes(start.status));
  const loginURL = start.status === 302 ? start.headers.get('location') : (await start.json()).url;
  assert.equal(new URL(loginURL, base).pathname, '/sign-in');
  const consentURL = await submitPage(loginURL, { email, password });
  assert.equal(new URL(consentURL, base).pathname, '/consent');
  const callbackURL = new URL(await submitPage(consentURL, {}), base);
  assert.equal(callbackURL.origin, 'http://localhost:9876');
  assert.equal(callbackURL.searchParams.get('state'), 'smoke-state');
  const code = callbackURL.searchParams.get('code');
  assert.ok(code);
  const exchange = { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: 'http://localhost:9876/callback' };
  const tokens = await json('/api/auth/oauth2/token', { body: new URLSearchParams(exchange).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);
  assert.ok(tokens.id_token);
  const idClaims = await jwtVerify(tokens.id_token, createLocalJWKSet(await json('/api/auth/jwks')), { issuer: metadata.issuer, audience: clientId });
  assert.equal(idClaims.payload.sub, userId);
  const info = await json('/api/auth/oauth2/userinfo', { authenticated: false, headers: { Authorization: `Bearer ${tokens.access_token}` } });
  assert.equal(info.email, email);
  await json('/api/auth/oauth2/token', { body: new URLSearchParams(exchange).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 401);
  const refreshed = await json('/api/auth/oauth2/token', { body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.ok(refreshed.access_token);
  await json('/api/auth/oauth2/revoke', { body: new URLSearchParams({ client_id: clientId, token: refreshed.refresh_token }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  await json('/api/auth/oauth2/token', { body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshed.refresh_token }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 400);
  await json('/api/auth/sign-out', { body: {} });
  await json('/api/protected/session', {}, 401);
  console.log('PASS: OAuth PKCE login/consent pages, code exchange/replay denial, ID token, userinfo, refresh and revocation');
} finally {
  if (userId) {
    try {
      await json('/api/auth/sign-in/email', { body: { email, password } });
      if (clientId) await json('/api/auth/oauth2/delete-client', { body: { client_id: clientId } });
      await json('/api/auth/revoke-sessions', { body: {} });
      assert.equal((await json('/api/session')).authenticated, false);
      console.log('PASS: test client deleted and all test user sessions revoked');
    } catch (error) {
      console.error('Test cleanup failed:', error.message);
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ cleanup: { email, userId, clientId } }));
}
