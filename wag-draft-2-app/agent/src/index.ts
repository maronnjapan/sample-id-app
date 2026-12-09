/**
 * Agent（draft-02 §2 のワークロード）。実際の AI エージェントではなく、WAG の流れを一度たどって終わる疑似的なものである。
 *
 * Platform が Agent を起動するときに渡す資格情報を、環境変数 `AGENT_CREDENTIAL` で受け取る。
 * 資格情報は Workload Identity Provider にだけ見せる。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** この Agent を動かしている Platform。その Workload Identity Provider から WAG を得る。 */
const PLATFORM = 'https://localhost:4001';
/** アクセストークンを得る Authorization Server の issuer identifier。 */
const AUTHORIZATION_SERVER = 'https://localhost:4002';
/** 呼び出す Resource Server（MCP サーバー）。 */
const RESOURCE = 'https://localhost:4003/mcp';

/** フォームを POST し、JSON の応答を返す。エラーの応答は、error、error_description、error_uri を並べた例外にする。 */
async function post(url: string, form: Record<string, string>): Promise<Record<string, any>> {
  const response = await fetch(url, { method: 'POST', body: new URLSearchParams(form) });
  const body = await response.json();
  if (!response.ok) throw new Error([body.error, body.error_description, body.error_uri].filter(Boolean).join(' | '));
  return body;
}

/** WAG を得て、アクセストークンに引き換え、MCP サーバーのツールを呼ぶ（§3 の 3）。 */
async function run(): Promise<void> {
  // 1. Workload Identity Provider から、認可サーバーに宛てた WAG を得る（§5 の Token Exchange）。
  const { access_token: wag } = await post(`${PLATFORM}/token`, {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    requested_token_type: 'urn:ietf:params:oauth:token-type:wag',
    subject_token: process.env.AGENT_CREDENTIAL ?? '',
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    audience: AUTHORIZATION_SERVER,
    scope: 'tickets:read comments:write',
  });

  // 2. 認可サーバーが WAG に対応していることを、メタデータで確かめる（§8）。
  const metadata = await (await fetch(`${AUTHORIZATION_SERVER}/.well-known/openid-configuration`)).json();
  if (!metadata.authorization_grant_profiles_supported?.includes('urn:ietf:params:oauth:grant-profile:wag')) {
    throw new Error('The authorization server does not support Workload Authorization Grants');
  }

  // 3. 普通の OAuth のトークンリクエストで WAG を提示する（§5）。クライアント認証も client_id も送らない。
  const token = await post(metadata.token_endpoint, {
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: wag,
    resource: RESOURCE,
  });

  // 4. アクセストークンで、リソースサーバー（MCP サーバー）を呼ぶ。
  const client = new Client({ name: 'pseudo-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(RESOURCE), {
      requestInit: { headers: { Authorization: `Bearer ${token.access_token}` } },
    }),
  );
  await client.callTool({ name: 'add_comment', arguments: { ticket: 'DB-1', text: 'The migration plan is ready.' } });
  const tickets = await client.callTool({ name: 'list_tickets' });
  await client.close();

  // 結果を表示する。アクセストークンは、読めるように中のクレームを出す。sub と client_id が Agent を、aud がリソースを指す。
  const claims = JSON.parse(Buffer.from(token.access_token.split('.')[1], 'base64url').toString());
  console.dir(
    { token: { ...token, access_token: claims }, tickets: JSON.parse((tickets.content as { text: string }[])[0].text) },
    { depth: null },
  );
}

await run().catch((error: Error) => {
  console.log(`refused: ${error.message}`);
  process.exitCode = 1;
});
