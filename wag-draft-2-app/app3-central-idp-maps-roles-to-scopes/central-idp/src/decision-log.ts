/**
 * 中央 IdP の判定の記録。トークンリクエストごとに、誰が、どのリソースを求め、何を根拠に、どう判定したかを残す。
 *
 * 記録はメモリーにだけあり、再起動すると消える。管理者は GET /admin/decisions で読む。
 */
import type { GrantBasis } from './policy.js';
import { centralIdp } from './trace.js';

export interface DecisionRecord {
  at: string;
  /** WAG の iss。署名を確かめる前に拒否したときは、確かめていない値である */
  iss?: string;
  /** WAG の sub。iss と同じく、署名を確かめる前に拒否したときは、確かめていない値である */
  sub?: string;
  /** 署名とクレームを確かめたか */
  verified: boolean;
  /** 一致した WIP の登録 */
  registration?: string;
  roles?: unknown;
  resource?: string;
  /** 求められた scope（トークンリクエストの scope、なければ WAG の scope） */
  requestedScope?: string;
  basis?: GrantBasis;
  result: 'granted' | 'refused';
  /** 発行した scope */
  scope?: string;
  error?: string;
  errorDescription?: string;
}

/** 判定を記録するまでに、分かったことを書き足していく入れ物。 */
export type DecisionContext = Omit<Partial<DecisionRecord>, 'at' | 'result'> & { verified: boolean };

const decisions: DecisionRecord[] = [];

export function recordDecision(record: Omit<DecisionRecord, 'at'>): void {
  const entry = { at: new Date().toISOString(), ...record };
  decisions.push(entry);
  // 動きの記録には、判定の要点を一行で書き、記録そのものを添える。
  centralIdp.note(`判定を記録した: ${describeDecision(entry)}`, entry);
}

/** 判定を、一行の文にする（動きの記録のため）。 */
function describeDecision(record: DecisionRecord): string {
  const result = record.result === 'granted' ? `発行（scope ${record.scope}）` : `拒否（${record.error}）`;
  if (record.basis === undefined) return result;
  if (record.basis.source === 'agent-permissions') return `${result}。根拠は (iss, sub) の個別設定`;
  const list = (values: string[]) => (values.length === 0 ? 'なし' : values.join(' '));
  return `${result}。根拠は変換表（使ったロール ${list(record.basis.usedRoles)}、無視したロール ${list(record.basis.ignoredRoles)}）`;
}

export function listDecisions(): readonly DecisionRecord[] {
  return decisions;
}

/** トークンリクエストと、復号したアサーションのクレームから、判定の記録に書く値を取り出す。署名はまだ確かめていない。 */
export function contextOfPresentedWag(
  request: { resource?: string; scope?: string },
  claims: Record<string, unknown>,
): Omit<DecisionContext, 'verified'> {
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
  return {
    iss: text(claims.iss),
    sub: text(claims.sub),
    roles: claims.roles,
    resource: request.resource,
    requestedScope: request.scope ?? text(claims.scope),
  };
}
