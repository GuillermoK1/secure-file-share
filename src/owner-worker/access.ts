export interface AccessConfig {
  TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL?: string;
}

export interface VerifierDeps {
  fetch: (url: string, init?: { redirect: 'manual' }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  /** Milliseconds since the epoch. */
  now: () => number;
}

const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
const KEYS_LIFETIME_MS = 60 * 60 * 1000;
const REFETCH_PAUSE_MS = 60 * 1000;

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}

function b64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('bad base64url');
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));
  if (typeof value !== 'object' || value === null) throw new Error('not an object');
  return value as Record<string, unknown>;
}

/** Returns a check for Cloudflare Access tokens. Any problem means false. */
export function createVerifier(deps: VerifierDeps) {
  let cache: { domain: string; keys: Jwk[]; fetchedAt: number } | undefined;
  let lastAttempt = -Infinity;

  async function findKey(domain: string, kid: string): Promise<Jwk | undefined> {
    const now = deps.now();
    if (cache && cache.domain === domain && now - cache.fetchedAt < KEYS_LIFETIME_MS) {
      const known = cache.keys.find((k) => k.kid === kid);
      if (known || now - lastAttempt < REFETCH_PAUSE_MS) return known;
    }
    lastAttempt = now;
    const response = await deps.fetch(`https://${domain}/cdn-cgi/access/certs`, { redirect: 'manual' });
    if (!response.ok) return undefined;
    const { keys } = (await response.json()) as { keys: Jwk[] };
    if (!Array.isArray(keys)) return undefined;
    cache = { domain, keys, fetchedAt: now };
    return keys.find((k) => k.kid === kid);
  }

  return async function isAuthorized(request: Request, config: AccessConfig): Promise<boolean> {
    try {
      const { TEAM_DOMAIN: domain, ACCESS_AUD: audience, OWNER_EMAIL: owner } = config;
      if (!domain || !audience || !owner || !TEAM_DOMAIN.test(domain)) return false;

      const token = request.headers.get('Cf-Access-Jwt-Assertion');
      if (!token) return false;
      const parts = token.split('.');
      if (parts.length !== 3) return false;
      const [head, body, signature] = parts as [string, string, string];

      const header = decodeJson(head);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') return false;
      const jwk = await findKey(domain, header.kid);
      if (!jwk) return false;

      const key = await crypto.subtle.importKey(
        'jwk',
        { kty: jwk.kty, n: jwk.n, e: jwk.e },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      const valid = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        key,
        b64urlToBytes(signature),
        new TextEncoder().encode(`${head}.${body}`),
      );
      if (!valid) return false;

      const claims = decodeJson(body);
      const now = Math.floor(deps.now() / 1000);
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      return (
        claims.iss === `https://${domain}` &&
        audiences.includes(audience) &&
        typeof claims.exp === 'number' &&
        claims.exp > now &&
        (claims.nbf === undefined || (typeof claims.nbf === 'number' && claims.nbf <= now)) &&
        typeof claims.email === 'string' &&
        claims.email.toLowerCase() === owner.toLowerCase()
      );
    } catch {
      return false;
    }
  };
}
