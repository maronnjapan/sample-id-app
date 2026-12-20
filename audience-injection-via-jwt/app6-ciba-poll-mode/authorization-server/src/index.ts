/**
 * アプリ⑥の認可サーバー。
 *
 * `oidc-provider/` は CLI（`maronn-oidc generate hono --enable ciba ...`）の生成物で、
 * CIBA のバックチャネル認証エンドポイント、認証デバイスの画面（/ciba）、トークンエンドポイント（poll モード）、
 * private_key_jwt のクライアントアサーションの検証は、すべてその中にある。生成物には手を入れていない。
 * `npm run generate` は、同じ生成物を `.generated/oidc-provider/` に作る（`oidc-provider/` は上書きしない）。
 * このファイルは、クライアントとユーザーを事前に登録し、設定と署名鍵を渡して生成物を起動する。
 * 受けたリクエストと応答、処理の途中のメモは、動きの記録に残す（src/trace.ts）。
 */
import { clientAssertionNotes } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from 'jose';
import { applyOidc } from './oidc-provider/apply.js';
import { clientAssertionAudiencesOf } from './oidc-provider/client-auth.js';
import { createProviderConfig, type ProviderConfig } from './oidc-provider/config.js';
import { createDatabase, registerClient } from './oidc-provider/db/index.js';
import { registerDevelopmentUsers } from './oidc-provider/development.js';
import { CIBA_GRANT_TYPE } from './oidc-provider/features/ciba/request-store.js';
import { authorizationServer, tracer } from './trace.js';

/** この認可サーバーの issuer identifier。メタデータの各エンドポイントの URL は、これにパスを付けたものになる。 */
const ISSUER = 'http://localhost:4602';
/** 事前に登録するクライアント。公開鍵は、クライアントが jwks_uri で公開する。 */
const CLIENT = { id: 'app6-client', jwksUri: 'http://localhost:4601/jwks.json' };

/** 生成物に渡す設定。ここに書かない項目は、生成物の既定値のまま。 */
const config: Partial<ProviderConfig> = {
  issuer: ISSUER,
  // クライアントの jwks_uri（http://localhost:4601/jwks.json）から鍵を取れるようにする。
  // 開発用の設定で、既定の生成物は https の公開ホストの jwks_uri しか取りに行かない。
  allowInsecureClientJwksUri: true,
};

// ID トークンとアクセストークンに署名する鍵。起動のたびにメモリーに作る。
const signingKey = await createSigningKey();
authorizationServer.startup(`issuer は ${ISSUER}。トークンの署名鍵（RS256）を作った。kid は ${signingKey.keyId}`);

// クライアントを事前に登録する。CIBA の poll モードを使い、クライアント認証は private_key_jwt にする。
const db = createDatabase();
await registerClient(db, {
  clientId: CLIENT.id,
  clientName: 'アプリ⑥のクライアント',
  redirectUris: [],
  grantTypes: [CIBA_GRANT_TYPE],
  backchannelTokenDeliveryMode: 'poll',
  tokenEndpointAuthMethods: ['private_key_jwt'],
  tokenEndpointAuthSigningAlg: 'RS256',
  jwksUri: CLIENT.jwksUri,
});
authorizationServer.startup(
  `クライアントを事前に登録した: client_id ${CLIENT.id}、grant_types ${CIBA_GRANT_TYPE}（poll モード）、token_endpoint_auth_method private_key_jwt（RS256）、jwks_uri ${CLIENT.jwksUri}`,
);
authorizationServer.startup('http の jwks_uri（localhost）から鍵を取ってよい設定にした（allowInsecureClientJwksUri。開発用）');
// login_hint で指し、認証デバイスでログインするユーザー。生成物の開発用ユーザー（testuser と otheruser。パスワードは password）を登録する。
await registerDevelopmentUsers(db);
authorizationServer.startup('ユーザー testuser と otheruser を登録した（生成物の開発用ユーザー）');

const app = new Hono();
// 受けたリクエストと応答を記録する（動きを見るためだけ）。
app.use(tracer.middleware(authorizationServer.party));
// 届いた client_assertion と、そのエンドポイントが aud に求める値を書き留める（動きを見るためだけ。検証は生成物がする）。
const providerConfig = createProviderConfig(config);
app.use(clientAssertionNotes(authorizationServer, { audiencesOf: (path) => clientAssertionAudiencesOf(providerConfig, path) }));
applyOidc(app, { config, signingKeyProvider: { getSigningKeys: async () => [signingKey] } });

serve({ fetch: app.fetch, port: Number(new URL(ISSUER).port) });
authorizationServer.startup(`待ち受けを始めた: ${ISSUER}（認証デバイスの画面は ${ISSUER}/ciba）`);

/** トークンに署名する鍵の組を作る。kid は公開鍵の JWK Thumbprint（RFC 7638）にする。 */
async function createSigningKey() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const keyId = await calculateJwkThumbprint(jwk);
  return { privateKey, publicJwk: { ...jwk, kid: keyId, alg: 'RS256', use: 'sig' }, keyId };
}
