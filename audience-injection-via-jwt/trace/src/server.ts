/**
 * 動きの記録を、ブラウザで見るためのサーバー（npm run trace）。
 *
 * npm run app1 などが書き出した traces/<アプリ>.html を、http://localhost:4000/<ファイル名> で見せる。/ は記録の一覧である。
 * 開くたびに traces/ を読み直すので、アプリを動かし直したら、ブラウザで再読み込みすると最新の回が見られる。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { html } from 'hono/html';
import { readViewerData, viewerServer } from './viewer.js';

/** 記録のあるディレクトリ（audience-injection-via-jwt/traces/）。各アプリは、自分のパッケージから ../../traces に書き出す。 */
const traces = new URL('../../traces/', import.meta.url);

/** traces/ にある記録のファイル名（app1.html など）。名前の順に並べる。 */
const files = () =>
  existsSync(traces)
    ? readdirSync(traces)
        .filter((file) => file.endsWith('.html'))
        .sort()
    : [];
const read = (file: string) => readFileSync(new URL(file, traces), 'utf8');

const app = new Hono();

// 記録は動かすたびに書き換わるので、ブラウザにキャッシュさせない。
app.use(async (c, next) => {
  await next();
  c.header('cache-control', 'no-store');
});

app.get('/', (c) => {
  const runs = files().map((file) => ({ file, data: readViewerData(read(file)) }));
  const items = runs.map(({ file, data }) => {
    const verdict = data?.events.find((event) => event.kind === 'verdict');
    const result =
      verdict?.kind === 'verdict'
        ? html`<span class="${verdict.ok ? 'ok' : 'ng'}">${verdict.ok ? '✔ 期待どおり' : '✘ 期待と違う'}</span>・`
        : '';
    const when = data === undefined ? '' : `${new Date(data.generatedAt).toLocaleString('ja-JP')} に記録`;
    return html`<li><a href="/${file}">${data?.title ?? file}</a><div class="sub">${data?.about?.source ?? ''}</div><div class="sub">${result}${when}</div></li>`;
  });
  return c.html(html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>動きの記録</title>
<style>
  :root { color-scheme: light dark; font: 15px/1.7 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif; }
  body { max-width: 760px; margin: 32px auto; padding: 0 20px; }
  h1 { margin: 0 0 12px; font-size: 18px; }
  ul { margin: 0; padding: 0; list-style: none; }
  li { padding: 8px 0; border-top: 1px solid #8884; }
  a { font-weight: 600; }
  .sub { color: #888; font-size: 13px; }
  .ok { color: #2da44e; }
  .ng { color: #e5534b; }
</style>
</head>
<body>
<h1>動きの記録</h1>
${items.length === 0 ? html`<p>まだ記録がない。<code>npm run app1</code> などを動かすと、ここに並ぶ。</p>` : html`<ul>${items}</ul>`}
<p class="sub">アプリを動かし直したら、再読み込みすると最新の回が見られる。</p>
</body>
</html>`);
});

app.get('/:file{[A-Za-z0-9_-]+\\.html}', (c) => {
  const file = c.req.param('file');
  if (!files().includes(file)) return c.text(`記録がない: /${file}（npm run app1 などを動かすと、traces/ に書き出される）`, 404);
  return c.html(read(file));
});

serve({ fetch: app.fetch, port: Number(new URL(viewerServer).port) }, () => {
  console.log(`動きの記録を見るサーバー: ${viewerServer}/\n（開くたびに traces/ を読み直す。アプリを動かし直したら、ブラウザで再読み込みする）`);
});
