/**
 * Agent（draft-02 §2 のワークロード）。実際の AI エージェントではなく、WAG の流れをたどる疑似的なものである。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AUTHORIZATION_SERVER, PLATFORM, RESOURCE } from './env.js';

/** フォームを POST し、JSON の応答を返す。エラーの応答は、error、error_description、error_uri を並べた例外にする。 */
async function post(url: string, form: Record<string, string>): Promise<Record<string, any>> {
  const response = await fetch(url, { method: 'POST', body: new URLSearchParams(form) });
  const body = await response.json();
  if (!response.ok) throw new Error([body.error, body.error_description, body.error_uri].filter(Boolean).join(' | '));
  return body;
}

/**
 * Platform から渡された資格情報で WAG を得て、アクセストークンに引き換え、MCP サーバーのツールを呼ぶ（§3 の 3）。
 *
 * @param credential Platform が Agent に渡した資格情報。Workload Identity Provider にだけ見せる
 * @returns トークンレスポンスと、ツールを呼んだ後のチケットの一覧
 */
export async function runAgent(credential: string) {
  // 1. Workload Identity Provider から、認可サーバーに宛てた WAG を得る（§5 の Token Exchange）。
  const { access_token: wag } = await post(`${PLATFORM}/token`, {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    requested_token_type: 'urn:ietf:params:oauth:token-type:wag',
    subject_token: credential,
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
  return { token, tickets: JSON.parse((tickets.content as { text: string }[])[0].text) };
}
