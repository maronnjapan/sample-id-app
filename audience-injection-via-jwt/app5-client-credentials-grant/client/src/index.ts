/**
 * アプリ⑤：クライアントが、クライアントクレデンシャルズのトークンリクエストを、private_key_jwt で認証して送る。
 *
 * 資料の「Examples of Client Impersonation」の Example 2（Client Credentials Grant）が題材にしている、正規の流れだけを動かす。
 * 資料が述べる攻撃の部分（入手したアサーションを使って、ほかのクライアントになりすますこと）は実装していない。
 *
 * このプロセスがクライアントである。公開鍵の JWK Set を jwks_uri（http://localhost:4501/jwks.json）で公開し、流れを一度動かす。
 * クライアントは、認可サーバーに事前に登録してある（client_id app5-client）。
 * 1. 認可サーバーのメタデータを取り、トークンエンドポイントの URL を読む
 * 2. クライアントクレデンシャルズで、アクセストークンを受け取る。client_assertion の aud はトークンエンドポイントの URL にする
 * 終わったら、各プロセスの記録を ../../traces/app5.html にまとめる。期待どおりなら終了コード 0 で終わる。
 */
import { expectJson, peekJwt, runFlow, summarizeJwt } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createClientAssertion, loadClientKey } from './client-key.js';
import { client, lanes, tracer } from './trace.js';

/** このクライアントの URL。jwks_uri は、これにパスを付けたもの。 */
const CLIENT = 'http://localhost:4501';
/** 認可サーバーに事前に登録してある client_id。 */
const CLIENT_ID = 'app5-client';
/** 使う認可サーバーの issuer identifier。エンドポイントの URL は、メタデータから読む。 */
const ISSUER = 'http://localhost:4502';
/** private_key_jwt の client_assertion_type（RFC 7523 §2.2）。 */
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const key = await loadClientKey('../../keys/app5-client.pem');
client.startup(`client_id は ${CLIENT_ID}（認可サーバーに事前に登録してある）。署名鍵（RS256）を${key.origin}。kid は ${key.kid}`);

// jwks_uri。認可サーバーは、client_assertion の署名を確かめるときに、ここから公開鍵を取る。
const app = new Hono();
app.use(tracer.middleware(client.party));
app.get('/jwks.json', (c) => c.json({ keys: [key.publicJwk] }));
const server = serve({ fetch: app.fetch, port: Number(new URL(CLIENT).port) });
client.startup(`公開鍵を jwks_uri（${CLIENT}/jwks.json）で公開した`);

const ok = await runFlow(tracer, {
  app: 'app5',
  title: 'アプリ⑤ クライアントクレデンシャルズ（private_key_jwt）',
  about: {
    source: '資料「Examples of Client Impersonation」Example 2（Client Credentials Grant）の正規の流れ',
    expect: 'トークンエンドポイントが client_assertion を受け付けて、クライアント自身のアクセストークン（sub は client_id）を発行する',
  },
  lanes,
  async run() {
    tracer.section('1. 認可サーバーのメタデータを読む');
    const metadata = await expectJson(
      await client.fetch(`${ISSUER}/.well-known/openid-configuration`, {
        intent: '認可サーバーのメタデータ（OpenID Connect Discovery）を取り、トークンエンドポイントの URL を調べる',
      }),
      200,
    );
    const tokenEndpoint: string = metadata.token_endpoint;
    client.note(`メタデータを読んだ: token_endpoint ${tokenEndpoint}`);

    tracer.section('2. アクセストークンを受け取る（クライアントクレデンシャルズ）');
    const tokens = await expectJson(
      await client.fetch(tokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          scope: 'api:read',
          client_id: CLIENT_ID,
          client_assertion_type: CLIENT_ASSERTION_TYPE,
          // aud は、このリクエストを送るエンドポイント（メタデータの token_endpoint）の URL にする。
          client_assertion: await createClientAssertion(key, { clientId: CLIENT_ID, audience: tokenEndpoint }),
        }),
        intent: [
          'クライアント自身のためのアクセストークンを、クライアントクレデンシャルズで求める（RFC 6749 §4.4）',
          `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの token_endpoint（${tokenEndpoint}）にした`,
        ],
      }),
      200,
    );
    const claims = peekJwt(tokens.access_token);
    if (claims?.claims.sub !== CLIENT_ID) throw new Error(`アクセストークンの sub が ${CLIENT_ID} ではない: ${JSON.stringify(claims?.claims)}`);
    client.note(`アクセストークンを受け取った: ${summarizeJwt(claims, ['sub', 'aud', 'scope', 'exp'])}`);
    return `トークンエンドポイントが client_assertion を受け付けて、アクセストークンを発行した（${summarizeJwt(claims, ['sub', 'scope'])}）`;
  },
});

server.close();
process.exit(ok ? 0 : 1);
