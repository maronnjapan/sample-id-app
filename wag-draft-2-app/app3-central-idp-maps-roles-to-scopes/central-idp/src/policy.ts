/**
 * 中央 IdP の判定。WAG のロールを、MCP サーバー（リソース）と scope に変換する。
 *
 * 中央 IdP が担うのは、受け取ったロールを MCP サーバーと scope に変換するところまでで、ロールそのものの定義は扱わない。
 * - 変換表は issuer ごとに持つ（WIP の登録に持たせる）。ロールの値は、それを出した WIP の中でだけ意味を持つ（draft-02 §6.2 の MUST NOT）。
 * - 表にないロールの値は無視する。
 * - (iss, sub) の個別設定があれば、変換表より先に効く。個別設定があれば、変換表は見ない。
 * - 発行する scope は、求められた scope のうち、許可した分だけにする。一部だけでもよい（draft-02 §5.1 の MAY）。
 */
import {
  WagDraft02Error,
  wagDraft02AgentSubject,
  type WagDraft02Claims,
  type WagDraft02Registration,
} from '@maronn-openid-connect/experimental/wag-draft-02';
import { centralIdp } from './trace.js';

/** 変換表。ロールの値ごとに、MCP サーバー（リソース）と、そこで許可する scope を書く。 */
export type RoleTable = Record<string, Record<string, readonly string[]>>;

/** 個別設定。MCP サーバー（リソース）ごとに、許可する scope を書く。 */
export type AgentPermissions = Record<string, readonly string[]>;

/** 判定の根拠。判定の記録に残す。 */
export type GrantBasis =
  | { source: 'agent-permissions' }
  | { source: 'role-table'; usedRoles: string[]; ignoredRoles: string[] };

/** (iss, sub) の個別設定。キーは、Agent を表す値（`<登録の id>:<sub>`、draft-02 §4）。 */
const agentPermissions = new Map<string, AgentPermissions>();

/** 管理者が、Agent に個別設定を入れる。 */
export function setAgentPermissions(registration: WagDraft02Registration, sub: string, permissions: AgentPermissions): void {
  agentPermissions.set(wagDraft02AgentSubject(registration, sub), permissions);
}

/**
 * リソースと scope を決める。
 *
 * 1. resource がなければ、invalid_target で拒否する（draft-02 §5 の MAY）。
 * 2. その Agent に、そのリソースで許可する scope を決める。個別設定があればそれを、なければ変換表を使う。
 *    変換表では、WAG の roles のうち表にある値について、そのリソースの scope を合わせる。表にない値は無視する。
 * 3. 許可する scope がなければ、そのリソースを拒否する（invalid_target、draft-02 §7）。
 * 4. WAG が scope を主張していて、トークンリクエストの scope にそこにない値があれば、invalid_scope で拒否する（draft-02 §5.1、§7）。
 * 5. 求められた scope（トークンリクエストの scope、なければ WAG の scope）のうち、許可した分だけを発行する。
 *    どちらもなければ、許可した scope をすべて発行する。
 *    許可した分が一つもなければ、invalid_scope で拒否する（draft-02 §7）。
 *
 * `claims` には、nickname を取り除いたクレームを渡す（draft-02 §10）。
 */
export function decideCentralIdpGrant(options: {
  registration: WagDraft02Registration & { roleTable: RoleTable };
  claims: WagDraft02Claims;
  resource: string | undefined;
  scope: string | undefined;
}): { resource: string; scope: string[]; basis: GrantBasis } {
  const { registration, claims, resource } = options;
  if (resource === undefined) {
    throw new WagDraft02Error('invalid_target', 'platform', 'the resource parameter is required');
  }

  const individual = agentPermissions.get(wagDraft02AgentSubject(registration, claims.sub));
  let permitted: readonly string[];
  let basis: GrantBasis;
  if (individual !== undefined) {
    permitted = scopesFor(individual, resource);
    basis = { source: 'agent-permissions' };
    centralIdp.note(
      `${wagDraft02AgentSubject(registration, claims.sub)} には (iss, sub) の個別設定があるので、変換表は見ない。${resource} で許可する scope: ${listOrNone(permitted)}`,
    );
  } else {
    const roles = Array.isArray(claims.roles) ? claims.roles.filter((role): role is string => typeof role === 'string') : [];
    const usedRoles = roles.filter((role) => Object.hasOwn(registration.roleTable, role));
    const ignoredRoles = roles.filter((role) => !Object.hasOwn(registration.roleTable, role));
    permitted = [...new Set(usedRoles.flatMap((role) => scopesFor(registration.roleTable[role] ?? {}, resource)))];
    basis = { source: 'role-table', usedRoles, ignoredRoles };
    centralIdp.note(
      `登録 ${registration.id} の変換表で roles を変換する。表にあるロール: ${listOrNone(usedRoles)}、表にない（無視する）ロール: ${listOrNone(ignoredRoles)}。${resource} で許可する scope: ${listOrNone(permitted)}`,
    );
  }
  if (permitted.length === 0) {
    centralIdp.note(`${resource} で許可する scope がないので、invalid_target で拒否する`);
    throw Object.assign(
      new WagDraft02Error('invalid_target', 'administrator', 'the agent holds no permission for the requested resource'),
      { basis },
    );
  }

  // WAG が scope を主張していれば、トークンリクエストの scope は、その中からだけ選べる（draft-02 §5.1。生成物の resolveWagDraft02Scope と同じ）。
  // WIP が主張していない scope を求められたら、プラットフォームが対処すべき invalid_scope で拒否する。
  // WAG に scope がなければ、WIP は何も主張していないので、トークンリクエストの scope を許可した分に絞る（ここは生成物と違う）。
  const assertedList = splitScope(claims.scope);
  const asserted = assertedList.length > 0 ? assertedList : undefined;
  const fromRequest = splitScope(options.scope);
  const notAsserted = asserted === undefined ? [] : fromRequest.filter((value) => !asserted.includes(value));
  if (notAsserted.length > 0) {
    centralIdp.note(`トークンリクエストの scope のうち ${notAsserted.join(' ')} は、WAG が主張していない。invalid_scope で拒否する`);
    throw Object.assign(
      new WagDraft02Error('invalid_scope', 'platform', `the assertion does not assert the requested scope: ${notAsserted.join(' ')}`),
      { basis },
    );
  }

  const requested = fromRequest.length > 0 ? fromRequest : (asserted ?? []);
  const scope = requested.length === 0 ? [...permitted] : [...new Set(requested.filter((value) => permitted.includes(value)))];
  if (scope.length === 0) {
    centralIdp.note(`求められた scope ${requested.join(' ')} に、許可したものがない。invalid_scope で拒否する`);
    throw Object.assign(
      new WagDraft02Error('invalid_scope', 'administrator', 'the agent holds no permission for the requested scope'),
      { basis },
    );
  }
  centralIdp.note(
    requested.length === 0
      ? `scope は求められていないので、許可した ${scope.join(' ')} をすべて発行する`
      : `求められた scope ${requested.join(' ')}（${fromRequest.length > 0 ? 'トークンリクエストの scope' : 'WAG の scope'}）のうち、許可した ${scope.join(' ')} を発行する`,
  );
  return { resource, scope, basis };
}

/** 動きの記録に書くため、値の一覧を一つの文字列にする。 */
function listOrNone(values: readonly string[]): string {
  return values.length === 0 ? 'なし' : values.join(' ');
}

/**
 * 表から、そのリソースで許可する scope を引く。表に自分で書いた値だけを見る。
 * resource はリクエストの値なので、`constructor` や `__proto__` のような、表に書いていない名前でも引かれうる。
 */
function scopesFor(table: Record<string, readonly string[]>, resource: string): readonly string[] {
  return Object.hasOwn(table, resource) ? table[resource] : [];
}

function splitScope(scope: string | undefined): string[] {
  return scope === undefined ? [] : scope.split(' ').filter((value) => value !== '');
}
