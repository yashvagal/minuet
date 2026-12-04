// Release upload gate for downloads.studiko.app (R2 bucket studiko-downloads).
// Only GitHub Actions runs of yashvagal/minuet on main can upload: each request carries the run's short-lived
// GitHub OIDC token, checked here against GitHub's published keys. No shared secret exists anywhere.
// PUT /upload/<key> with the file as the body. Keys must start with "minuet/" and can't touch latest.json,
// which is published by hand after a build is checked.

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "studiko-downloads";
const REPO = "yashvagal/minuet";
const REF = "refs/heads/main";

let jwksCache = { at: 0, keys: [] };

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function keys() {
  if (Date.now() - jwksCache.at < 60 * 60 * 1000 && jwksCache.keys.length) return jwksCache.keys;
  const r = await fetch(`${ISSUER}/.well-known/jwks`);
  if (!r.ok) throw new Error("jwks " + r.status);
  jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  return jwksCache.keys;
}

async function verify(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  if (header.alg !== "RS256") return null;
  const jwk = (await keys()).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) return null;
  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== ISSUER || claims.aud !== AUDIENCE) return null;
  if (claims.repository !== REPO || claims.ref !== REF) return null;
  if (!(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)) return null;
  return claims;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "PUT" || !url.pathname.startsWith("/upload/")) return new Response("Not found", { status: 404 });
    const key = decodeURIComponent(url.pathname.slice("/upload/".length));
    if (!/^minuet\/[0-9]+\.[0-9]+\.[0-9]+\/[A-Za-z0-9._-]+$/.test(key)) return new Response("Bad key", { status: 400 });
    const auth = request.headers.get("authorization") || "";
    const claims = auth.startsWith("Bearer ") ? await verify(auth.slice(7)).catch(() => null) : null;
    if (!claims) return new Response("Forbidden", { status: 403 });
    const type = request.headers.get("content-type") || "application/octet-stream";
    const obj = await env.BUCKET.put(key, request.body, { httpMetadata: { contentType: type } });
    return Response.json({ key, size: obj.size, run: claims.run_id });
  },
};
