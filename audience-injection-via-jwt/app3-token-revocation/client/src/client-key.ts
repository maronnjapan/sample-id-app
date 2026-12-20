/**
 * クライアントの署名鍵と、private_key_jwt のクライアントアサーション（OIDC Core 1.0 §9、RFC 7523 §3）。
 *
 * 鍵はファイル（PKCS #8 の PEM）から読み、なければ作って書き込む。次に動かしたときも同じ鍵を使う。
 * 認可サーバーは jwks_uri から取った鍵をしばらくキャッシュするので、認可サーバーを起動したままクライアントだけを動かし直しても、
 * 同じ鍵なら署名を確かめられる。鍵のファイルは keys/ に置き、Git には入れない。
 * kid は公開鍵の JWK Thumbprint（RFC 7638）にする。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SignJWT, calculateJwkThumbprint, exportJWK, exportPKCS8, generateKeyPair, importPKCS8, type JWK } from 'jose';

const ALG = 'RS256';

export interface ClientKey {
  privateKey: CryptoKey;
  /** jwks_uri で公開する公開鍵。kid、alg、use を付けてある */
  publicJwk: JWK & { kid: string };
  kid: string;
  /** 鍵をどう用意したか（起動時に書き留める） */
  origin: string;
}

export async function loadClientKey(file: string): Promise<ClientKey> {
  let privateKey: CryptoKey;
  let origin: string;
  if (existsSync(file)) {
    privateKey = await importPKCS8(readFileSync(file, 'utf8'), ALG, { extractable: true });
    origin = `ファイル ${file} から読んだ`;
  } else {
    ({ privateKey } = await generateKeyPair(ALG, { extractable: true }));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await exportPKCS8(privateKey), { mode: 0o600 });
    origin = `作ってファイル ${file} に保存した`;
  }
  // 秘密鍵の JWK から、公開鍵のメンバーだけを取り出す。
  const { kty, n, e } = await exportJWK(privateKey);
  const publicMembers: JWK = { kty, n, e };
  const kid = await calculateJwkThumbprint(publicMembers);
  return { privateKey, publicJwk: { ...publicMembers, kid, alg: ALG, use: 'sig' }, kid, origin };
}

/**
 * private_key_jwt のクライアントアサーションを作る。
 *
 * iss と sub は client_id、aud は呼び出し側が決めた値（このアプリでは、リクエストを送るエンドポイントの URL）にする。
 * jti は毎回新しい値にし（認可サーバーは同じ jti の再提示を断る）、有効期間は 60 秒にする。
 */
export function createClientAssertion(key: ClientKey, claims: { clientId: string; audience: string }): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: ALG, kid: key.kid })
    .setIssuer(claims.clientId)
    .setSubject(claims.clientId)
    .setAudience(claims.audience)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('60s')
    .sign(key.privateKey);
}
