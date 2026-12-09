/**
 * デモの筋書き。3 つのサーバーが起動している状態で実行する（`npm run demo` が起動してから呼ぶ）。
 *
 * どのロールでもなく、Platform の利用者が Agent を作る操作と、Platform が Agent を起動するところを代わりにする。
 */
import { spawnSync } from 'node:child_process';

const PLATFORM = 'https://localhost:4001';

/**
 * Platform に Agent を作らせ（draft-02 §3 の 2）、その資格情報を渡して Agent のアプリを起動する。
 *
 * @returns Agent のアプリの終了コード。トークンを得てツールを呼べたら 0
 */
async function runAgent(nickname, roles) {
  const response = await fetch(`${PLATFORM}/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nickname, roles }),
  });
  const agent = await response.json();
  console.log(`\n[${nickname}] ${agent.id}`);
  return spawnSync('npm', ['start', '--silent', '--workspace', 'agent'], {
    stdio: 'inherit',
    env: { ...process.env, AGENT_CREDENTIAL: agent.credential },
  }).status;
}

// databases-team の役割を持つ Agent を二つ動かす。どちらも、認可サーバーには登録していない（§6.2.1）。
const allowed = [
  await runAgent('Database Migration helper', ['databases-team']),
  await runAgent('Latency optimizer', ['databases-team']),
];
// 役割のない Agent は、認可サーバーの方針が何も許可しないので、トークンを得られない（§7）。
const refused = await runAgent('Agent without a role', []);

process.exit(allowed.every((status) => status === 0) && refused !== 0 ? 0 : 1);
