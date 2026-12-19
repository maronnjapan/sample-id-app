/**
 * 動きの記録。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * どのプロセスも、受けた HTTP リクエストと応答、処理の途中で書き留めたこと（メモ）を、
 * traces/<アプリ>/<プロセス>.jsonl に 1 行ずつ記録し、同じことを要点だけ端末にも出す。
 * Agent Platform は、終わる前にそれらを時刻順に並べ、ブラウザで一歩ずつ見られるシーケンス図（traces/<アプリ>.html）にまとめる（viewer.ts）。
 * まとめた HTML は、npm run trace で起動するサーバーからも見られる（server.ts）。
 *
 * どのロールから来たリクエストかは、送る側が x-trace-from ヘッダーで名乗る。
 * x-trace- で始まるヘッダーは記録のためだけのもので、ロールの処理はどれも読まず、記録にも残さない。
 * 時刻は process.hrtime（単調増加の時計）で取る。同じマシンのプロセスは同じ時計を読むので、プロセスをまたいで並べられる。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MiddlewareHandler } from 'hono';

export { writeViewer, type Lane, type ViewerCase } from './viewer.js';

/** 記録に出てくる参加者。 */
export interface Party {
  /** シーケンス図の列。ロールごとに決める（例: agent、as）。同じロールの参加者は、同じ列に並ぶ */
  lane: string;
  /** 表示名（例: Agent「Ticket triage」）。省略すると、列の名前で表示する */
  name?: string;
}

/** コードの場所。ワークスペース（wag-draft-2-app/）からの相対パスと行。 */
export interface Where {
  file: string;
  line: number;
  fn?: string;
}

interface Stamp {
  /** プロセス名と通し番号 */
  id: string;
  process: string;
  /** 単調増加の時計（ミリ秒）。プロセスをまたいで比べられる */
  t: number;
  /** 壁時計の時刻（ISO 8601） */
  at: string;
}

type Headers2 = [string, string][];

/** 記録の 1 行。 */
export type TraceEvent = Stamp &
  (
    | { kind: 'process' }
    | {
        kind: 'note';
        by: Party;
        text: string;
        /** リクエストを処理している間（または関数の呼び出しの中）のメモなら、そのリクエスト（呼び出し）の id */
        exchange?: string;
        /** 起動時の設定のメモ */
        startup?: boolean;
        where?: Where;
        detail?: unknown;
      }
    | {
        kind: 'request';
        from: Party;
        to: Party;
        method: string;
        url: string;
        headers: Headers2;
        body?: string;
        /** 図に出す短い説明（例: POST /mcp（tools/call whoami）） */
        label: string;
        /** JSON-RPC のメソッド（MCP） */
        rpc?: string;
        /** 送った側が、別のリクエストを処理している途中で送ったなら、そのリクエストの id */
        parent?: string;
        /** 送った側のコードの場所 */
        where?: Where;
      }
    | {
        kind: 'response';
        request: string;
        from: Party;
        to: Party;
        status: number;
        headers: Headers2;
        body?: string;
        label: string;
        description?: string;
      }
    | { kind: 'call'; from: Party; to: Party; label: string; args?: unknown; parent?: string; where?: Where }
    | { kind: 'return'; call: string; from: Party; to: Party; label: string; value?: unknown; error?: string }
    | { kind: 'chapter'; title: string; lines?: string[] }
    | { kind: 'verdict'; ok: boolean; detail: string }
  );

type NewEvent = TraceEvent extends infer E ? (E extends unknown ? Omit<E, keyof Stamp> : never) : never;

/** 一つのロールとして記録するための道具。 */
export interface Actor {
  party: Party;
  /** このロールがしたこと、確かめたことを書き留める。`detail` は、ブラウザの詳細の欄にだけ出す */
  note(text: string, detail?: unknown): void;
  /** 起動したときの設定を書き留める。Agent Platform より前に起動したサーバーのものも、図の最初に出る */
  startup(text: string, detail?: unknown): void;
  /** このロールとして送る fetch。x-trace-from ヘッダーで名乗る */
  fetch: typeof fetch;
}

export interface Tracer {
  /** このプロセスが記録を始めた時刻（単調増加の時計、ミリ秒） */
  startedAt: number;
  /** 今の時刻（単調増加の時計、ミリ秒）。一つのプロセスでいくつも動かすとき、それぞれの始まりを writeViewer の since に渡す */
  now(): number;
  as(party: Party): Actor;
  /** 受けたリクエストと応答を記録する Hono のミドルウェア。処理の間のメモは、このリクエストに結び付ける */
  middleware(to: Party): MiddlewareHandler;
  /** 同じプロセスの中の関数の呼び出しを、矢印として記録する（例: Agent が WAG の発行関数を呼ぶ） */
  call<T>(
    from: Party,
    to: Party,
    label: string,
    run: () => Promise<T>,
    options?: { args?: unknown; describe?: (value: T) => string },
  ): Promise<T>;
  /** 区切り（例: ケース「typ 違い」）。端末に見出しとして出す。`lines` は見出しの下に出す */
  chapter(title: string, ...lines: string[]): void;
  /** 動かした結果（期待どおりか）。図の最後の行になる */
  verdict(ok: boolean, detail: string): void;
  /**
   * このプロセスが送るリクエストのすべてに、`from` として名乗らせる（globalThis.fetch を包む）。
   * 生成コードやライブラリ（jose）が送る、鍵の取得のリクエストも、誰が送ったかが分かるようになる。
   */
  identifyOutgoingRequests(from: Party): void;
}

const FROM_HEADER = 'x-trace-from';
const WHERE_HEADER = 'x-trace-where';
const PARENT_HEADER = 'x-trace-parent';

/** ワークスペースのルート（wag-draft-2-app/）。コードの場所は、ここからの相対パスにする。 */
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TRACE_SOURCE = fileURLToPath(new URL('./', import.meta.url));

/** いま処理しているリクエスト（または関数の呼び出し）。メモをそれに結び付ける。 */
interface Scope {
  id: string;
  party: Party;
  /** 端末に出す、リクエストの見出し（例: POST /token（Agent「…」から）） */
  heading?: string;
  printed: boolean;
}

export function createTracer(options: {
  /** プロセス名（例: authorization-server） */
  process: string;
  /** 記録するファイル。起動のたびに空にする */
  file: string;
  /** 端末に出す行の先頭に、参加者の名前を付ける。一つのプロセスに、いくつものロールがあるときに使う */
  prefixNames?: boolean;
}): Tracer {
  const { file } = options;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  const scopes = new AsyncLocalStorage<Scope>();
  let sequence = 0;
  /** 端末に最後に出した行が、どのリクエストのものか */
  let lastScope: string | undefined;

  const now = () => Number(process.hrtime.bigint()) / 1e6;

  function record(event: NewEvent): TraceEvent {
    const stamped = {
      id: `${options.process}:${++sequence}`,
      process: options.process,
      t: now(),
      at: new Date().toISOString(),
      ...event,
    } as TraceEvent;
    appendFileSync(file, `${JSON.stringify(stamped)}\n`);
    return stamped;
  }

  function print(text: string, scope?: string): void {
    console.log(shorten(text));
    lastScope = scope;
  }

  function prefixed(party: Party, text: string): string {
    return options.prefixNames ? `${nameOf(party)}: ${text}` : text;
  }

  function note(by: Party, text: string, detail: unknown, startup: boolean): void {
    const scope = scopes.getStore();
    const inScope = scope !== undefined && scope.party.lane === by.lane && scope.heading !== undefined;
    record({
      kind: 'note',
      by,
      text,
      ...(scope === undefined ? {} : { exchange: scope.id }),
      ...(startup ? { startup } : {}),
      ...optional('where', captureWhere()),
      ...optional('detail', detail),
    });
    if (!inScope) return print(prefixed(by, text));
    if (!scope.printed || lastScope !== scope.id) {
      print(prefixed(scope.party, `${scope.heading}${scope.printed ? '（続き）' : ''}`), scope.id);
      scope.printed = true;
    }
    print(`  ${text}`, scope.id);
  }

  function send(fetchImpl: typeof fetch, from: Party, input: string | URL | Request, init?: RequestInit) {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set(FROM_HEADER, `${from.lane};${encodeURIComponent(from.name ?? '')}`);
    const where = captureWhere();
    if (where !== undefined) headers.set(WHERE_HEADER, encodeURIComponent(JSON.stringify(where)));
    const parent = scopes.getStore()?.id;
    if (parent !== undefined) headers.set(PARENT_HEADER, parent);
    return fetchImpl(input, { ...init, headers });
  }

  const startedAt = record({ kind: 'process' }).t;

  return {
    startedAt,
    now,

    as(party) {
      return {
        party,
        note: (text, detail) => note(party, text, detail, false),
        startup: (text, detail) => note(party, text, detail, true),
        fetch: ((input: string | URL | Request, init?: RequestInit) => send(fetch, party, input, init)) as typeof fetch,
      };
    },

    middleware(to) {
      return async (c, next) => {
        const request = c.req.raw;
        const from = parseParty(request.headers.get(FROM_HEADER));
        const headers = [...request.headers].filter(([name]) => !name.startsWith('x-trace-'));
        const body = request.body === null ? undefined : await request.clone().text();
        const { label, rpc } = describeRequest(request.method, request.url, body);
        const event = record({
          kind: 'request',
          from,
          to,
          method: request.method,
          url: request.url,
          headers,
          ...optional('body', body),
          label,
          ...optional('rpc', rpc),
          ...optional('parent', request.headers.get(PARENT_HEADER) ?? undefined),
          ...optional('where', parseWhere(request.headers.get(WHERE_HEADER))),
        });
        const scope: Scope = { id: event.id, party: to, heading: `${label}（${spaced(nameOf(from))}から）`, printed: false };
        await scopes.run(scope, next);

        const response = c.res;
        const streaming = (response.headers.get('content-type') ?? '').includes('text/event-stream');
        const responseBody = response.body === null || streaming ? undefined : await response.clone().text();
        const described = describeResponse(response.status, response.headers, responseBody, rpc);
        record({
          kind: 'response',
          request: event.id,
          from: to,
          to: from,
          status: response.status,
          headers: [...response.headers],
          ...optional('body', responseBody),
          label: described.label,
          ...optional('description', described.description),
        });
        const result = described.description === undefined ? described.label : `${described.label}（${described.description}）`;
        if (scope.printed && lastScope === scope.id) print(`  → ${result}`, scope.id);
        else print(prefixed(to, `${scope.heading} → ${result}`), scope.id);
      };
    },

    async call(from, to, label, run, callOptions) {
      const event = record({
        kind: 'call',
        from,
        to,
        label,
        ...optional('args', callOptions?.args),
        ...optional('parent', scopes.getStore()?.id),
        ...optional('where', captureWhere()),
      });
      try {
        const value = await scopes.run({ id: event.id, party: to, printed: false }, run);
        record({
          kind: 'return',
          call: event.id,
          from: to,
          to: from,
          label: callOptions?.describe?.(value) ?? '戻り値',
          ...optional('value', value),
        });
        return value;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        record({ kind: 'return', call: event.id, from: to, to: from, label: `例外: ${message}`, error: message });
        throw error;
      }
    },

    chapter(title, ...lines) {
      record({ kind: 'chapter', title, ...(lines.length === 0 ? {} : { lines }) });
      print('');
      print(`== ${title} ==`);
      for (const line of lines) print(line);
    },

    verdict(ok, detail) {
      record({ kind: 'verdict', ok, detail });
      print(`→ ${ok ? '✔ 期待どおり' : '✘ 期待と違う'}: ${detail}`);
    },

    identifyOutgoingRequests(from) {
      const original = globalThis.fetch;
      globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => send(original, from, input, init)) as typeof fetch;
    },
  };
}

/** 参加者の表示名。 */
export function nameOf(party: Party): string {
  return party.name ?? party.lane;
}

/** 英数字で終わる語のあとに、助詞の前の空白を入れる（例: WIP から、Agent「…」から）。 */
export function spaced(word: string): string {
  return /[A-Za-z0-9)\]]$/.test(word) ? `${word} ` : word;
}

/** JWT のヘッダーとクレームを、署名を確かめずに読む（記録と表示のためだけに使う）。読めなければ undefined。 */
export function peekJwt(jwt: string): { header: Record<string, any>; claims: Record<string, any> } | undefined {
  try {
    const [header, claims] = jwt
      .split('.')
      .slice(0, 2)
      .map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
    return typeof header === 'object' && typeof claims === 'object' ? { header, claims } : undefined;
  } catch {
    return undefined;
  }
}

/** UNIX 時刻（秒）を、いまからの秒数で表す（例: 45 秒後、120 秒前）。 */
export function fromNow(epochSeconds: number): string {
  const seconds = Math.round(epochSeconds - Date.now() / 1000);
  return seconds >= 0 ? `${seconds} 秒後` : `${-seconds} 秒前`;
}

/**
 * JWT のヘッダーとクレームのうち、`keys` に挙げたものを 1 行に並べる（例: typ oauth-wag+jwt、sub agent/…、45 秒後に切れる）。
 * typ、alg、kid はヘッダーから、ほかはクレームから読む。
 */
export function summarizeJwt(
  jwt: { header: Record<string, any>; claims: Record<string, any> },
  keys: string[] = ['typ', 'iss', 'sub', 'aud', 'roles', 'scope', 'jti', 'exp'],
): string {
  const parts: string[] = [];
  for (const key of keys) {
    const value = ['typ', 'alg', 'kid'].includes(key) ? jwt.header[key] : jwt.claims[key];
    if (value === undefined) continue;
    if (key === 'exp' && typeof value === 'number') {
      const seconds = Math.round(value - Date.now() / 1000);
      parts.push(seconds >= 0 ? `${seconds} 秒後に切れる` : `${-seconds} 秒前に切れている`);
    } else if (key === 'iat' && typeof value === 'number') {
      parts.push(`iat は ${fromNow(value)}`);
    } else {
      parts.push(`${key} ${Array.isArray(value) ? value.join(' ') : typeof value === 'object' ? JSON.stringify(value) : value}`);
    }
  }
  return parts.join('、');
}

/** JWT の検証（jose）が投げた例外を、何が合わなかったかの説明にする。 */
export function explainJwtError(error: unknown): string {
  const { code, claim, reason, payload, message } = (error ?? {}) as Record<string, any>;
  switch (code) {
    case 'ERR_JWT_EXPIRED':
      return `期限切れ（exp は ${typeof payload?.exp === 'number' ? fromNow(payload.exp) : '不明'}）`;
    case 'ERR_JWT_CLAIM_VALIDATION_FAILED':
      return `クレーム ${claim} が合わない（${reason}。トークンの ${claim} は ${JSON.stringify(payload?.[claim])}）`;
    case 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED':
      return '署名が合わない';
    case 'ERR_JWKS_NO_MATCHING_KEY':
      return 'ヘッダーの kid に合う鍵が、認可サーバーの JWK Set にない';
    case 'ERR_JWS_INVALID':
    case 'ERR_JWT_INVALID':
      return 'JWT として読めない';
    default:
      return String(message ?? error);
  }
}

/** 端末に出すときだけ、UUID を先頭の 8 文字に縮める。記録には元の値を残す。 */
function shorten(text: string): string {
  return text.replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '$1…');
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function parseParty(header: string | null): Party {
  if (header === null) return { lane: 'outside', name: '記録していないクライアント' };
  const [lane, name = ''] = header.split(';');
  return name === '' ? { lane } : { lane, name: decodeURIComponent(name) };
}

function parseWhere(header: string | null): Where | undefined {
  if (header === null) return undefined;
  try {
    return JSON.parse(decodeURIComponent(header)) as Where;
  } catch {
    return undefined;
  }
}

/** 呼び出し元のコードの場所。この記録の道具と node_modules の中は飛ばす。 */
function captureWhere(): Where | undefined {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  const stack = new Error().stack ?? '';
  Error.stackTraceLimit = limit;
  for (const line of stack.split('\n').slice(1)) {
    const match = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(line);
    if (match === null) continue;
    const [, fn, location, lineNumber] = match;
    const file = location.startsWith('file://') ? fileURLToPath(location) : location;
    if (!isAbsolute(file) || file.startsWith(TRACE_SOURCE) || file.includes(`${sep}node_modules${sep}`)) continue;
    const name = fn?.replace(/^(?:Object|Array)\./, '');
    return {
      file: relative(ROOT, file).split(sep).join('/'),
      line: Number(lineNumber),
      ...(name === undefined || name === '<anonymous>' ? {} : { fn: name }),
    };
  }
  return undefined;
}

function parseJson(text: string | undefined): any {
  if (text === undefined || text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** JSON-RPC（MCP）のメソッド。tools/call なら、ツールの名前も付ける。 */
function describeRpc(body: string | undefined): string | undefined {
  const message = parseJson(body);
  const one = (m: any): string | undefined => {
    if (typeof m?.method !== 'string') return undefined;
    return m.method === 'tools/call' && typeof m.params?.name === 'string' ? `tools/call ${m.params.name}` : m.method;
  };
  if (!Array.isArray(message)) return one(message);
  const methods = message.map(one).filter((m) => m !== undefined);
  return methods.length === 0 ? undefined : `バッチ: ${methods.join(', ')}`;
}

function describeRequest(method: string, url: string, body: string | undefined): { label: string; rpc?: string } {
  const rpc = describeRpc(body);
  const { pathname } = new URL(url);
  return { label: `${method} ${pathname}${rpc === undefined ? '' : `（${rpc}）`}`, ...optional('rpc', rpc) };
}

function describeResponse(
  status: number,
  headers: Headers,
  body: string | undefined,
  rpc: string | undefined,
): { label: string; description?: string } {
  const json = parseJson(body);
  const challenge = headers.get('www-authenticate');
  if (challenge !== null) {
    const error = /error="([^"]*)"/.exec(challenge)?.[1];
    return { label: `${status} ${error ?? 'Bearer'}`, description: `WWW-Authenticate: ${challenge}` };
  }
  if (typeof json?.error === 'string') {
    return { label: `${status} ${json.error}`, ...optional('description', json.error_description as string | undefined) };
  }
  if (status === 202 && rpc !== undefined) return { label: '202（通知を受け付けた）' };
  if (rpc !== undefined && json !== undefined) {
    const messages = [json].flat();
    const failed = messages.filter((m: any) => m?.error !== undefined);
    if (failed.length > 0) {
      return {
        label: `${status} JSON-RPC のエラー`,
        description: failed.map((m: any) => `${m.error.code} ${m.error.message}`).join('、'),
      };
    }
    const toolError = messages.some((m: any) => m?.result?.isError === true);
    return { label: `${status} ${rpc.startsWith('バッチ') ? 'バッチ' : rpc} の結果${toolError ? '（isError）' : ''}` };
  }
  if (typeof json?.access_token === 'string') return { label: `${status} access_token` };
  if (Array.isArray(json?.keys)) return { label: `${status} JWK Set（鍵 ${json.keys.length} 個）` };
  if (typeof json?.resource === 'string' && Array.isArray(json?.authorization_servers)) {
    return { label: `${status} 保護リソースメタデータ` };
  }
  if (typeof json?.issuer === 'string' && typeof json?.token_endpoint === 'string') return { label: `${status} 認可サーバーのメタデータ` };
  if (typeof json?.issuer === 'string' && typeof json?.jwks_uri === 'string') return { label: `${status} メタデータ` };
  const allow = headers.get('allow');
  return { label: `${status}`, ...optional('description', allow === null ? undefined : `Allow: ${allow}`) };
}
