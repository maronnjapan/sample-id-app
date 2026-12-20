/**
 * アプリ②：クライアントが、CIBA のバックチャネル認証エンドポイントに、private_key_jwt で認証した認証リクエストを送る。
 *
 * 資料の「Attacker Obtaining Private Key JWTs」の Example 2（Client-Initiated Backchannel Authentication Flow）が前提にしている、
 * 正規の流れだけを動かす。資料が述べる攻撃の部分（攻撃者が用意する認可サーバー、アサーションの流用）は実装していない。
 *
 * このプロセスがクライアントである。公開鍵の JWK Set を jwks_uri（http://localhost:4201/jwks.json）で公開し、流れを一度動かす。
 * クライアントは、認可サーバーに事前に登録してある（client_id app2-client）。
 * 1. 認可サーバーのメタデータを取り、バックチャネル認証エンドポイントの URL を読む
 * 2. 認証リクエスト（CIBA Core 1.0 §7.1）を送る。client_assertion の aud はバックチャネル認証エンドポイントの URL にする
 * この後の、ユーザーの承認とトークンの受け取りは、アプリ⑥で動かす。
 * 終わったら、各プロセスの記録を ../../traces/app2.html にまとめる。期待どおりなら終了コード 0 で終わる。
 */
import { expectJson, runFlow } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createClientAssertion, loadClientKey } from './client-key.js';
import { client, lanes, tracer } from './trace.js';

/** このクライアントの URL。jwks_uri は、これにパスを付けたもの。 */
const CLIENT = 'http://localhost:4201';
/** 認可サーバーに事前に登録してある client_id。 */
const CLIENT_ID = 'app2-client';
/** 使う認可サーバーの issuer identifier。エンドポイントの URL は、メタデータから読む。 */
const ISSUER = 'http://localhost:4202';
/** private_key_jwt の client_assertion_type（RFC 7523 §2.2）。 */
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const key = await loadClientKey('../../keys/app2-client.pem');
client.startup(`client_id は ${CLIENT_ID}（認可サーバーに事前に登録してある）。署名鍵（RS256）を${key.origin}。kid は ${key.kid}`);

// jwks_uri。認可サーバーは、client_assertion の署名を確かめるときに、ここから公開鍵を取る。
const app = new Hono();
app.use(tracer.middleware(client.party));
app.get('/jwks.json', (c) => c.json({ keys: [key.publicJwk] }));
const server = serve({ fetch: app.fetch, port: Number(new URL(CLIENT).port) });
client.startup(`公開鍵を jwks_uri（${CLIENT}/jwks.json）で公開した`);

const ok = await runFlow(tracer, {
  app: 'app2',
  title: 'アプリ② CIBA のバックチャネル認証リクエスト（private_key_jwt）',
  about: {
    source: '資料「Attacker Obtaining Private Key JWTs」Example 2（Client-Initiated Backchannel Authentication Flow）の正規の流れ',
    expect: 'バックチャネル認証エンドポイントが client_assertion を受け付けて auth_req_id を返す',
  },
  lanes,
  async run() {
    tracer.section('1. 認可サーバーのメタデータを読む');
    const metadata = await expectJson(
      await client.fetch(`${ISSUER}/.well-known/openid-configuration`, {
        intent: '認可サーバーのメタデータ（OpenID Connect Discovery）を取り、バックチャネル認証エンドポイントの URL を調べる',
      }),
      200,
    );
    const backchannelEndpoint: string = metadata.backchannel_authentication_endpoint;
    client.note(`メタデータを読んだ: backchannel_authentication_endpoint ${backchannelEndpoint}`);

    tracer.section('2. バックチャネル認証リクエストを送る');
    // client_assertion の aud は、このリクエストを送るエンドポイント（メタデータの backchannel_authentication_endpoint）の URL にする。
    const clientAssertion = await createClientAssertion(key, { clientId: CLIENT_ID, audience: backchannelEndpoint });
    const accepted = await expectJson(
      await client.fetch(backchannelEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          scope: 'openid',
          login_hint: 'testuser',
          client_assertion_type: CLIENT_ASSERTION_TYPE,
          client_assertion: clientAssertion,
        }),
        intent: [
          'ユーザー testuser の認証を求めるリクエストを、バックチャネル認証エンドポイントに送る（CIBA Core 1.0 §7.1）',
          `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの backchannel_authentication_endpoint（${backchannelEndpoint}）にした`,
        ],
      }),
      200,
    );
    client.note(`auth_req_id を受け取った（${accepted.expires_in} 秒有効。トークンを取りに行く間隔は ${accepted.interval} 秒）`);
    return `バックチャネル認証エンドポイントが 200 で auth_req_id（${accepted.auth_req_id}）を返した。この後は、ユーザーが認証デバイスで承認し、クライアントが auth_req_id でトークンを取りに行く（アプリ⑥）`;
  },
});

server.close();
process.exit(ok ? 0 : 1);
