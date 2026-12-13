/**
 * What a feature can add to the provider.
 *
 * Each directory under features/ is one feature, and its feature.ts describes
 * it with defineFeature(): the routes it serves, the discovery metadata it
 * advertises, the dependencies it adds for its own steps, the defaults it
 * adds to the provider settings, the grants it answers at the token
 * endpoint, the response types it answers at /authorize besides code, the
 * response modes it restores at /consent, the login methods it shows on the
 * login page and the headers it lets browser-based clients send to and read
 * from the protected endpoints (CORS). These are the hooks; the rest of the
 * provider reads them through the functions below and never imports a
 * feature.
 *
 * Logic that runs inside one of the provider's pipelines is not a hook: the
 * pipeline.ts of that endpoint calls the step of the feature in a block whose
 * marker line names it, `// [step-id] (feature: <id>) Label — Spec`.
 *
 * features/enabled.ts lists the features of this provider. Remove a feature
 * by deleting its directory, its lines there, the owner blocks that name it
 * in the pipelines (with their imports) and the lines of its steps in the
 * endpoint.ts files (with the edges to and from them).
 */
import type { Hono } from 'hono';
import type { OidcProviderOptions } from '../app.js';
import type { ProviderConfig } from '../config.js';
import type { BaseProviderDependencies, ProviderDependencies } from '../dependencies.js';
import type { AuthorizationResponseModeHandler } from '../endpoints/authorize/response-mode.js';
import type { AuthorizationResponseTypeHandler } from '../endpoints/authorize/response-type.js';
import type { LoginMethod } from '../endpoints/login/login-method.js';
import type { LoginMethodView } from '../endpoints/login/login-method-view.js';
import type { ProviderStores } from '../store.js';

/** An endpoint a feature serves, mounted by app.ts. */
export interface FeatureRoute {
  /** Where the app is mounted. */
  path: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any>;
  /** The HTTP methods of the path itself; any other one is answered with 405. */
  methods: readonly string[];
  /** The paths below the mount point the app also answers, with their methods. */
  subpaths?: Readonly<Record<string, readonly string[]>>;
  /**
   * 'protected': the CORS policy of the token endpoint (the origins of
   * OidcProviderOptions.corsOrigins). 'public': the CORS policy of the
   * discovery document and the JWKS (every origin may GET it). Leave it out
   * for a browser-facing page.
   */
  cors?: 'protected' | 'public';
}

/** What a context hook can read while the provider builds its dependencies. */
export interface FeatureContextInput {
  /**
   * The dependencies of every provider, built so far: the values of the
   * provider, with what the features before this one replaced. The values the
   * other features add for their own steps are not part of it.
   */
  deps: BaseProviderDependencies;
  options: OidcProviderOptions;
  stores: ProviderStores;
}

/**
 * The dependencies a feature adds for its own steps (the members it declared
 * on ProviderDependencies, `declare module '../../dependencies.js'`). A
 * function runs when the provider builds its dependencies, once per request;
 * a value it returns under a name the provider already has replaces that
 * value.
 */
export type FeatureContext =
  | Readonly<Partial<ProviderDependencies>>
  | ((input: FeatureContextInput) => Partial<ProviderDependencies> | Promise<Partial<ProviderDependencies>>);

export interface Feature {
  /** The id of --enable / --disable. */
  readonly id: string;
  readonly routes?: readonly FeatureRoute[];
  /**
   * Members added to the provider metadata (OIDC Discovery 1.0 §3). An array
   * is merged with the array the provider already advertises under that name;
   * any other value replaces it.
   */
  readonly discovery?: (issuer: string, config: ProviderConfig) => Record<string, unknown>;
  readonly context?: FeatureContext;
  /** Defaults of the provider settings, applied over the defaults of config.ts. */
  readonly config?: Partial<ProviderConfig>;
  readonly token?: {
    /**
     * The grant_type values the feature answers at the token endpoint. The
     * token endpoint accepts them and discovery advertises them
     * (grant_types_supported).
     */
    readonly grants?: readonly string[];
  };
  readonly authorize?: {
    /**
     * Response modes the feature answers in. /consent restores the one the
     * authorization request asked for from the stored transaction.
     */
    readonly responseModes?: readonly AuthorizationResponseModeHandler[];
    /**
     * Response types the feature answers besides code (OIDC Core 1.0 §3):
     * validate-request accepts them, discovery advertises them
     * (response_types_supported), and the issue-authorization-code step of
     * /authorize hands an authenticated request of one of them (prompt=none,
     * or SSO with prior consent) to the handler instead of issuing a code.
     */
    readonly responseTypes?: readonly AuthorizationResponseTypeHandler[];
  };
  /** Ways to sign in that the login page offers next to the password form. */
  readonly loginMethods?: readonly LoginMethod[];
  /** How the login page shows the loginMethods, matched to them by id. */
  readonly loginMethodViews?: readonly LoginMethodView[];
  /**
   * Headers of the CORS policy of the protected endpoints (the token endpoint,
   * UserInfo and the routes with cors: 'protected'), besides the provider's
   * own: request headers browser-based clients may send
   * (Access-Control-Allow-Headers) and response headers they may read
   * (Access-Control-Expose-Headers).
   */
  readonly cors?: {
    readonly allowHeaders?: readonly string[];
    readonly exposeHeaders?: readonly string[];
  };
}

/**
 * 機能の説明を受け取り、そのまま返す。
 *
 * 実行時には何もしない。
 * 引数が `Feature` の形であることは、TypeScript の型検査で確かめる。
 */
export function defineFeature<const F extends Feature>(feature: F): F {
  return feature;
}

/**
 * 機能が加えるルートを、機能の順に並べて返す。
 *
 * `app.ts` は、すべての OP にあるエンドポイントのあとに、これらのルートを組み込む。
 */
export function routesOf(features: readonly Feature[]): FeatureRoute[] {
  return features.flatMap((feature) => feature.routes ?? []);
}

/**
 * OP のメタデータに、機能が加える項目を足して返す。
 *
 * 機能の順に各機能の `discovery` を `issuer` と `config` で呼び、返った項目を重ねる。
 * 元の値と新しい値がどちらも配列なら、順序を保ったまま重複を除いてつなげ、それ以外は新しい値で置き換える。
 * 受け取った `metadata` は書き換えず、新しいオブジェクトを返す。
 */
export function discoveryOf(
  features: readonly Feature[],
  metadata: Record<string, unknown>,
  issuer: string,
  config: ProviderConfig,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...metadata };
  for (const feature of features) {
    for (const [name, value] of Object.entries(feature.discovery?.(issuer, config) ?? {})) {
      const current = merged[name];
      merged[name] = Array.isArray(current) && Array.isArray(value)
        ? [...new Set([...current, ...value])]
        : value;
    }
  }
  return merged;
}

/**
 * OP の依存に、機能が加える値を重ねて返す。
 *
 * 機能の順に `context` を読み、関数なら、そこまでに組み立てた依存を `input.deps` に入れて呼び、返った値を重ねる。
 * 後の機能が同じ名前の値を返すと、前の値は上書きされる。
 * 受け取った `input.deps` は書き換えず、新しいオブジェクトを返す。
 *
 * 返す型は、すべての機能の値が入った `ProviderDependencies` である。
 * 機能が自分で宣言した項目をフックで返していることまでは、ここでは確かめない。
 */
export async function applyContextOf(
  features: readonly Feature[],
  input: FeatureContextInput,
): Promise<ProviderDependencies> {
  let deps: BaseProviderDependencies = input.deps;
  for (const feature of features) {
    const context = feature.context;
    if (context === undefined) continue;
    const values = typeof context === 'function' ? await context({ ...input, deps }) : context;
    deps = { ...deps, ...values };
  }
  return deps as ProviderDependencies;
}

/**
 * 機能が加える設定の既定値を一つにまとめて返す。
 *
 * 機能の順に重ね、同じ項目は後の機能の値を使う。
 */
export function configOf(features: readonly Feature[]): Partial<ProviderConfig> {
  return Object.assign({}, ...features.map((feature) => feature.config ?? {}));
}

/**
 * 機能が受け付ける `grant_type` の値を重複なく返す。
 *
 * トークンエンドポイントで受け付けるグラントタイプを、機能の順に集める。
 */
export function tokenGrantsOf(features: readonly Feature[]): string[] {
  // 同じ `grant_type` は一度だけ並べる。
  // 二つの機能が同じ `grant_type` を受け付けることがあるからである（`token-exchange` と `id-jag` は、どちらもトークン交換の URN を読む）。
  return [...new Set(features.flatMap((feature) => feature.token?.grants ?? []))];
}

/**
 * 機能が加えるレスポンスモードのハンドラを返す。
 *
 * 認可エンドポイントで機能が応答に使うレスポンスモードを、機能の順に並べる。
 */
export function responseModesOf(features: readonly Feature[]): AuthorizationResponseModeHandler[] {
  return features.flatMap((feature) => feature.authorize?.responseModes ?? []);
}

/**
 * `code` 以外の `response_type` のハンドラを返す。
 *
 * 機能が加えるハンドラを、機能の順に並べる。
 */
export function responseTypesOf(features: readonly Feature[]): AuthorizationResponseTypeHandler[] {
  return features.flatMap((feature) => feature.authorize?.responseTypes ?? []);
}

/**
 * 保護されたエンドポイントの CORS に、機能が加えるヘッダーを返す。
 *
 * ブラウザのクライアントに送らせるリクエストヘッダー（`allowHeaders`）と、読ませるレスポンスヘッダー（`exposeHeaders`）を、機能の順に重複なく並べる。
 * どの機能もヘッダーを挙げなければ、どちらも空の配列である。
 *
 * @spec OAuth 2.1 §4.2
 */
export function corsHeadersOf(features: readonly Feature[]): { allowHeaders: string[]; exposeHeaders: string[] } {
  return {
    allowHeaders: [...new Set(features.flatMap((feature) => feature.cors?.allowHeaders ?? []))],
    exposeHeaders: [...new Set(features.flatMap((feature) => feature.cors?.exposeHeaders ?? []))],
  };
}

/**
 * 機能が加えるログイン方法を返す。
 *
 * ログイン画面で、パスワードのフォームのほかに示すログイン方法を、機能の順に並べる。
 */
export function loginMethodsOf(features: readonly Feature[]): LoginMethod[] {
  return features.flatMap((feature) => feature.loginMethods ?? []);
}

/**
 * 機能が加えるログイン方法の描画を返す。
 *
 * ログイン画面は、ログイン方法が返した値を、`id` が同じ描画で表示する。
 */
export function loginMethodViewsOf(features: readonly Feature[]): LoginMethodView[] {
  return features.flatMap((feature) => feature.loginMethodViews ?? []);
}
