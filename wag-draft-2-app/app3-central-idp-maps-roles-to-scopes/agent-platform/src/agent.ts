/**
 * Agent のランタイム（アプリ③）。LLM を使わない MCP クライアントである。
 *
 * アプリ②の Agent と同じく、MCP サーバーの 401 から認可サーバーを見つけ、WAG を作ってアクセストークンに引き換える。
 * アプリ②から変えたのは、次の三つである。
 * - 一つの Agent が、MCP サーバーごとに WagMcpClient を作る。アクセストークンは MCP サーバーごとに取る（aud が一つのリソースだけだから）。
 * - 確認した認可サーバーの情報（AuthorizationServerCache）を、同じ Agent の WagMcpClient の間で使い回す。
 *   Y も X と同じ中央 IdP を案内するので、Y では認可サーバーのメタデータを取り直さない。
 * - 403（insufficient_scope）を記録する。scope は認可サーバーの方針で決まるので、作り直しても増えない。再試行はしない。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { LaunchedAgent } from './launcher.js';

/** jwt-bearer グラントのグラントタイプ（RFC 7523 §2.1）。WAG はこれで提示する（draft-02 §5）。 */
export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
/** 認可サーバーが WAG に対応していることを示す値（draft-02 §8）。 */
export const WAG_GRANT_PROFILE = 'urn:ietf:params:oauth:grant-profile:wag';

/** トークンエンドポイントの応答。 */
export interface TokenResponse {
  status: number;
  body: Record<string, any>;
}

/** WAG を jwt-bearer グラントでトークンエンドポイントに出す。クライアント認証も client_id も送らない（draft-02 §5）。 */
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

/** WWW-Authenticate の Bearer チャレンジのパラメータを読む（RFC 6750 §3、RFC 9728 §5.1）。 */
export function parseBearerChallenge(header: string | null): Record<string, string> {
  const params: Record<string, string> = {};
  if (header === null || !/^Bearer\b/i.test(header)) return params;
  for (const [, key, value] of header.matchAll(/([A-Za-z_]+)="([^"]*)"/g)) params[key] = value;
  return params;
}

/**
 * 認可サーバーのメタデータを取る。
 *
 * MCP の Authorization が挙げる順に、RFC 8414 のメタデータ（issuer のホストとパスの間に /.well-known/oauth-authorization-server を入れた URL、RFC 8414 §3）、
 * OpenID Connect Discovery のメタデータを試し、最初に取れたものを返す。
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

/** Agent に起きたこと。表示と、「確かめること」に使う。 */
export type AgentEvent =
  | { type: 'unauthorized'; challenge: Record<string, string> }
  | {
      type: 'discovered';
      resourceMetadata: string;
      authorizationServer: string;
      metadataUrl: string;
      grantTypesSupported: string[];
      authorizationGrantProfilesSupported: string[];
    }
  | { type: 'reused'; resourceMetadata: string; authorizationServer: string }
  | { type: 'renewed'; reason: 'after-401' | 'before-expiry'; jti: string; expiresIn: number; scope?: string }
  | { type: 'retried'; status: number }
  | { type: 'forbidden'; challenge: Record<string, string> };

/** 認可サーバーについて、前回確認した値。 */
interface AuthorizationServerInfo {
  issuer: string;
  tokenEndpoint: string;
}

/** 確認した認可サーバーの情報。キーは issuer identifier。一つの Agent の WagMcpClient の間で使い回す。 */
export type AuthorizationServerCache = Map<string, AuthorizationServerInfo>;

export interface WagMcpClientOptions {
  /** 呼び出す MCP サーバーの URL。Agent が最初に知っているのは、これだけである */
  resource: string;
  /** WAG を出してよい認可サーバー。ランチャーに設定した値（アプリ①の流れの 2） */
  trustedAuthorizationServers: readonly string[];
  /** アクセストークンの残りがこの秒数を切ったら、呼び出しの前に作り直す。0 なら作り直さず、401 を待つ */
  renewBeforeExpirySeconds: number;
  /** 確認した認可サーバーの情報。同じ Agent のほかの WagMcpClient と共有する */
  authorizationServers: AuthorizationServerCache;
}

/** WAG でアクセストークンを取り、MCP サーバーのツールを呼ぶクライアント。 */
export class WagMcpClient {
  readonly events: AgentEvent[] = [];
  private authorizationServer?: AuthorizationServerInfo;
  /** WAG で主張するスコープ。保護リソースメタデータの scopes_supported から選ぶ */
  private scope?: string;
  private token?: { value: string; expiresAt: number };
  private client?: Client;

  constructor(
    private readonly agent: LaunchedAgent,
    private readonly options: WagMcpClientOptions,
  ) {}

  /** いま持っているアクセストークンの期限（UNIX 時刻のミリ秒）。 */
  get tokenExpiresAt(): number | undefined {
    return this.token?.expiresAt;
  }

  /** ツールを呼び、結果（JSON）を返す。初めて呼ぶときに MCP サーバーにつなぐ。 */
  async callTool(name: string, args?: Record<string, unknown>): Promise<any> {
    if (this.client === undefined) {
      const client = new Client({ name: 'wag-agent', version: '1.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(this.options.resource), { fetch: this.fetchWithToken }));
      this.client = client;
    }
    const result = await this.client.callTool({ name, arguments: args });
    return JSON.parse((result.content as { text: string }[])[0].text);
  }

  async close(): Promise<void> {
    await this.client?.close();
  }

  /** MCP の SDK が送る HTTP リクエストを、すべてここに通す。 */
  private fetchWithToken = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    // 期限の前に作り直す。間に合えば 401 は出ない。
    const renewBefore = this.options.renewBeforeExpirySeconds * 1000;
    if (renewBefore > 0 && this.token !== undefined && this.token.expiresAt - Date.now() < renewBefore) {
      await this.renew('before-expiry');
    }

    const response = await this.send(url, init);
    if (response.status === 403) {
      this.record({ type: 'forbidden', challenge: parseBearerChallenge(response.headers.get('www-authenticate')) });
    }
    if (response.status !== 401) return response;

    // 流れの 1：リソースサーバーが 401 を返した。
    const challenge = parseBearerChallenge(response.headers.get('www-authenticate'));
    this.record({ type: 'unauthorized', challenge });
    // 初回だけ、保護リソースメタデータから認可サーバーを見つける。2 回目からは、前回確認した認可サーバーを使う。
    if (this.authorizationServer === undefined) await this.discover(challenge);
    // WAG を作って交換し、1 回だけ再試行する。また 401 なら、そのまま SDK に返す。
    await this.renew('after-401');
    const retried = await this.send(url, init);
    this.record({ type: 'retried', status: retried.status });
    return retried;
  };

  /** アクセストークンがあれば付けて、リクエストを送る。 */
  private send(url: string | URL, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    if (this.token !== undefined) headers.set('authorization', `Bearer ${this.token.value}`);
    return fetch(url, { ...init, headers });
  }

  /** 保護リソースメタデータ（RFC 9728）から認可サーバーを見つけ、信頼できて、WAG に対応しているかを確かめる。 */
  private async discover(challenge: Record<string, string>): Promise<void> {
    // 保護リソースメタデータの URL は、401 の resource_metadata にある。なければ、リソースの URL から組み立てる（RFC 9728 §3.1）。
    const { origin, pathname } = new URL(this.options.resource);
    const resourceMetadata = challenge.resource_metadata ?? `${origin}/.well-known/oauth-protected-resource${pathname}`;
    const prm = await (await fetch(resourceMetadata)).json();
    // メタデータの resource は、呼んだリソースと同じでなければならない（RFC 9728 §3.3）。
    if (prm.resource !== this.options.resource) {
      throw new Error(`The protected resource metadata is for ${prm.resource}, not ${this.options.resource}`);
    }

    // 信頼できる認可サーバーか。ランチャーに設定した認可サーバーでなければ、メタデータも取りに行かない。
    const issuer: string | undefined = prm.authorization_servers?.[0];
    if (issuer === undefined || !this.options.trustedAuthorizationServers.includes(issuer)) {
      throw new Error(`The platform does not trust the authorization server ${issuer}`);
    }
    // WAG で主張するスコープは、401 の scope、なければ保護リソースメタデータの scopes_supported から選ぶ。
    // 認可サーバーは、このうち許可した分だけを発行する（draft-02 §5.1）。
    this.scope = challenge.scope ?? prm.scopes_supported?.join(' ');

    // 同じ Agent が、ほかの MCP サーバーのために確認した認可サーバーなら、その情報を使う。
    const known = this.options.authorizationServers.get(issuer);
    if (known !== undefined) {
      this.authorizationServer = known;
      this.record({ type: 'reused', resourceMetadata, authorizationServer: issuer });
      return;
    }

    // 認可サーバーのメタデータを取り、issuer が一致し（RFC 8414 §3.3）、WAG に対応しているか（draft-02 §8）を確かめる。
    const { url: metadataUrl, metadata } = await fetchAuthorizationServerMetadata(issuer);
    if (metadata.issuer !== issuer) throw new Error(`The metadata of ${issuer} names another issuer: ${metadata.issuer}`);
    const profiles: string[] = metadata.authorization_grant_profiles_supported ?? [];
    const grantTypes: string[] = metadata.grant_types_supported ?? [];
    if (!profiles.includes(WAG_GRANT_PROFILE) || !grantTypes.includes(JWT_BEARER)) {
      throw new Error(`The authorization server ${issuer} does not support Workload Authorization Grants`);
    }

    this.authorizationServer = { issuer, tokenEndpoint: metadata.token_endpoint };
    this.options.authorizationServers.set(issuer, this.authorizationServer);
    this.record({
      type: 'discovered',
      resourceMetadata,
      authorizationServer: issuer,
      metadataUrl,
      grantTypesSupported: grantTypes,
      authorizationGrantProfilesSupported: profiles,
    });
  }

  /** 発行関数で WAG を作り、アクセストークンに引き換える。 */
  private async renew(reason: 'after-401' | 'before-expiry'): Promise<void> {
    const authorizationServer = this.authorizationServer;
    if (authorizationServer === undefined) throw new Error('No authorization server has been discovered yet');
    // aud を、見つけた認可サーバーの issuer にした WAG を作る。
    const wag = await this.agent.issueWag({ audience: authorizationServer.issuer, scope: this.scope });
    // resource にリソースサーバーを指定して交換する。
    const response = await exchangeWag(authorizationServer.tokenEndpoint, { assertion: wag, resource: this.options.resource });
    if (response.status !== 200) {
      throw new Error(`token endpoint answered ${response.status}: ${JSON.stringify(response.body)}`);
    }
    this.token = {
      value: response.body.access_token,
      // 期限は、受け取った時刻に expires_in を足して、ミリ秒で覚える。
      expiresAt: Date.now() + response.body.expires_in * 1000,
    };
    this.record({
      type: 'renewed',
      reason,
      jti: String(decodeJwt(wag).claims.jti),
      expiresIn: response.body.expires_in,
      scope: response.body.scope,
    });
  }

  private record(event: AgentEvent): void {
    this.events.push(event);
    console.log(`[Agent ${this.agent.nickname}] ${describe(event)}`);
  }
}

/** 起きたことを、一行の文にする。 */
function describe(event: AgentEvent): string {
  switch (event.type) {
    case 'unauthorized':
      return `401 を受け取った（${Object.entries(event.challenge).map(([key, value]) => `${key}="${value}"`).join(', ')}）`;
    case 'discovered':
      return (
        `保護リソースメタデータ ${event.resourceMetadata} から認可サーバー ${event.authorizationServer} を見つけ、` +
        `メタデータ ${event.metadataUrl} で WAG への対応を確かめた`
      );
    case 'reused':
      return `保護リソースメタデータ ${event.resourceMetadata} が案内する認可サーバー ${event.authorizationServer} は確認済みなので、その情報を使う`;
    case 'renewed':
      return `${event.reason === 'after-401' ? '401 を受けて' : '期限の前に'}、WAG（jti=${event.jti}）を作って交換した（expires_in=${event.expiresIn}, scope=${event.scope}）`;
    case 'retried':
      return `1 回だけ再試行した → ${event.status}`;
    case 'forbidden':
      return `403 を受け取った（${Object.entries(event.challenge).map(([key, value]) => `${key}="${value}"`).join(', ')}）`;
  }
}

/** JWT のヘッダーとクレームを、署名を確かめずに読む（表示のためだけに使う）。 */
export function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, claims] = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
  return { header, claims };
}
