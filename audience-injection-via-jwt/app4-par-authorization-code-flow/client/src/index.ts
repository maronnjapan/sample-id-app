/**
 * アプリ④：PAR を使った認可コードフローで、ユーザーがクライアントにログインする。
 * クライアントは、PAR エンドポイントとトークンエンドポイントで、private_key_jwt で認証する。
 *
 * 資料の「Examples of Client Impersonation」の Example 1（OpenID Connect and Pushed Authorization Requests）が題材にしている、
 * 正規の流れだけを動かす。資料が述べる攻撃の部分（入手したアサーションを使ったなりすまし、攻撃者が用意する redirect_uri）は実装していない。
 *
 * このプロセスには、クライアント（http://localhost:4401）と、ユーザーの操作を自動にしたブラウザ（src/user-agent.ts）がいる。
 * クライアントは、認可サーバーに事前に登録してある（client_id app4-client、redirect_uri http://localhost:4401/callback）。
 * 1. クライアントが、認可サーバーのメタデータを読む
 * 2. ブラウザが /start を開くと、クライアントは認可リクエストを PAR エンドポイントに送り（aud は PAR エンドポイントの URL）、
 *    受け取った request_uri を付けて、ブラウザを認可エンドポイントへリダイレクトする
 * 3. ブラウザで、ユーザーがログインし（testuser / password）、同意する
 * 4. 認可サーバーがブラウザを redirect_uri へ戻すと、クライアントは認可コードをトークンエンドポイントで引き換え
 *    （aud はトークンエンドポイントの URL）、ID トークンの署名と中身を確かめる
 * 終わったら、各プロセスの記録を ../../traces/app4.html にまとめる。期待どおりなら終了コード 0 で終わる。
 */
import { expectJson, runFlow } from '@aud-sample/trace';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { html } from 'hono/html';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { createClientAssertion, loadClientKey } from './client-key.js';
import { browser, client, lanes, tracer } from './trace.js';
import { createUserAgent } from './user-agent.js';

/** このクライアントの URL。jwks_uri と redirect_uri は、これにパスを付けたもの。 */
const CLIENT = 'http://localhost:4401';
/** 認可サーバーに事前に登録してある client_id と redirect_uri。 */
const CLIENT_ID = 'app4-client';
const REDIRECT_URI = `${CLIENT}/callback`;
/** 使う認可サーバーの issuer identifier。エンドポイントの URL は、メタデータから読む。 */
const ISSUER = 'http://localhost:4402';
/** private_key_jwt の client_assertion_type（RFC 7523 §2.2）。 */
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const key = await loadClientKey('../../keys/app4-client.pem');
client.startup(`client_id は ${CLIENT_ID}（認可サーバーに事前に登録してある）。署名鍵（RS256）を${key.origin}。kid は ${key.kid}`);

/** 認可サーバーのメタデータ。流れの 1 で読む。 */
let metadata: Record<string, any> = {};
/** ID トークンの署名を確かめる、認可サーバーの公開鍵（メタデータの jwks_uri から取る）。 */
let issuerKeys: ReturnType<typeof createRemoteJWKSet>;
/** /start で始めて、/callback で終わるログイン。state ごとに、PKCE の code_verifier と nonce を覚えておく。 */
const pending = new Map<string, { codeVerifier: string; nonce: string }>();
/** 確かめた ID トークンのクレーム。流れの結果を確かめるのに使う。 */
let idTokenClaims: JWTPayload | undefined;

const app = new Hono();
app.use(tracer.middleware(client.party));
app.onError((error, c) => {
  client.note(`処理を続けられなかった: ${error.message}`);
  return c.text(error.message, 500);
});

// jwks_uri。認可サーバーは、client_assertion の署名を確かめるときに、ここから公開鍵を取る。
app.get('/jwks.json', (c) => c.json({ keys: [key.publicJwk] }));

// ログインを始める。認可リクエストを PAR エンドポイントに送り、受け取った request_uri を付けて、ブラウザを認可エンドポイントへ送る。
app.get('/start', async (c) => {
  const state = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  // PKCE（RFC 7636）。code_verifier は、認可コードをトークンに引き換えるときに送る。
  const codeVerifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const codeChallenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))).toString('base64url');
  pending.set(state, { codeVerifier, nonce });

  const parEndpoint: string = metadata.pushed_authorization_request_endpoint;
  const pushed = await expectJson(
    await client.fetch(parEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        response_type: 'code',
        redirect_uri: REDIRECT_URI,
        scope: 'openid profile',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        // aud は、このリクエストを送るエンドポイント（メタデータの pushed_authorization_request_endpoint）の URL にする。
        client_assertion: await createClientAssertion(key, { clientId: CLIENT_ID, audience: parEndpoint }),
      }),
      intent: [
        '認可リクエストを PAR エンドポイントに送り、request_uri を受け取る（RFC 9126）',
        `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの pushed_authorization_request_endpoint（${parEndpoint}）にした`,
      ],
    }),
    201,
  );
  client.note('request_uri を受け取ったので、それを付けて、ブラウザを認可エンドポイントへリダイレクトする');
  return c.redirect(`${metadata.authorization_endpoint}?${new URLSearchParams({ client_id: CLIENT_ID, request_uri: pushed.request_uri })}`);
});

// redirect_uri。認可コードをトークンエンドポイントで引き換え、ID トークンを確かめる。
app.get('/callback', async (c) => {
  const { code, state = '', iss } = c.req.query();
  const login = pending.get(state);
  if (login === undefined || code === undefined) throw new Error('state が /start で作ったものではないか、code がない');
  pending.delete(state);
  // 認可レスポンスの iss（RFC 9207）が、使っている認可サーバーであることを確かめる。
  if (iss !== metadata.issuer) throw new Error(`認可レスポンスの iss（${iss}）が、使っている認可サーバー（${metadata.issuer}）ではない`);
  client.note('state が /start で作ったものと同じで、iss が使っている認可サーバーなので、認可コードを引き換える');

  const tokenEndpoint: string = metadata.token_endpoint;
  const tokens = await expectJson(
    await client.fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: login.codeVerifier,
        client_id: CLIENT_ID,
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        // aud は、このリクエストを送るエンドポイント（メタデータの token_endpoint）の URL にする。
        client_assertion: await createClientAssertion(key, { clientId: CLIENT_ID, audience: tokenEndpoint }),
      }),
      intent: [
        '認可コードを、トークンエンドポイントでトークンに引き換える（OIDC Core 1.0 §3.1.3）',
        `クライアント認証は private_key_jwt。client_assertion の aud は、メタデータの token_endpoint（${tokenEndpoint}）にした`,
      ],
    }),
    200,
  );

  // ID トークンの署名を認可サーバーの公開鍵で確かめ、iss、aud、exp と、/start で送った nonce を確かめる（OIDC Core 1.0 §3.1.3.7）。
  const { payload } = await jwtVerify(tokens.id_token, issuerKeys, { issuer: metadata.issuer, audience: CLIENT_ID });
  if (payload.nonce !== login.nonce) throw new Error('ID トークンの nonce が、/start で送ったものと違う');
  client.note(`ID トークンの署名と、iss、aud、exp、nonce を確かめた。ログインしたユーザーは ${payload.sub}`);
  idTokenClaims = payload;
  return c.html(html`<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><title>ログインしました</title></head>
<body><h1>ログインしました</h1><p>ユーザー: ${payload.sub}（${payload.name ?? ''}）</p></body>
</html>`);
});

const server = serve({ fetch: app.fetch, port: Number(new URL(CLIENT).port) });
client.startup(`待ち受けを始めた: ${CLIENT}（/start、/callback、jwks_uri の /jwks.json）`);

const agent = createUserAgent(browser);

const ok = await runFlow(tracer, {
  app: 'app4',
  title: 'アプリ④ PAR を使った認可コードフロー（private_key_jwt）',
  about: {
    source: '資料「Examples of Client Impersonation」Example 1（OpenID Connect and Pushed Authorization Requests）の正規の流れ',
    expect: 'PAR エンドポイントとトークンエンドポイントが、それぞれ client_assertion を受け付け、クライアントがユーザーの ID トークンを受け取る',
  },
  lanes,
  async run() {
    tracer.section('1. クライアントが、認可サーバーのメタデータを読む');
    metadata = await expectJson(
      await client.fetch(`${ISSUER}/.well-known/openid-configuration`, {
        intent: '認可サーバーのメタデータ（OpenID Connect Discovery）を取り、各エンドポイントの URL と、公開鍵の場所（jwks_uri）を調べる',
      }),
      200,
    );
    issuerKeys = createRemoteJWKSet(new URL(metadata.jwks_uri));
    client.note(
      `メタデータを読んだ: pushed_authorization_request_endpoint ${metadata.pushed_authorization_request_endpoint}、authorization_endpoint ${metadata.authorization_endpoint}、token_endpoint ${metadata.token_endpoint}`,
    );

    tracer.section('2. ログインを始める（クライアントが PAR で認可リクエストを送る）');
    let response = await agent.open(`${CLIENT}/start`, 'ユーザーが、クライアントの「ログイン」（/start）を開く');

    tracer.section('3. 認可サーバーでログインし、同意する');
    response = await agent.follow(response, [
      'クライアントの指示（302）で、認可エンドポイントへ移る',
      'URL には、client_id と、PAR で受け取った request_uri だけが付いている。認可リクエストの中身は、認可サーバーが PAR で預かっている',
    ]);
    response = await agent.follow(response, '認可サーバーの指示（302）で、ログイン画面へ移る');
    const [loginForm] = (await agent.read(response)).forms;
    response = await agent.submit(loginForm, { username: 'testuser', password: 'password' }, 'ユーザー名とパスワード（testuser / password）を入れて、ログインする');
    response = await agent.follow(response, '認可サーバーの指示（302）で、同意画面へ移る');
    const [consentForm] = (await agent.read(response)).forms;
    response = await agent.submit(consentForm, { action: 'approve' }, '「Approve」を押して、クライアントに許可を与えることに同意する');

    tracer.section('4. 認可コードをトークンに引き換える');
    response = await agent.follow(response, [
      '認可サーバーの指示（302）で、クライアントの redirect_uri へ戻る',
      'URL には、認可コード（code）、state、iss が付いている',
    ]);
    await agent.read(response);
    if (idTokenClaims === undefined) throw new Error('クライアントが ID トークンを受け取っていない');
    return `ユーザー ${idTokenClaims.sub} がログインし、クライアントは PAR エンドポイントとトークンエンドポイントで private_key_jwt で認証して、ID トークンを受け取った`;
  },
});

server.close();
process.exit(ok ? 0 : 1);
