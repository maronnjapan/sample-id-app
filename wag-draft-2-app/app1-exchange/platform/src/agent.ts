/**
 * Agent のランタイム。LLM を使わない MCP クライアントで、決まった順にツールを呼ぶ。
 *
 * ランチャーから受け取るのは、自分の sub と WAG の発行関数だけである。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { LaunchedAgent } from './launcher.js';

/** jwt-bearer グラントのグラントタイプ（RFC 7523 §2.1）。WAG はこれで提示する（draft-02 §5）。 */
export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/** トークンエンドポイントの応答。 */
export interface TokenResponse {
  status: number;
  body: Record<string, any>;
}

/** ランチャーが Agent に設定する値。 */
export interface AgentConfig {
  /** 認可サーバーの issuer identifier（WAG の aud）と、トークンエンドポイント */
  authorizationServer: { issuer: string; tokenEndpoint: string };
  /** 呼び出すリソースサーバー（MCP サーバー）。アクセストークンの宛先として resource に指定する */
  resource: string;
  /** WAG で主張するスコープ */
  scope?: string;
}

/**
 * 流れの 6：WAG を jwt-bearer グラントでトークンエンドポイントに出す（draft-02 §5）。
 *
 * クライアント認証も client_id も送らない。送るのは grant_type、assertion、resource（と scope）だけである。
 */
export async function exchangeWag(
  tokenEndpoint: string,
  params: { assertion: string; resource?: string; scope?: string },
): Promise<TokenResponse> {
  const form = new URLSearchParams({ grant_type: JWT_BEARER, assertion: params.assertion });
  if (params.resource !== undefined) form.set('resource', params.resource);
  if (params.scope !== undefined) form.set('scope', params.scope);
  const response = await fetch(tokenEndpoint, { method: 'POST', body: form });
  return { status: response.status, body: await response.json() };
}

/** 流れの 8：アクセストークンを付けて MCP サーバーにつなぎ、ツールを順に呼ぶ。 */
export async function callMcpTools(
  resource: string,
  accessToken: string,
  calls: { name: string; arguments?: Record<string, unknown> }[],
): Promise<unknown[]> {
  const client = new Client({ name: 'wag-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    }),
  );
  try {
    const results: unknown[] = [];
    for (const call of calls) {
      const result = await client.callTool(call);
      results.push(JSON.parse((result.content as { text: string }[])[0].text));
    }
    return results;
  } finally {
    await client.close();
  }
}

/** Agent の仕事を一度する。WAG を作り、アクセストークンに引き換え、MCP サーバーのツールを呼ぶ。 */
export async function runAgent(agent: LaunchedAgent, config: AgentConfig) {
  // 流れの 5：発行関数で、aud を認可サーバーの issuer にした WAG を作る。
  const wag = await agent.issueWag({ audience: config.authorizationServer.issuer, scope: config.scope });

  // 流れの 6、7：WAG を出し、aud をリソースサーバーにしたアクセストークンを受け取る。
  const token = await exchangeWag(config.authorizationServer.tokenEndpoint, {
    assertion: wag,
    resource: config.resource,
  });
  if (token.status !== 200) {
    throw new Error(`token endpoint answered ${token.status}: ${JSON.stringify(token.body)}`);
  }

  // 流れの 8：アクセストークンを付けて、リソースサーバーを呼ぶ。
  const [whoami, tickets] = await callMcpTools(config.resource, token.body.access_token, [
    { name: 'whoami' },
    { name: 'list_tickets' },
  ]);
  return { wag, token, whoami, tickets };
}

/** JWT のヘッダーとクレームを、署名を確かめずに読む（表示のためだけに使う）。 */
export function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, claims] = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
  return { header, claims };
}
