/**
 * 動きの記録。どの参加者の仕組みでもない、動きを見るための道具である。
 *
 * どのプロセスも、受けた HTTP リクエストと応答、処理の途中で書き留めたこと（メモ）を、
 * traces/<アプリ>/<プロセス>.jsonl に 1 行ずつ記録し、同じことを要点だけ端末にも出す。
 * 流れを動かすプロセス（各アプリのクライアント）は、終わる前にそれらを時刻順に並べ、
 * ブラウザで一歩ずつ見られるシーケンス図（traces/<アプリ>.html）にまとめる（viewer.ts）。
 * まとめた HTML は、npm run trace で起動するサーバーからも見られる（server.ts）。
 *
 * どの参加者から来たリクエストかは、送る側が x-trace-from ヘッダーで名乗る。
 * 送る側は、そのリクエストで何をするか（説明）を x-trace-intent ヘッダーで添えられる。説明は図の右の欄に出す。
 * x-trace- で始まるヘッダーは記録のためだけのもので、どの参加者の処理も読まず、記録にも残さない。
 * 時刻は process.hrtime（単調増加の時計）で取る。同じマシンのプロセスは同じ時計を読むので、プロセスをまたいで並べられる。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MiddlewareHandler } from 'hono';

export { expectJson, runFlow } from './run.js';
export { writeViewer, type Lane, type ViewerAbout } from './viewer.js';

/** 記録に出てくる参加者。 */
export interface Party {
  /** シーケンス図の列（例: client、as）。同じ列の参加者は、同じ列に並ぶ */
  lane: string;
  /** 表示名（例: 認可サーバー）。省略すると、列の名前で表示する */
  name?: string;
}

/** コードの場所。ワークスペース（audience-injection-via-jwt/）からの相対パスと行。 */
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
        /** リクエストを処理している間のメモなら、そのリクエストの id */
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
        /** 図に出す短い説明（例: POST /token（client_credentials）） */
        label: string;
        /** 送った側が添えた、このリクエストで何をするかの説明 */
        intent?: string[];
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
    | { kind: 'chapter'; title: string; lines?: string[] }
    | { kind: 'section'; title: string }
    | { kind: 'verdict'; ok: boolean; detail: string }
  );

type NewEvent = TraceEvent extends infer E ? (E extends unknown ? Omit<E, keyof Stamp> : never) : never;

/** fetch の init に、そのリクエストで何をするかの説明（intent）を足したもの。 */
export type TracedRequestInit = RequestInit & {
  /** 図の右の欄に出す説明。配列なら 1 行ずつ出す */
  intent?: string | string[];
};

/** 一つの参加者として記録するための道具。 */
export interface Actor {
  party: Party;
  /** この参加者がしたこと、確かめたことを書き留める。`detail` は記録にだけ残す */
  note(text: string, detail?: unknown): void;
  /** 起動したときの設定を書き留める。流れを動かすより前に起動したサーバーのものも、記録に入る */
  startup(text: string, detail?: unknown): void;
  /** この参加者として送る fetch。x-trace-from ヘッダーで名乗り、`intent` を説明として添える */
  fetch(input: string | URL, init?: TracedRequestInit): Promise<Response>;
}

export interface Tracer {
  /** このプロセスが記録を始めた時刻（単調増加の時計、ミリ秒） */
  startedAt: number;
  /** 今の時刻（単調増加の時計、ミリ秒）。writeViewer の since に渡す */
  now(): number;
  as(party: Party): Actor;
  /** 受けたリクエストと応答を記録する Hono のミドルウェア。処理の間のメモは、このリクエストに結び付ける */
  middleware(to: Party): MiddlewareHandler;
  /** 動かす流れの始まり（例: アプリの名前）。端末に見出しとして出す。`lines` は見出しの下に出す */
  chapter(title: string, ...lines: string[]): void;
  /** 流れの中の区切り（例: 1. メタデータを読む）。図に見出しの行として出し、端末にも出す */
  section(title: string): void;
  /** 動かした結果（期待どおりか）。図の最後の行になる */
  verdict(ok: boolean, detail: string): void;
  /**
   * このプロセスが送るリクエストのうち、まだ名乗っていないものに、`from` として名乗らせる（globalThis.fetch を包む）。
   * 生成コードやライブラリ（jose）が送るリクエスト（jwks_uri の取得）も、誰が送ったかが分かるようになる。
   */
  identifyOutgoingRequests(from: Party): void;
}

const FROM_HEADER = 'x-trace-from';
const INTENT_HEADER = 'x-trace-intent';
const WHERE_HEADER = 'x-trace-where';
const PARENT_HEADER = 'x-trace-parent';

/** ワークスペースのルート（audience-injection-via-jwt/）。コードの場所は、ここからの相対パスにする。 */
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TRACE_SOURCE = fileURLToPath(new URL('./', import.meta.url));

/** いま処理しているリクエスト。メモをそれに結び付ける。 */
interface Scope {
  id: string;
  party: Party;
  /** 端末に出す、リクエストの見出し（例: POST /par（クライアントから）） */
  heading: string;
  printed: boolean;
}

export function createTracer(options: {
  /** プロセス名（例: authorization-server） */
  process: string;
  /** 記録するファイル。起動のたびに空にする */
  file: string;
  /** 端末に出す行の先頭に、参加者の名前を付ける。一つのプロセスに、いくつもの参加者がいるときに使う */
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
    const inScope = scope !== undefined && scope.party.lane === by.lane;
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

  function send(fetchImpl: typeof fetch, from: Party, input: string | URL | Request, init?: TracedRequestInit) {
    const { intent, ...rest } = init ?? {};
    const headers = new Headers(rest.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set(FROM_HEADER, `${from.lane};${encodeURIComponent(from.name ?? '')}`);
    if (intent !== undefined) headers.set(INTENT_HEADER, encodeURIComponent(JSON.stringify([intent].flat())));
    const where = captureWhere();
    if (where !== undefined) headers.set(WHERE_HEADER, encodeURIComponent(JSON.stringify(where)));
    const parent = scopes.getStore()?.id;
    if (parent !== undefined) headers.set(PARENT_HEADER, parent);
    return fetchImpl(input, { ...rest, headers });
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
        fetch: (input, init) => send(fetch, party, input, init),
      };
    },

    middleware(to) {
      return async (c, next) => {
        const request = c.req.raw;
        const from = parseParty(request.headers.get(FROM_HEADER));
        const headers = [...request.headers].filter(([name]) => !name.startsWith('x-trace-'));
        const body = request.body === null ? undefined : await request.clone().text();
        const label = describeRequest(request.method, request.url, body);
        const event = record({
          kind: 'request',
          from,
          to,
          method: request.method,
          url: request.url,
          headers,
          ...optional('body', body),
          label,
          ...optional('intent', parseJsonHeader<string[]>(request.headers.get(INTENT_HEADER))),
          ...optional('parent', request.headers.get(PARENT_HEADER) ?? undefined),
          ...optional('where', parseJsonHeader<Where>(request.headers.get(WHERE_HEADER))),
        });
        const scope: Scope = { id: event.id, party: to, heading: `${label}（${spaced(nameOf(from))}から）`, printed: false };
        await scopes.run(scope, next);

        const response = c.res;
        const responseBody = response.body === null ? undefined : await response.clone().text();
        const described = describeResponse(response.status, response.headers, responseBody);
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

    chapter(title, ...lines) {
      record({ kind: 'chapter', title, ...(lines.length === 0 ? {} : { lines }) });
      print('');
      print(`== ${title} ==`);
      for (const line of lines) print(line);
    },

    section(title) {
      record({ kind: 'section', title });
      print(`-- ${title} --`);
    },

    verdict(ok, detail) {
      record({ kind: 'verdict', ok, detail });
      print(`→ ${ok ? '✔ 期待どおり' : '✘ 期待と違う'}: ${detail}`);
    },

    identifyOutgoingRequests(from) {
      const original = globalThis.fetch;
      globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
        // ほかの参加者として名乗ったリクエスト（Actor の fetch）は、そのまま送る。
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        return headers.has(FROM_HEADER) ? original(input, init) : send(original, from, input, init);
      }) as typeof fetch;
    },
  };
}

/** 参加者の表示名。 */
export function nameOf(party: Party): string {
  return party.name ?? party.lane;
}

/** 英数字で終わる語のあとに、助詞の前の空白を入れる（例: CIBA から、認可サーバーから）。 */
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

/** UNIX 時刻（秒）を、いまからの秒数で表す（例: 60 秒後、120 秒前）。 */
export function fromNow(epochSeconds: number): string {
  const seconds = Math.round(epochSeconds - Date.now() / 1000);
  return seconds >= 0 ? `${seconds} 秒後` : `${-seconds} 秒前`;
}

/**
 * JWT のヘッダーとクレームのうち、`keys` に挙げたものを 1 行に並べる（例: iss c-1、aud http://localhost:4102/par、60 秒後に切れる）。
 * typ、alg、kid はヘッダーから、ほかはクレームから読む。
 */
export function summarizeJwt(
  jwt: { header: Record<string, any>; claims: Record<string, any> },
  keys: string[] = ['iss', 'sub', 'aud', 'jti', 'exp'],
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

/**
 * フォームで届いた client_assertion（private_key_jwt）を書き留める、認可サーバーの Hono のミドルウェア。
 * 動きを見るためだけのもので、検証は生成コードがする。
 *
 * 処理の前に、アサーションのクレーム（署名は確かめずに読んだもの）と、そのエンドポイントが aud に求める値（`audiencesOf`）を書き留め、
 * 処理の後に、2xx か 3xx で答えたなら、クライアントを認証したことを書き留める。
 * CIBA の poll モードで承認を待つ間の答え（authorization_pending と slow_down）も、同じく書き留める。
 * トークンエンドポイントは、クライアントを認証してから auth_req_id の状態を見るので、この答えはクライアントを認証した後にしか返らない。
 */
export function clientAssertionNotes(actor: Actor, options: { audiencesOf(path: string): string[] }): MiddlewareHandler {
  return async (c, next) => {
    const form = (c.req.header('content-type') ?? '').includes('application/x-www-form-urlencoded')
      ? new URLSearchParams(await c.req.raw.clone().text())
      : undefined;
    const assertion = form?.get('client_assertion');
    const jwt = assertion === null || assertion === undefined ? undefined : peekJwt(assertion);
    if (jwt === undefined) return next();
    const path = new URL(c.req.url).pathname;
    actor.note(`client_assertion を受け取った（署名はまだ確かめていない）: ${summarizeJwt(jwt, ['alg', 'kid', 'iss', 'sub', 'aud', 'jti', 'exp'])}`);
    actor.note(`${path} では、client_assertion の aud に ${options.audiencesOf(path).join(' か ')} があることを求める`);
    await next();
    if (c.res.status < 400 || (await isPollingAnswer(c.res))) {
      actor.note(`client_assertion の署名とクレームを確かめて、クライアント ${jwt.claims.sub} を認証した`);
    }
  };
}

/** CIBA の poll モードで、ユーザーの承認を待つ間の答え（CIBA Core 1.0 §11）かどうか。 */
async function isPollingAnswer(response: Response): Promise<boolean> {
  if (response.status !== 400) return false;
  try {
    const { error } = (await response.clone().json()) as { error?: unknown };
    return error === 'authorization_pending' || error === 'slow_down';
  } catch {
    return false;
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

function parseJsonHeader<T>(header: string | null): T | undefined {
  if (header === null) return undefined;
  try {
    return JSON.parse(decodeURIComponent(header)) as T;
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

/** grant_type の値のうち、図では短い名前で出すもの。 */
const GRANT_NAMES: Record<string, string> = { 'urn:openid:params:grant-type:ciba': 'CIBA' };

/** 図に出すリクエストの短い説明。トークンエンドポイントへのリクエストには、grant_type を添える。 */
function describeRequest(method: string, url: string, body: string | undefined): string {
  const { pathname } = new URL(url);
  const grantType = body === undefined ? null : new URLSearchParams(body).get('grant_type');
  return `${method} ${pathname}${grantType === null ? '' : `（${GRANT_NAMES[grantType] ?? grantType}）`}`;
}

/** 図に出す応答の短い説明。エラーならエラーコードを、そうでなければ何を返したかを書く。 */
function describeResponse(status: number, headers: Headers, body: string | undefined): { label: string; description?: string } {
  const json = parseJson(body);
  if (typeof json?.error === 'string') {
    return { label: `${status} ${json.error}`, ...optional('description', json.error_description as string | undefined) };
  }
  const location = headers.get('location');
  if (location !== null) return { label: `${status}（${new URL(location, 'http://localhost').pathname} へ）`, description: `Location: ${location}` };
  if (typeof json?.access_token === 'string') {
    const tokens = ['access_token', 'id_token', 'refresh_token'].filter((key) => typeof json[key] === 'string');
    return { label: `${status} ${tokens.join('、')}` };
  }
  if (typeof json?.request_uri === 'string') return { label: `${status} request_uri` };
  if (typeof json?.auth_req_id === 'string') return { label: `${status} auth_req_id` };
  if (typeof json?.client_id === 'string') return { label: `${status} client_id` };
  if (Array.isArray(json?.keys)) return { label: `${status} JWK Set（鍵 ${json.keys.length} 個）` };
  if (typeof json?.issuer === 'string' && typeof json?.token_endpoint === 'string') return { label: `${status} 認可サーバーのメタデータ` };
  const title = (headers.get('content-type') ?? '').includes('text/html') ? /<title>([^<]*)<\/title>/i.exec(body ?? '')?.[1] : undefined;
  if (title !== undefined) return { label: `${status} HTML（${title}）` };
  return { label: `${status}` };
}
