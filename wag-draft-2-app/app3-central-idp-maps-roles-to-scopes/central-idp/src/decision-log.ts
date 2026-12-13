/**
 * 中央 IdP の判定の記録。トークンリクエストごとに、誰が、どのリソースを求め、何を根拠に、どう判定したかを残す。
 *
 * 記録はメモリーにだけあり、再起動すると消える。管理者は GET /admin/decisions で読む。
 */
import type { GrantBasis } from './policy.js';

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
  console.log(`[decision] ${JSON.stringify(entry)}`);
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
