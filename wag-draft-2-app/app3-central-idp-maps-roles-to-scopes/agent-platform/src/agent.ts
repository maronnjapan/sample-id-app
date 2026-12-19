/**
 * Agent のランタイム（アプリ③）。LLM を使わない MCP クライアントである。
 *
 * アプリ②の Agent と同じく、MCP サーバーの 401 から認可サーバーを見つけ、WAG を作ってアクセストークンに引き換える。
 * アプリ②から変えたのは、次の三つである。
 * - 一つの Agent が、MCP サーバーごとに WagMcpClient を作る。アクセストークンは MCP サーバーごとに取る（aud が一つのリソースだけだから）。
 * - 確認した認可サーバーの情報（AuthorizationServerCache）を、同じ Agent の WagMcpClient の間で使い回す。
 *   Y も X と同じ中央 IdP を案内するので、Y では認可サーバーのメタデータを取り直さない。
 * - 403（insufficient_scope）を記録する。scope は認可サーバーの方針で決まるので、作り直しても増えない。再試行はしない。
 *
 * WagMcpClientOptions の wagScope、requestScope、wagToReuse、borrowedToken と sendBatch は、
 * 誤った動きの Agent を、中央 IdP や MCP サーバーが拒否するケース（cases.ts）を動かすためだけにある。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { peekJwt, summarizeJwt, type Actor } from '@wag-sample/trace';
import type { LaunchedAgent } from './launcher.js';
import { agentParty, tracer } from './trace.js';

/** jwt-bearer グラントのグラントタイプ（RFC 7523 §2.1）。WAG はこれで提示する（draft-02 §5）。 */
export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
/** 認可サーバーが WAG に対応していることを示す値（draft-02 §8）。 */
export const WAG_GRANT_PROFILE = 'urn:ietf:params:oauth:grant-profile:wag';

/** トークンエンドポイントの応答。 */
export interface TokenResponse {
  status: number;
  body: Record<string, any>;
}

/**
 * WAG を jwt-bearer グラントでトークンエンドポイントに出す。クライアント認証も client_id も送らない（draft-02 §5）。
 * `fetch` は、送る側として記録される fetch（trace.ts）。
 */
export async function exchangeWag(
  tokenEndpoint: string,
  params: { assertion: string; resource?: string; scope?: string },
  fetch: typeof globalThis.fetch,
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

/** Agent に起きたこと。ケースの結果を確かめるのに使う（cases.ts）。 */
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
  | { type: 'refused'; response: TokenResponse }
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
  /** WAG で主張する scope。省略すると、401 の scope か、保護リソースメタデータの scopes_supported から選ぶ */
  wagScope?: string;
  /** トークンリクエストの scope。省略すると送らない（中央 IdP は、WAG の scope から決める） */
  requestScope?: string;
  /** ほかの MCP サーバーのために作った WAG。最初の交換に、発行関数を呼ばずにこれを出す */
  wagToReuse?: string;
  /** ほかの MCP サーバー向けのアクセストークン。最初から、これを付けて送る */
  borrowedToken?: { value: string; expiresAt: number };
}

/** ツールの呼び出し。 */
export interface ToolCall {
  name: string;
  arguments?: Record<string, unknown>;
}

/** WAG でアクセストークンを取り、MCP サーバーのツールを呼ぶクライアント。 */
export class WagMcpClient {
  readonly events: AgentEvent[] = [];
  private authorizationServer?: AuthorizationServerInfo;
  /** WAG で主張するスコープ。保護リソースメタデータの scopes_supported から選ぶ */
  private scope?: string;
  private token?: { value: string; expiresAt: number };
  /** 最後に出した WAG */
  private wag?: string;
  /** まだ使っていない、ほかの MCP サーバーのために作った WAG */
  private wagToReuse?: string;
  private client?: Client;
  /** この Agent として記録する（メモと、送るリクエスト） */
  private readonly actor: Actor;

  constructor(
    private readonly agent: LaunchedAgent,
    private readonly options: WagMcpClientOptions,
  ) {
    this.actor = tracer.as(agentParty(agent));
    this.token = options.borrowedToken;
    this.wagToReuse = options.wagToReuse;
  }

  /** いま持っているアクセストークン。期限は UNIX 時刻のミリ秒。 */
  get accessToken(): { value: string; expiresAt: number } | undefined {
    return this.token;
  }

  /** 最後に出した WAG。 */
  get lastWag(): string | undefined {
    return this.wag;
  }

  /** ツールを呼び、結果（JSON）を返す。初めて呼ぶときに MCP サーバーにつなぐ。 */
  async callTool(name: string, args?: Record<string, unknown>): Promise<any> {
    try {
      await this.connect();
      this.actor.note(`ツール ${name} を呼ぶ${args === undefined ? '' : `（引数 ${JSON.stringify(args)}）`}`);
      const result = await this.client!.callTool({ name, arguments: args });
      const value = JSON.parse((result.content as { text: string }[])[0].text);
      this.actor.note(`ツール ${name} の結果: ${JSON.stringify(value)}`);
      return value;
    } catch (error) {
      this.actor.note(`ツール ${name} を呼べなかった`);
      throw error;
    }
  }

  /**
   * ツールの呼び出しを配列（JSON-RPC の batch）に入れて、MCP の SDK を通さずに送る。応答のステータスと WWW-Authenticate を返す。
   * MCP の SDK は batch を送らないが、MCP サーバーが、配列の中の呼び出しにも scope の確認をするかを見るために使う。
   */
  async sendBatch(calls: ToolCall[]): Promise<{ status: number; challenge: string | null }> {
    await this.connect();
    this.actor.note(`${calls.map((call) => call.name).join('、')} の tools/call を配列（JSON-RPC の batch）に入れて、MCP の SDK を通さずに送る`);
    const response = await this.fetchWithToken(this.options.resource, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(
        calls.map((call, index) => ({
          jsonrpc: '2.0',
          id: index + 1,
          method: 'tools/call',
          params: { name: call.name, arguments: call.arguments ?? {} },
        })),
      ),
    });
    return { status: response.status, challenge: response.headers.get('www-authenticate') };
  }

  /** まだつないでいなければ、MCP サーバーにつなぐ（initialize）。 */
  private async connect(): Promise<void> {
    if (this.client !== undefined) return;
    const aud = this.token === undefined ? undefined : peekJwt(this.token.value)?.claims.aud;
    this.actor.note(
      `MCP サーバー ${this.options.resource} につなぐ（initialize）。${
        this.token === undefined
          ? 'この MCP サーバー向けのアクセストークンは、まだ持っていない'
          : `アクセストークンは、ほかの MCP サーバー向けのもの（aud ${aud}）を、そのまま付ける`
      }`,
    );
    const client = new Client({ name: 'wag-agent', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(this.options.resource), { fetch: this.fetchWithToken }));
    this.client = client;
  }

  async close(): Promise<void> {
    if (this.client === undefined) return;
    await this.client.close();
    this.actor.note(`MCP サーバー ${this.options.resource} との接続を閉じた`);
  }

  /** MCP の SDK が送る HTTP リクエストを、すべてここに通す。 */
  private fetchWithToken = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    // 期限の前に作り直す。間に合えば 401 は出ない。
    const renewBefore = this.options.renewBeforeExpirySeconds * 1000;
    if (renewBefore > 0 && this.token !== undefined && this.token.expiresAt - Date.now() < renewBefore) {
      this.actor.note(
        `アクセストークンの残りが ${((this.token.expiresAt - Date.now()) / 1000).toFixed(1)} 秒で、${this.options.renewBeforeExpirySeconds} 秒を切っている。送る前に作り直す`,
      );
      await this.renew('before-expiry');
      this.actor.note('作り直したアクセストークンを付けて、リクエストを送る');
    }

    const response = await this.send(url, init);
    if (response.status === 403) {
      this.actor.note(
        `403 を受けた（WWW-Authenticate: ${response.headers.get('www-authenticate')}）。scope は認可サーバーの方針で決まるので、作り直しても増えない。再試行しない`,
      );
      this.record({ type: 'forbidden', challenge: parseBearerChallenge(response.headers.get('www-authenticate')) });
    }
    if (response.status !== 401) return response;

    // 流れの 1：リソースサーバーが 401 を返した。
    const challenge = parseBearerChallenge(response.headers.get('www-authenticate'));
    this.actor.note(`401 を受けた（WWW-Authenticate: ${response.headers.get('www-authenticate')}）`);
    this.record({ type: 'unauthorized', challenge });
    // 初回だけ、保護リソースメタデータから認可サーバーを見つける。2 回目からは、前回確認した認可サーバーを使う。
    if (this.authorizationServer === undefined) await this.discover(challenge);
    else this.actor.note(`認可サーバーは、前に確かめた ${this.authorizationServer.issuer} を使う（見つけ直さない）`);
    // WAG を作って交換し、1 回だけ再試行する。また 401 なら、そのまま SDK に返す。
    await this.renew('after-401');
    this.actor.note('同じリクエストを、新しいアクセストークンで 1 回だけ送り直す');
    const retried = await this.send(url, init);
    this.actor.note(`送り直した結果: ${retried.status}`);
    this.record({ type: 'retried', status: retried.status });
    return retried;
  };

  /** アクセストークンがあれば付けて、リクエストを送る。 */
  private send(url: string | URL, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    if (this.token !== undefined) headers.set('authorization', `Bearer ${this.token.value}`);
    return this.actor.fetch(url, { ...init, headers });
  }

  /** 保護リソースメタデータ（RFC 9728）から認可サーバーを見つけ、信頼できて、WAG に対応しているかを確かめる。 */
  private async discover(challenge: Record<string, string>): Promise<void> {
    // 保護リソースメタデータの URL は、401 の resource_metadata にある。なければ、リソースの URL から組み立てる（RFC 9728 §3.1）。
    const { origin, pathname } = new URL(this.options.resource);
    const resourceMetadata = challenge.resource_metadata ?? `${origin}/.well-known/oauth-protected-resource${pathname}`;
    this.actor.note(
      `保護リソースメタデータを取りに行く（${challenge.resource_metadata === undefined ? 'リソースの URL から組み立てた URL' : '401 の resource_metadata が案内した URL'}）`,
    );
    const prm = await (await this.actor.fetch(resourceMetadata)).json();
    // メタデータの resource は、呼んだリソースと同じでなければならない（RFC 9728 §3.3）。
    if (prm.resource !== this.options.resource) {
      throw new Error(`The protected resource metadata is for ${prm.resource}, not ${this.options.resource}`);
    }

    // 信頼できる認可サーバーか。ランチャーに設定した認可サーバーでなければ、メタデータも取りに行かない。
    const issuer: string | undefined = prm.authorization_servers?.[0];
    if (issuer === undefined || !this.options.trustedAuthorizationServers.includes(issuer)) {
      throw new Error(`The platform does not trust the authorization server ${issuer}`);
    }
    // WAG で主張するスコープは、401 の scope、なければ保護リソースメタデータの scopes_supported から選ぶ（設定した値があれば、それにする）。
    // 認可サーバーは、このうち許可した分だけを発行する（draft-02 §5.1）。
    this.scope = this.options.wagScope ?? challenge.scope ?? prm.scopes_supported?.join(' ');
    const from =
      this.options.wagScope !== undefined
        ? '設定した値'
        : challenge.scope === undefined
          ? '保護リソースメタデータの scopes_supported から'
          : '401 の scope から';
    this.actor.note(
      `保護リソースメタデータの resource は呼んだ MCP サーバーと同じ。案内された認可サーバー ${issuer} は、ランチャーに設定したものなので信頼してよい。WAG で主張する scope は ${this.scope}（${from}）`,
    );

    // 同じ Agent が、ほかの MCP サーバーのために確認した認可サーバーなら、その情報を使う。
    const known = this.options.authorizationServers.get(issuer);
    if (known !== undefined) {
      this.authorizationServer = known;
      this.actor.note(
        `認可サーバー ${issuer} は、ほかの MCP サーバーのために確かめ済み。メタデータを取り直さず、トークンエンドポイント ${known.tokenEndpoint} を使う`,
      );
      this.record({ type: 'reused', resourceMetadata, authorizationServer: issuer });
      return;
    }

    // 認可サーバーのメタデータを取り、issuer が一致し（RFC 8414 §3.3）、WAG に対応しているか（draft-02 §8）を確かめる。
    this.actor.note(`認可サーバー ${issuer} のメタデータを取りに行く`);
    const { url: metadataUrl, metadata } = await fetchAuthorizationServerMetadata(issuer, this.actor.fetch);
    if (metadata.issuer !== issuer) throw new Error(`The metadata of ${issuer} names another issuer: ${metadata.issuer}`);
    const profiles: string[] = metadata.authorization_grant_profiles_supported ?? [];
    const grantTypes: string[] = metadata.grant_types_supported ?? [];
    if (!profiles.includes(WAG_GRANT_PROFILE) || !grantTypes.includes(JWT_BEARER)) {
      throw new Error(`The authorization server ${issuer} does not support Workload Authorization Grants`);
    }

    this.authorizationServer = { issuer, tokenEndpoint: metadata.token_endpoint };
    this.options.authorizationServers.set(issuer, this.authorizationServer);
    this.actor.note(
      `メタデータを確かめた: issuer が同じで、WAG のプロファイルと jwt-bearer グラントに対応している。トークンエンドポイントは ${metadata.token_endpoint}。この Agent のほかの MCP サーバーでも使えるよう覚えておく`,
    );
    this.record({
      type: 'discovered',
      resourceMetadata,
      authorizationServer: issuer,
      metadataUrl,
      grantTypesSupported: grantTypes,
      authorizationGrantProfilesSupported: profiles,
    });
  }

  /** 発行関数で WAG を作り、アクセストークンに引き換える。断られたら、例外を投げる。 */
  private async renew(reason: 'after-401' | 'before-expiry'): Promise<void> {
    const authorizationServer = this.authorizationServer;
    if (authorizationServer === undefined) throw new Error('No authorization server has been discovered yet');
    const why = reason === 'before-expiry' ? 'アクセストークンの期限が近いので' : '401 を受けたので';
    let wag: string;
    if (this.wagToReuse !== undefined) {
      wag = this.wagToReuse;
      this.wagToReuse = undefined;
      this.actor.note(`${why}、発行関数を呼ばず、ほかの MCP サーバーのために作った WAG を、もう一度出す`);
    } else {
      // aud を、見つけた認可サーバーの issuer にした WAG を作る。
      this.actor.note(`${why}、発行関数で新しい WAG を作る（aud は ${authorizationServer.issuer}、scope は ${this.scope}）`);
      wag = await this.agent.issueWag({ audience: authorizationServer.issuer, scope: this.scope });
    }
    this.wag = wag;
    // resource にリソースサーバーを指定して交換する。
    const scope = this.options.requestScope;
    this.actor.note(
      `WAG を jwt-bearer グラントでトークンエンドポイントに出す（resource は ${this.options.resource}${scope === undefined ? '' : `、scope は ${scope}`}）`,
    );
    const response = await exchangeWag(
      authorizationServer.tokenEndpoint,
      { assertion: wag, resource: this.options.resource, scope },
      this.actor.fetch,
    );
    if (response.status !== 200) {
      this.actor.note(`トークンエンドポイントが ${response.status} ${response.body.error ?? ''} で断ったので、アクセストークンを取れない`);
      this.record({ type: 'refused', response });
      throw new Error(`token endpoint answered ${response.status}: ${JSON.stringify(response.body)}`);
    }
    this.token = {
      value: response.body.access_token,
      // 期限は、受け取った時刻に expires_in を足して、ミリ秒で覚える。
      expiresAt: Date.now() + response.body.expires_in * 1000,
    };
    const accessToken = peekJwt(response.body.access_token);
    this.actor.note(
      `アクセストークンを受け取った: expires_in ${response.body.expires_in} 秒${accessToken === undefined ? '' : `、${summarizeJwt(accessToken, ['aud', 'scope'])}`}、refresh_token は${'refresh_token' in response.body ? 'ある' : 'ない'}`,
    );
    this.record({
      type: 'renewed',
      reason,
      jti: String(decodeJwt(wag).claims.jti),
      expiresIn: response.body.expires_in,
      scope: response.body.scope,
    });
  }

  /** ケースの結果を確かめるために、起きたことを覚える。 */
  private record(event: AgentEvent): void {
    this.events.push(event);
  }
}

/** JWT のヘッダーとクレームを、署名を確かめずに読む（表示のためだけに使う）。 */
export function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, claims] = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
  return { header, claims };
}
