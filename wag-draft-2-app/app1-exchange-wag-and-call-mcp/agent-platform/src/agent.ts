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
/** WAG のグラントプロファイル。WAG に対応する認可サーバーは、メタデータに載せる（draft-02 §8）。 */
export const WAG_GRANT_PROFILE = 'urn:ietf:params:oauth:grant-profile:wag';

/** トークンエンドポイントの応答。 */
export interface TokenResponse {
  status: number;
  body: Record<string, any>;
}

/** ランチャーが Agent に設定する値。 */
export interface AgentConfig {
  /** 認可サーバーの issuer identifier（WAG の aud）。トークンエンドポイントは、そのメタデータから見つける */
  authorizationServer: { issuer: string };
  /** 呼び出すリソースサーバー（MCP サーバー）。アクセストークンの宛先として resource に指定する */
  resource: string;
  /** WAG で主張するスコープ */
  scope?: string;
}

/** メタデータから見つけた認可サーバー。 */
export interface DiscoveredAuthorizationServer {
  issuer: string;
  tokenEndpoint: string;
  /** メタデータを取った URL */
  metadataUrl: string;
  metadata: Record<string, any>;
}

/**
 * 認可サーバーのメタデータを取る。
 *
 * RFC 8414 のメタデータ（issuer のホストとパスの間に /.well-known/oauth-authorization-server を入れた URL、RFC 8414 §3）を先に試す。
 * 取れなければ、OpenID Connect Discovery のメタデータを試し、最初に取れたものを返す（MCP の Authorization が挙げる順）。
 */
export async function fetchAuthorizationServerMetadata(
  issuer: string,
): Promise<{ url: string; metadata: Record<string, any> }> {
  const { origin, pathname } = new URL(issuer);
  // issuer のパスの末尾の / は、well-known の文字列を入れる前に除く（RFC 8414 §3.1）。
  const path = pathname.replace(/\/$/, '');
  const candidates = [
    `${origin}/.well-known/oauth-authorization-server${path}`,
    `${origin}/.well-known/openid-configuration${path}`,
    ...(path === '' ? [] : [`${origin}${path}/.well-known/openid-configuration`]),
  ];
  for (const url of candidates) {
    const response = await fetch(url);
    if (response.ok) return { url, metadata: await response.json() };
  }
  throw new Error(`No authorization server metadata was found for ${issuer}`);
}

/**
 * 流れの 5：ランチャーに設定された認可サーバーの、メタデータを取って確かめ、トークンエンドポイントを見つける。
 *
 * メタデータの issuer が、取りに行った issuer と同じか（RFC 8414 §3.3）、
 * WAG のプロファイルと jwt-bearer のグラントタイプを載せているか（draft-02 §8）を確かめる。
 */
export async function discoverAuthorizationServer(issuer: string): Promise<DiscoveredAuthorizationServer> {
  const { url, metadata } = await fetchAuthorizationServerMetadata(issuer);
  if (metadata.issuer !== issuer) throw new Error(`The metadata at ${url} names another issuer: ${metadata.issuer}`);
  if (
    !metadata.authorization_grant_profiles_supported?.includes(WAG_GRANT_PROFILE) ||
    !metadata.grant_types_supported?.includes(JWT_BEARER)
  ) {
    throw new Error(`The authorization server ${issuer} does not support Workload Authorization Grants`);
  }
  return { issuer, tokenEndpoint: metadata.token_endpoint, metadataUrl: url, metadata };
}

/**
 * 流れの 7：WAG を jwt-bearer グラントでトークンエンドポイントに出す（draft-02 §5）。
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

/** 流れの 9：アクセストークンを付けて MCP サーバーにつなぎ、ツールを順に呼ぶ。 */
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
  // 流れの 5：認可サーバーのメタデータから、トークンエンドポイントを見つける。
  const authorizationServer = await discoverAuthorizationServer(config.authorizationServer.issuer);

  // 流れの 6：発行関数で、aud を認可サーバーの issuer にした WAG を作る。
  const wag = await agent.issueWag({ audience: authorizationServer.issuer, scope: config.scope });

  // 流れの 7、8：WAG を出し、aud をリソースサーバーにしたアクセストークンを受け取る。
  const token = await exchangeWag(authorizationServer.tokenEndpoint, {
    assertion: wag,
    resource: config.resource,
  });
  if (token.status !== 200) {
    throw new Error(`token endpoint answered ${token.status}: ${JSON.stringify(token.body)}`);
  }

  // 流れの 9：アクセストークンを付けて、リソースサーバーを呼ぶ。
  const [whoami, tickets] = await callMcpTools(config.resource, token.body.access_token, [
    { name: 'whoami' },
    { name: 'list_tickets' },
  ]);
  return { authorizationServer, wag, token, whoami, tickets };
}

/** JWT のヘッダーとクレームを、署名を確かめずに読む（表示のためだけに使う）。 */
export function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, claims] = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
  return { header, claims };
}
