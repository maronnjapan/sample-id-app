/**
 * Agent のランタイム。LLM を使わない MCP クライアントで、決まった順にツールを呼ぶ。
 *
 * ランチャーから受け取るのは、自分の sub と WAG の発行関数だけである。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { peekJwt, summarizeJwt, type Actor } from '@wag-sample/trace';
import type { LaunchedAgent } from './launcher.js';
import { agentParty, tracer } from './trace.js';

/** jwt-bearer グラントのグラントタイプ（RFC 7523 §2.1）。WAG はこれで提示する（draft-02 §5）。 */
export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
/** WAG のグラントプロファイル。WAG に対応する認可サーバーは、メタデータに載せる（draft-02 §8）。 */
export const WAG_GRANT_PROFILE = 'urn:ietf:params:oauth:grant-profile:wag';

/** トークンエンドポイントの応答。 */
export interface TokenResponse {
  status: number;
  body: Record<string, any>;
}

/**
 * ランチャーが Agent に設定する値。
 *
 * audience、clientId、reuseWag は、誤った動きの Agent を、認可サーバーが拒否するケース（cases.ts）を動かすためだけにある。
 */
export interface AgentConfig {
  /** 認可サーバーの issuer identifier（WAG の aud）。トークンエンドポイントは、そのメタデータから見つける */
  authorizationServer: { issuer: string };
  /** 呼び出すリソースサーバー（MCP サーバー）。アクセストークンの宛先として resource に指定する */
  resource: string;
  /** WAG で主張するスコープ */
  scope?: string;
  /** WAG の aud。省略すると、認可サーバーの issuer（§5.1）。ほかの値にすると、別の認可サーバー宛ての WAG を出すことになる */
  audience?: string;
  /** トークンリクエストに付ける client_id。仕様は求めず（§5）、付けても意味を持たない */
  clientId?: string;
  /** 前の仕事で出した WAG を、もう一度出す（発行関数を呼ばない） */
  reuseWag?: boolean;
}

/** Agent が一度の仕事でしたこと。 */
export interface AgentRun {
  authorizationServer: DiscoveredAuthorizationServer;
  wag: string;
  token: TokenResponse;
  /** 呼んだツールの結果。アクセストークンを受け取れなければ、ツールは呼ばないので、ない */
  tools?: { whoami: unknown; tickets: unknown };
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
 * `fetch` は、送る側として記録される fetch（trace.ts）。
 */
export async function fetchAuthorizationServerMetadata(
  issuer: string,
  fetch: typeof globalThis.fetch,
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
 * `actor` は、取りに行く側（Agent）。
 */
export async function discoverAuthorizationServer(issuer: string, actor: Actor): Promise<DiscoveredAuthorizationServer> {
  actor.note(`認可サーバー ${issuer} のメタデータを取りに行く`);
  const { url, metadata } = await fetchAuthorizationServerMetadata(issuer, actor.fetch);
  if (metadata.issuer !== issuer) throw new Error(`The metadata at ${url} names another issuer: ${metadata.issuer}`);
  if (
    !metadata.authorization_grant_profiles_supported?.includes(WAG_GRANT_PROFILE) ||
    !metadata.grant_types_supported?.includes(JWT_BEARER)
  ) {
    throw new Error(`The authorization server ${issuer} does not support Workload Authorization Grants`);
  }
  actor.note(
    `メタデータを確かめた: issuer が同じで、WAG のプロファイルと jwt-bearer グラントに対応している。トークンエンドポイントは ${metadata.token_endpoint}`,
  );
  return { issuer, tokenEndpoint: metadata.token_endpoint, metadataUrl: url, metadata };
}

/**
 * 流れの 7：WAG を jwt-bearer グラントでトークンエンドポイントに出す（draft-02 §5）。
 *
 * クライアント認証はしない。送るのは grant_type、assertion、resource（と scope）だけで、client_id は、設定したとき（AgentConfig）だけ付ける。
 */
export async function exchangeWag(
  tokenEndpoint: string,
  params: { assertion: string; resource?: string; scope?: string; clientId?: string },
  fetch: typeof globalThis.fetch,
): Promise<TokenResponse> {
  const form = new URLSearchParams({ grant_type: JWT_BEARER, assertion: params.assertion });
  if (params.resource !== undefined) form.set('resource', params.resource);
  if (params.scope !== undefined) form.set('scope', params.scope);
  if (params.clientId !== undefined) form.set('client_id', params.clientId);
  const response = await fetch(tokenEndpoint, { method: 'POST', body: form });
  return { status: response.status, body: await response.json() };
}

/** 流れの 9：アクセストークンを付けて MCP サーバーにつなぎ、ツールを順に呼ぶ。 */
export async function callMcpTools(
  resource: string,
  accessToken: string,
  calls: { name: string; arguments?: Record<string, unknown> }[],
  actor: Actor,
): Promise<unknown[]> {
  actor.note(`MCP サーバー ${resource} につなぐ（initialize）。どのリクエストにも、アクセストークンを Authorization: Bearer で付ける`);
  const client = new Client({ name: 'wag-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: actor.fetch,
    }),
  );
  try {
    const results: unknown[] = [];
    for (const call of calls) {
      actor.note(`ツール ${call.name} を呼ぶ`);
      const result = await client.callTool(call);
      const value = JSON.parse((result.content as { text: string }[])[0].text);
      actor.note(`ツール ${call.name} の結果: ${JSON.stringify(value)}`);
      results.push(value);
    }
    return results;
  } finally {
    await client.close();
    actor.note('MCP サーバーとの接続を閉じた');
  }
}

/**
 * Agent の仕事を一度する。WAG を作り、アクセストークンに引き換え、MCP サーバーのツールを呼ぶ。
 *
 * トークンエンドポイントが断ったら、そこで止まり、その応答を返す。
 * `previous` は、同じ Agent の前の仕事。見つけた認可サーバーを使い回す。
 */
export async function runAgent(agent: LaunchedAgent, config: AgentConfig, previous?: AgentRun): Promise<AgentRun> {
  // この Agent として記録する（メモと、送るリクエスト）。
  const actor = tracer.as(agentParty(agent));

  // 流れの 5：認可サーバーのメタデータから、トークンエンドポイントを見つける。
  let authorizationServer: DiscoveredAuthorizationServer;
  if (previous === undefined) {
    authorizationServer = await discoverAuthorizationServer(config.authorizationServer.issuer, actor);
  } else {
    actor.note('次の仕事を始める。認可サーバーは、前の仕事で見つけたものを使う');
    authorizationServer = previous.authorizationServer;
  }

  // 流れの 6：発行関数で、aud を認可サーバーの issuer にした WAG を作る。
  let wag: string;
  if (config.reuseWag && previous !== undefined) {
    actor.note('発行関数を呼ばず、前の仕事で出した WAG を、もう一度使う');
    wag = previous.wag;
  } else {
    const audience = config.audience ?? authorizationServer.issuer;
    const scope = config.scope === undefined ? '' : `、scope は ${config.scope}`;
    actor.note(`発行関数で WAG を作る（aud は${audience === authorizationServer.issuer ? '認可サーバーの issuer' : `別の認可サーバーの ${audience}`}${scope}）`);
    wag = await agent.issueWag({ audience, scope: config.scope });
  }

  // 流れの 7、8：WAG を出し、aud をリソースサーバーにしたアクセストークンを受け取る。
  const clientId = config.clientId === undefined ? 'client_id もクライアント認証も送らない' : `client_id=${config.clientId} を付ける（クライアント認証はしない）`;
  actor.note(`WAG を jwt-bearer グラントでトークンエンドポイントに出す（resource は ${config.resource}）。${clientId}`);
  const token = await exchangeWag(
    authorizationServer.tokenEndpoint,
    { assertion: wag, resource: config.resource, clientId: config.clientId },
    actor.fetch,
  );
  if (token.status !== 200) {
    actor.note(`トークンエンドポイントが ${token.status} ${token.body.error ?? ''} で断ったので、MCP サーバーは呼ばない`);
    return { authorizationServer, wag, token };
  }
  actor.note(describeTokenResponse(token.body));

  // 流れの 9：アクセストークンを付けて、リソースサーバーを呼ぶ。
  const [whoami, tickets] = await callMcpTools(
    config.resource,
    token.body.access_token,
    [{ name: 'whoami' }, { name: 'list_tickets' }],
    actor,
  );
  return { authorizationServer, wag, token, tools: { whoami, tickets } };
}

/** トークンエンドポイントの応答を、何を受け取ったかの説明にする（記録のため）。 */
function describeTokenResponse(body: Record<string, any>): string {
  const accessToken = peekJwt(body.access_token);
  return [
    `アクセストークンを受け取った: ${body.token_type}、expires_in ${body.expires_in} 秒`,
    accessToken === undefined ? undefined : summarizeJwt(accessToken, ['aud', 'scope', 'sub']),
    `refresh_token は${'refresh_token' in body ? 'ある' : 'ない'}`,
  ]
    .filter((part) => part !== undefined)
    .join('、');
}

/** JWT のヘッダーとクレームを、署名を確かめずに読む（表示のためだけに使う）。 */
export function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, claims] = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
  return { header, claims };
}
