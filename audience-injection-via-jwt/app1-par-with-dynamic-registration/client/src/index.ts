/**
 * アプリ①：動的クライアント登録をしたクライアントが、PAR エンドポイントに、private_key_jwt で認証した認可リクエストを送る。
 *
 * 資料の「Attacker Obtaining Private Key JWTs」の Example 1（OpenID Connect and Pushed Authorization Requests）が前提にしている、
 * 正規の流れだけを動かす。資料が述べる攻撃の部分（攻撃者が用意する認可サーバー、アサーションの流用）は実装していない。
 *
 * このプロセスがクライアントである。公開鍵の JWK Set を jwks_uri（http://localhost:4101/jwks.json）で公開し、流れを一度動かす。
 * 1. 認可サーバーのメタデータを取り、登録エンドポイントと PAR エンドポイントの URL を読む
 * 2. 動的クライアント登録（RFC 7591）で、private_key_jwt と jwks_uri を登録し、client_id を受け取る
 * 3. 認可リクエストを PAR エンドポイント（RFC 9126）に送る。client_assertion の aud は PAR エンドポイントの URL にする
 * この後の、ブラウザを認可エンドポイントに送ってからの流れは、アプリ④で動かす。
 * 終わったら、各プロセスの記録を ../../traces/app1.html にまとめる。期待どおりなら終了コード 0 で終わる。
 */
import { expectJson, runFlow } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createClientAssertion, loadClientKey } from './client-key.js';
import { client, lanes, tracer } from './trace.js';

/** このクライアントの URL。jwks_uri と redirect_uri は、これにパスを付けたもの。 */
const CLIENT = 'http://localhost:4101';
/** 使う認可サーバーの issuer identifier。エンドポイントの URL は、メタデータから読む。 */
const ISSUER = 'http://localhost:4102';
const REDIRECT_URI = `${CLIENT}/callback`;
/** private_key_jwt の client_assertion_type（RFC 7523 §2.2）。 */
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const key = await loadClientKey('../../keys/app1-client.pem');
client.startup(`署名鍵（RS256）を${key.origin}。kid は ${key.kid}`);

// jwks_uri。認可サーバーは、client_assertion の署名を確かめるときに、ここから公開鍵を取る。
const app = new Hono();
app.use(tracer.middleware(client.party));
app.get('/jwks.json', (c) => c.json({ keys: [key.publicJwk] }));
const server = serve({ fetch: app.fetch, port: Number(new URL(CLIENT).port) });
client.startup(`公開鍵を jwks_uri（${CLIENT}/jwks.json）で公開した`);

const ok = await runFlow(tracer, {
  app: 'app1',
  title: 'アプリ① 動的クライアント登録と PAR（private_key_jwt）',
  about: {
    source: '資料「Attacker Obtaining Private Key JWTs」Example 1（OpenID Connect and Pushed Authorization Requests）の正規の流れ',
    expect: '登録エンドポイントが client_id を返し、PAR エンドポイントが client_assertion を受け付けて request_uri を返す',
  },
  lanes,
  async run() {
    tracer.section('1. 認可サーバーのメタデータを読む');
    const metadata = await expectJson(
      await client.fetch(`${ISSUER}/.well-known/openid-configuration`, {
        intent: '認可サーバーのメタデータ（OpenID Connect Discovery）を取り、登録エンドポイントと PAR エンドポイントの URL を調べる',
      }),
      200,
    );
    const { registration_endpoint: registrationEndpoint, pushed_authorization_request_endpoint: parEndpoint } = metadata;
    client.note(`メタデータを読んだ: registration_endpoint ${registrationEndpoint}、pushed_authorization_request_endpoint ${parEndpoint}`);

    tracer.section('2. クライアントを登録する（動的クライアント登録）');
    const registered = await expectJson(
      await client.fetch(registrationEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'アプリ①のクライアント',
          redirect_uris: [REDIRECT_URI],
          grant_types: ['authorization_code'],
          response_types: ['code'],
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_signing_alg: 'RS256',
          jwks_uri: `${CLIENT}/jwks.json`,
        }),
        intent: [
          '動的クライアント登録で、このクライアントを登録する（RFC 7591）',
          'クライアント認証の方式は private_key_jwt。署名を確かめる公開鍵の場所は jwks_uri で伝える',
        ],
      }),
      201,
    );
    const clientId: string = registered.client_id;
    client.note(`登録できた。client_id は ${clientId}`);

    tracer.section('3. 認可リクエストを PAR エンドポイントに送る');
    // PKCE（RFC 7636）。code_verifier は、認可コードをトークンに引き換えるときに使う値で、アプリ①では使わずに終わる。
    const codeVerifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    const codeChallenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))).toString('base64url');
    // client_assertion の aud は、このリクエストを送るエンドポイント（メタデータの pushed_authorization_request_endpoint）の URL にする。
    const clientAssertion = await createClientAssertion(key, { clientId, audience: parEndpoint });
    const pushed = await expectJson(
      await client.fetch(parEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          response_type: 'code',
          redirect_uri: REDIRECT_URI,
          scope: 'openid',
          state: crypto.randomUUID(),
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          client_assertion_type: CLIENT_ASSERTION_TYPE,
          client_assertion: clientAssertion,
        }),
        intent: [
          '認可リクエストを PAR エンドポイントに送り、request_uri を受け取る（RFC 9126）',
          `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの pushed_authorization_request_endpoint（${parEndpoint}）にした`,
        ],
      }),
      201,
    );
    const authorizationUrl = `${metadata.authorization_endpoint}?${new URLSearchParams({ client_id: clientId, request_uri: pushed.request_uri })}`;
    client.note(`request_uri を受け取った。ブラウザを ${authorizationUrl} へ送れば、認可コードフローが続く`);
    return `登録で client_id ${clientId} を受け取り、PAR エンドポイントが 201 で request_uri（${pushed.request_uri}）を返した。この後は、ブラウザを ${authorizationUrl} へ送れば認可コードフローが続く（アプリ④）`;
  },
});

server.close();
process.exit(ok ? 0 : 1);
