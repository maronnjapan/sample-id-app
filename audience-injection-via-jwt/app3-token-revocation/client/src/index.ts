/**
 * アプリ③：クライアントが、受け取ったアクセストークンを、取り消しエンドポイントに private_key_jwt で認証して取り消す。
 *
 * 資料の「Attacker Obtaining Private Key JWTs」の Example 3（Token Revocation）が前提にしている、正規の流れだけを動かす。
 * 資料が述べる攻撃の部分（攻撃者が用意する認可サーバー、アサーションの流用）は実装していない。
 *
 * このプロセスがクライアントである。公開鍵の JWK Set を jwks_uri（http://localhost:4301/jwks.json）で公開し、流れを一度動かす。
 * クライアントは、認可サーバーに事前に登録してある（client_id app3-client）。
 * 1. 認可サーバーのメタデータを取り、トークンエンドポイントと取り消しエンドポイントの URL を読む
 * 2. 取り消すアクセストークンを、クライアントクレデンシャルズで受け取る。client_assertion の aud はトークンエンドポイントの URL にする
 * 3. アクセストークンを取り消す（RFC 7009）。client_assertion の aud は取り消しエンドポイントの URL にする
 * 終わったら、各プロセスの記録を ../../traces/app3.html にまとめる。期待どおりなら終了コード 0 で終わる。
 */
import { expectJson, peekJwt, runFlow, summarizeJwt } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createClientAssertion, loadClientKey } from './client-key.js';
import { client, lanes, tracer } from './trace.js';

/** このクライアントの URL。jwks_uri は、これにパスを付けたもの。 */
const CLIENT = 'http://localhost:4301';
/** 認可サーバーに事前に登録してある client_id。 */
const CLIENT_ID = 'app3-client';
/** 使う認可サーバーの issuer identifier。エンドポイントの URL は、メタデータから読む。 */
const ISSUER = 'http://localhost:4302';
/** private_key_jwt の client_assertion_type（RFC 7523 §2.2）。 */
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const key = await loadClientKey('../../keys/app3-client.pem');
client.startup(`client_id は ${CLIENT_ID}（認可サーバーに事前に登録してある）。署名鍵（RS256）を${key.origin}。kid は ${key.kid}`);

// jwks_uri。認可サーバーは、client_assertion の署名を確かめるときに、ここから公開鍵を取る。
const app = new Hono();
app.use(tracer.middleware(client.party));
app.get('/jwks.json', (c) => c.json({ keys: [key.publicJwk] }));
const server = serve({ fetch: app.fetch, port: Number(new URL(CLIENT).port) });
client.startup(`公開鍵を jwks_uri（${CLIENT}/jwks.json）で公開した`);

const ok = await runFlow(tracer, {
  app: 'app3',
  title: 'アプリ③ トークンの取り消し（private_key_jwt）',
  about: {
    source: '資料「Attacker Obtaining Private Key JWTs」Example 3（Token Revocation）の正規の流れ',
    expect: 'トークンエンドポイントがアクセストークンを発行し、取り消しエンドポイントが client_assertion を受け付けて 200 を返す',
  },
  lanes,
  async run() {
    tracer.section('1. 認可サーバーのメタデータを読む');
    const metadata = await expectJson(
      await client.fetch(`${ISSUER}/.well-known/openid-configuration`, {
        intent: '認可サーバーのメタデータ（OpenID Connect Discovery）を取り、トークンエンドポイントと取り消しエンドポイントの URL を調べる',
      }),
      200,
    );
    const { token_endpoint: tokenEndpoint, revocation_endpoint: revocationEndpoint } = metadata;
    client.note(`メタデータを読んだ: token_endpoint ${tokenEndpoint}、revocation_endpoint ${revocationEndpoint}`);

    tracer.section('2. 取り消すアクセストークンを受け取る（クライアントクレデンシャルズ）');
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
          'この後で取り消すアクセストークンを、クライアントクレデンシャルズで受け取る（RFC 6749 §4.4）',
          `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの token_endpoint（${tokenEndpoint}）にした`,
        ],
      }),
      200,
    );
    const accessToken: string = tokens.access_token;
    const claims = peekJwt(accessToken);
    client.note(`アクセストークンを受け取った${claims === undefined ? '' : `: ${summarizeJwt(claims, ['sub', 'scope', 'jti', 'exp'])}`}`);

    tracer.section('3. アクセストークンを取り消す');
    const revoked = await client.fetch(revocationEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token: accessToken,
        token_type_hint: 'access_token',
        client_id: CLIENT_ID,
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        // aud は、このリクエストを送るエンドポイント（メタデータの revocation_endpoint）の URL にする。
        client_assertion: await createClientAssertion(key, { clientId: CLIENT_ID, audience: revocationEndpoint }),
      }),
      intent: [
        '受け取ったアクセストークンを、取り消しエンドポイントで取り消す（RFC 7009）',
        `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの revocation_endpoint（${revocationEndpoint}）にした`,
      ],
    });
    if (revoked.status !== 200) throw new Error(`取り消しエンドポイントが 200 ではなく ${revoked.status} を返した: ${await revoked.text()}`);
    client.note('取り消しエンドポイントが 200 を返した');
    return 'トークンエンドポイントがアクセストークンを発行し、取り消しエンドポイントが client_assertion を受け付けて 200 を返した';
  },
});

server.close();
process.exit(ok ? 0 : 1);
