/**
 * アプリ①の認可サーバー。
 *
 * `oidc-provider/` は CLI（`maronn-oidc generate hono --enable par,dynamic-client-registration ...`）の生成物で、
 * 動的クライアント登録、PAR、private_key_jwt のクライアントアサーションの検証は、すべてその中にある。生成物には手を入れていない。
 * `npm run generate` は、同じ生成物を `.generated/oidc-provider/` に作る（`oidc-provider/` は上書きしない）。
 * このファイルは、設定と署名鍵を渡して生成物を起動する。クライアントは事前に登録せず、動的クライアント登録（POST /register）で受け付ける。
 * 受けたリクエストと応答、処理の途中のメモは、動きの記録に残す（src/trace.ts）。
 */
import { clientAssertionNotes } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from 'jose';
import { applyOidc } from './oidc-provider/apply.js';
import { clientAssertionAudiencesOf } from './oidc-provider/client-auth.js';
import { createProviderConfig, type ProviderConfig } from './oidc-provider/config.js';
import { authorizationServer, tracer } from './trace.js';

/** この認可サーバーの issuer identifier。メタデータの各エンドポイントの URL は、これにパスを付けたものになる。 */
const ISSUER = 'http://localhost:4102';

/** 生成物に渡す設定。ここに書かない項目は、生成物の既定値のまま。 */
const config: Partial<ProviderConfig> = {
  issuer: ISSUER,
  // クライアントの jwks_uri（http://localhost:4101/jwks.json）から鍵を取れるようにする。
  // 開発用の設定で、既定の生成物は https の公開ホストの jwks_uri しか取りに行かない。
  allowInsecureClientJwksUri: true,
};

// トークンに署名する鍵。起動のたびにメモリーに作る（アプリ①は、トークンを発行するところまでは進まない）。
const signingKey = await createSigningKey();
authorizationServer.startup(`issuer は ${ISSUER}。トークンの署名鍵（RS256）を作った。kid は ${signingKey.keyId}`);
authorizationServer.startup('クライアントは事前に登録していない。動的クライアント登録（POST /register）で、誰でも登録できる（生成物の既定）');
authorizationServer.startup('http の jwks_uri（localhost）から鍵を取ってよい設定にした（allowInsecureClientJwksUri。開発用）');

const app = new Hono();
// 受けたリクエストと応答を記録する（動きを見るためだけ）。
app.use(tracer.middleware(authorizationServer.party));
// 届いた client_assertion と、そのエンドポイントが aud に求める値を書き留める（動きを見るためだけ。検証は生成物がする）。
const providerConfig = createProviderConfig(config);
app.use(clientAssertionNotes(authorizationServer, { audiencesOf: (path) => clientAssertionAudiencesOf(providerConfig, path) }));
applyOidc(app, { config, signingKeyProvider: { getSigningKeys: async () => [signingKey] } });

serve({ fetch: app.fetch, port: Number(new URL(ISSUER).port) });
authorizationServer.startup(`待ち受けを始めた: ${ISSUER}`);

/** トークンに署名する鍵の組を作る。kid は公開鍵の JWK Thumbprint（RFC 7638）にする。 */
async function createSigningKey() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const keyId = await calculateJwkThumbprint(jwk);
  return { privateKey, publicJwk: { ...jwk, kid: keyId, alg: 'RS256', use: 'sig' }, keyId };
}
