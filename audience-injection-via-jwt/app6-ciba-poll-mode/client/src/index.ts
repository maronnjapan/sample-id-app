/**
 * アプリ⑥：CIBA の poll モードで、ユーザーが認証デバイスで承認し、クライアントがトークンを受け取る。
 * クライアントは、バックチャネル認証エンドポイントとトークンエンドポイントで、private_key_jwt で認証する。
 *
 * 資料の「Examples of Client Impersonation」の Example 3（Client-Initiated Backchannel Authentication Flow）が題材にしている、
 * 正規の流れだけを動かす。資料が述べる攻撃の部分（入手したアサーションを使ったなりすまし）は実装していない。
 *
 * このプロセスには、クライアント（http://localhost:4601）と、ユーザーの操作を自動にした認証デバイス（src/user-agent.ts）がいる。
 * クライアントは、認可サーバーに事前に登録してある（client_id app6-client、poll モード）。
 * 1. クライアントが、認可サーバーのメタデータを読む
 * 2. クライアントが、ユーザー testuser の認証を求めるリクエストをバックチャネル認証エンドポイントに送り
 *    （aud はバックチャネル認証エンドポイントの URL）、auth_req_id を受け取る
 * 3. クライアントが、interval 秒待ってから、auth_req_id でトークンを取りに行く（aud はトークンエンドポイントの URL）。
 *    ユーザーがまだ承認していないので、authorization_pending が返る
 * 4. ユーザーが、認証デバイスで認可サーバーの画面（/ciba）を開いてログインし（testuser / password）、
 *    binding_message を確かめて承認する
 * 5. クライアントが、interval 秒待ってから、もう一度トークンを取りに行き、ID トークンの署名と中身を確かめる
 * 終わったら、各プロセスの記録を ../../traces/app6.html にまとめる。期待どおりなら終了コード 0 で終わる。
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { expectJson, runFlow } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createClientAssertion, loadClientKey } from './client-key.js';
import { client, device, lanes, tracer } from './trace.js';
import { createUserAgent } from './user-agent.js';

/** このクライアントの URL。jwks_uri は、これにパスを付けたもの。 */
const CLIENT = 'http://localhost:4601';
/** 認可サーバーに事前に登録してある client_id。 */
const CLIENT_ID = 'app6-client';
/** 使う認可サーバーの issuer identifier。エンドポイントの URL は、メタデータから読む。 */
const ISSUER = 'http://localhost:4602';
/** private_key_jwt の client_assertion_type（RFC 7523 §2.2）。 */
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
/** CIBA の grant_type（CIBA Core 1.0 §10.1）。 */
const CIBA_GRANT_TYPE = 'urn:openid:params:grant-type:ciba';
/** ユーザーが、クライアントと認証デバイスの両方で見て、同じリクエストだと確かめるための短い文（CIBA Core 1.0 §7.1）。 */
const BINDING_MESSAGE = `APP6-${Math.floor(1000 + Math.random() * 9000)}`;

const key = await loadClientKey('../../keys/app6-client.pem');
client.startup(`client_id は ${CLIENT_ID}（認可サーバーに事前に登録してある）。署名鍵（RS256）を${key.origin}。kid は ${key.kid}`);

// jwks_uri。認可サーバーは、client_assertion の署名を確かめるときに、ここから公開鍵を取る。
const app = new Hono();
app.use(tracer.middleware(client.party));
app.get('/jwks.json', (c) => c.json({ keys: [key.publicJwk] }));
const server = serve({ fetch: app.fetch, port: Number(new URL(CLIENT).port) });
client.startup(`公開鍵を jwks_uri（${CLIENT}/jwks.json）で公開した`);

const agent = createUserAgent(device);

const ok = await runFlow(tracer, {
  app: 'app6',
  title: 'アプリ⑥ CIBA の poll モード（private_key_jwt）',
  about: {
    source: '資料「Examples of Client Impersonation」Example 3（Client-Initiated Backchannel Authentication Flow）の正規の流れ',
    expect:
      'バックチャネル認証エンドポイントとトークンエンドポイントが、それぞれ client_assertion を受け付け、ユーザーが承認した後に、クライアントがユーザーの ID トークンを受け取る',
  },
  lanes,
  async run() {
    tracer.section('1. クライアントが、認可サーバーのメタデータを読む');
    const metadata = await expectJson(
      await client.fetch(`${ISSUER}/.well-known/openid-configuration`, {
        intent: '認可サーバーのメタデータ（OpenID Connect Discovery）を取り、各エンドポイントの URL と、公開鍵の場所（jwks_uri）を調べる',
      }),
      200,
    );
    const backchannelEndpoint: string = metadata.backchannel_authentication_endpoint;
    const tokenEndpoint: string = metadata.token_endpoint;
    client.note(`メタデータを読んだ: backchannel_authentication_endpoint ${backchannelEndpoint}、token_endpoint ${tokenEndpoint}`);

    /** auth_req_id でトークンを取りに行く（CIBA Core 1.0 §10.1）。client_assertion は、リクエストのたびに作り直す。 */
    async function requestToken(authReqId: string, intent: string): Promise<Response> {
      return client.fetch(tokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: CIBA_GRANT_TYPE,
          auth_req_id: authReqId,
          client_id: CLIENT_ID,
          client_assertion_type: CLIENT_ASSERTION_TYPE,
          // aud は、このリクエストを送るエンドポイント（メタデータの token_endpoint）の URL にする。
          client_assertion: await createClientAssertion(key, { clientId: CLIENT_ID, audience: tokenEndpoint }),
        }),
        intent: [intent, `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの token_endpoint（${tokenEndpoint}）にした`],
      });
    }

    tracer.section('2. クライアントが、バックチャネル認証リクエストを送る');
    const accepted = await expectJson(
      await client.fetch(backchannelEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          scope: 'openid profile',
          login_hint: 'testuser',
          binding_message: BINDING_MESSAGE,
          client_assertion_type: CLIENT_ASSERTION_TYPE,
          // aud は、このリクエストを送るエンドポイント（メタデータの backchannel_authentication_endpoint）の URL にする。
          client_assertion: await createClientAssertion(key, { clientId: CLIENT_ID, audience: backchannelEndpoint }),
        }),
        intent: [
          `ユーザー testuser の認証を求めるリクエストを、バックチャネル認証エンドポイントに送る（CIBA Core 1.0 §7.1）。binding_message は ${BINDING_MESSAGE}`,
          `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの backchannel_authentication_endpoint（${backchannelEndpoint}）にした`,
        ],
      }),
      200,
    );
    const interval: number = accepted.interval ?? 5;
    client.note(
      `auth_req_id を受け取った（${accepted.expires_in} 秒有効。トークンを取りに行く間隔は ${interval} 秒）。ユーザーには、binding_message の ${BINDING_MESSAGE} を見せる`,
    );

    tracer.section('3. クライアントが、トークンを取りに行く（ユーザーはまだ承認していない）');
    client.note(`interval（${interval} 秒）だけ待ってから、トークンを取りに行く`);
    await sleep(interval * 1000);
    const pending = await expectJson(
      await requestToken(accepted.auth_req_id, 'auth_req_id で、トークンを取りに行く（CIBA Core 1.0 §10.1。poll モード）'),
      400,
    );
    if (pending.error !== 'authorization_pending') throw new Error(`authorization_pending ではなく ${pending.error} が返った`);
    client.note('ユーザーがまだ承認していない（authorization_pending）ので、間を空けて、もう一度取りに行く');

    tracer.section('4. ユーザーが、認証デバイスで承認する');
    let response = await agent.open(`${ISSUER}/ciba`, [
      'ユーザーが、認証デバイスで、認可サーバーの画面（/ciba）を開く',
      'まだログインしていないので、ログイン画面が返るはず',
    ]);
    const [loginForm] = (await agent.read(response)).forms;
    response = await agent.submit(loginForm, { username: 'testuser', password: 'password' }, 'ユーザー名とパスワード（testuser / password）を入れて、ログインする');
    const listing = await agent.read(response);
    // 人は binding_message で、自分が始めたリクエストを見分ける。操作を自動にしているので、押すフォームは auth_req_id で選ぶ。
    if (!listing.html.includes(BINDING_MESSAGE)) throw new Error(`承認の画面に、binding_message（${BINDING_MESSAGE}）が出ていない`);
    const decisionForm = listing.forms.find((form) => form.fields.auth_req_id === accepted.auth_req_id);
    if (decisionForm === undefined) throw new Error('承認の画面に、クライアントが受け取った auth_req_id のリクエストがない');
    response = await agent.submit(decisionForm, { decision: 'approve' }, [
      `画面の binding_message（${BINDING_MESSAGE}）が、クライアントで見たものと同じことを確かめて、「Approve」を押す`,
    ]);
    await agent.read(response);

    tracer.section('5. クライアントが、もう一度トークンを取りに行く');
    client.note(`interval（${interval} 秒）だけ待ってから、もう一度トークンを取りに行く`);
    await sleep(interval * 1000);
    const tokens = await expectJson(await requestToken(accepted.auth_req_id, 'auth_req_id で、もう一度トークンを取りに行く'), 200);
    // ID トークンの署名を認可サーバーの公開鍵で確かめ、iss、aud、exp を確かめる（CIBA Core 1.0 §10.1.1、OIDC Core 1.0 §3.1.3.7）。
    const { payload } = await jwtVerify(tokens.id_token, createRemoteJWKSet(new URL(metadata.jwks_uri)), {
      issuer: metadata.issuer,
      audience: CLIENT_ID,
    });
    client.note(`ID トークンの署名と、iss、aud、exp を確かめた。承認したユーザーは ${payload.sub}`);
    if (payload.sub !== 'testuser') throw new Error(`ID トークンの sub が、login_hint で指した testuser ではなく ${payload.sub} だった`);
    return `ユーザー ${payload.sub} が認証デバイスで承認し、クライアントはバックチャネル認証エンドポイントとトークンエンドポイントで private_key_jwt で認証して、ID トークンを受け取った`;
  },
});

server.close();
process.exit(ok ? 0 : 1);
