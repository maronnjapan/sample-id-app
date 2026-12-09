/**
 * 全部のロールを一つのプロセスで起動し（ロールごとに別のポート）、WAG の流れを一通り動かす。
 * `--keep` を付けると、終わってもサーバーを止めない。
 */
import { decodeJwt } from 'jose';
import './platform.js';
import './authorization-server.js';
import './resource-server.js';
import { runAgent } from './agent.js';
import { PLATFORM } from './env.js';

/** Platform に Agent を作らせる（§3 の 2）。Platform の利用者（§6.2.1 のチームのメンバー）の操作にあたる。 */
async function createAgent(nickname: string, roles: string[]) {
  const response = await fetch(`${PLATFORM}/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nickname, roles }),
  });
  return (await response.json()) as { id: string; credential: string };
}

// databases-team の役割を持つ Agent を二つ作る。どちらも、認可サーバーには登録していない（§6.2.1）。
for (const nickname of ['Database Migration helper', 'Latency optimizer']) {
  const agent = await createAgent(nickname, ['databases-team']);
  console.log(`\n[${nickname}] ${agent.id}`);
  const { token, tickets } = await runAgent(agent.credential);
  // アクセストークンは、中のクレームを表示する。sub と client_id が Agent を、aud がリソースを指す。
  console.dir({ token: { ...token, access_token: decodeJwt(token.access_token) }, tickets }, { depth: null });
}

// 役割のない Agent は、認可サーバーの方針が何も許可しないので、トークンを得られない（§7）。
const agent = await createAgent('Agent without a role', []);
console.log(`\n[Agent without a role] ${agent.id}`);
console.log(await runAgent(agent.credential).catch((error: Error) => `refused: ${error.message}`));

if (!process.argv.includes('--keep')) process.exit(0);
