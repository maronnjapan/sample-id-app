import express from 'express';
import cookieParser from 'cookie-parser';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PORT = Number(process.env.PORT ?? 3333);
const ROOT = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = join(ROOT, 'views', 'index.html');
const CALLBACK_TEMPLATE_PATH = join(ROOT, 'views', 'callback.html');

/** ボディの読み込み上限（1MB） */
const BODY_LIMIT = 1_000_000;

/** アクセスするたびに増える値。SSRされていることを分かりやすくするためのもの */
let visitCount = 0;

const app = express();

/** 解析前のボディをそのまま残しておく（「生のボディ」の表示に使う） */
function keepRawBody(req, res, buf) {
  req.rawBody = buf;
}

// Content-Type に応じて express がボディを req.body に入れてくれる。
// 上から順に試され、どれかが処理したら残りは素通りする。
app.use(express.json({ limit: BODY_LIMIT, type: ['application/json', '*/*+json'], verify: keepRawBody }));
app.use(express.urlencoded({ limit: BODY_LIMIT, extended: true, verify: keepRawBody }));
app.use(express.text({ limit: BODY_LIMIT, type: 'text/*', verify: keepRawBody }));
// 上記以外（multipart など）は解析せず Buffer のまま受け取る
app.use(express.raw({ limit: BODY_LIMIT, type: '*/*', verify: keepRawBody }));

// Cookie ヘッダーを req.cookies に分解する（g_csrf_token の照合などに使う）
app.use(cookieParser());

/** HTMLに値を差し込む前のエスケープ */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** {{key}} を data の値で置き換える。key が無い場合は空文字にする */
function render(template, data) {
  return template.replaceAll(/\{\{(\w+)\}\}/g, (_, key) => data[key] ?? '');
}

/** 日時を日本時間の読みやすい文字列にする */
function formatDateTime(date) {
  return new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Tokyo',
  }).format(date);
}

/** ページに渡すデータを組み立てる */
 function buildViewData(path) {
  visitCount += 1;

  const items = [
    'HTMLはビルドせず、リクエストのたびにサーバーで組み立てています',
    `ポート ${PORT} で待ち受けています`,
    'ページを再読み込みすると時刻とアクセス回数が変わります',
  ];

  return {
    title: 'SSR Sample App',
    heading: 'サーバーサイドレンダリングのサンプル',
    message: 'このページはリクエストを受けた時点でサーバー側で生成されました。',
    renderedAt: escapeHtml(formatDateTime(new Date())),
    visitCount: escapeHtml(`${visitCount} 回目`),
    path: escapeHtml(path),
    nodeVersion: escapeHtml(process.version),
    nonce:crypto.randomUUID(),
    items: items.map((item) => `<li>${escapeHtml(item)}</li>`).join('\n        '),
  };
}

/** 解析済みのオブジェクト（req.query / req.body）をキーと値の組にする */
function toEntries(value) {
  // raw（Buffer）や text（文字列）は分解できないので、生のボディだけ表示する
  if (value === undefined || value === null || Buffer.isBuffer(value) || typeof value !== 'object') {
    return [];
  }
  if (Array.isArray(value)) {
    return [['(ルート)', JSON.stringify(value)]];
  }
  return Object.entries(value).map(([key, item]) => [
    key,
    typeof item === 'string' ? item : JSON.stringify(item),
  ]);
}

/** ボディの形式を日本語で説明する */
function describeBody(req, raw, parseError) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();

  if (raw.length === 0) return 'ボディなし';
  if (parseError) return `解析できませんでした（${type}）`;
  if (req.is('json')) return `JSON（${type}）`;
  if (req.is('urlencoded')) return `フォーム（${type}）`;
  if (req.is('text/*')) return `テキスト（${type}）`;
  return type ? `分解には未対応の形式（${type}）` : 'Content-Type が指定されていません';
}

/** rawHeaders（名前と値が交互に入る配列）をキーと値の組に直す */
function headerEntries(rawHeaders) {
  const entries = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    entries.push([rawHeaders[i], rawHeaders[i + 1]]);
  }
  return entries;
}

/** 見出しと表をひとつのセクションにする */
function toSection(title, entries) {
  return [
    `<h2>${escapeHtml(title)}</h2>`,
    '            <table>',
    '                <tbody>',
    `                    ${toRows(entries)}`,
    '                </tbody>',
    '            </table>',
  ].join('\n');
}

/** 生のボディを表示するセクション */
function toRawSection(raw) {
  return `<h2>生のボディ</h2>\n            <pre>${raw.length > 0 ? escapeHtml(raw.toString('utf-8')) : '（空）'}</pre>`;
}

/** キーと値の組を表の行にする */
function toRows(entries) {
  if (entries.length === 0) {
    return '<tr><td class="empty" colspan="2">（なし）</td></tr>';
  }
  return entries
    .map(([key, value]) => `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join('\n                    ');
}

app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

const base64UrlDecode = (str) => {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

/** /callback が受け取ったリクエストの中身をページにして返す */
async function renderCallback(req, res, parseError) {
  const raw = req.rawBody ?? Buffer.alloc(0);
  console.log(req.body)
  console.log(req.cookies)
  console.log(req.headers)
  const idToken = req.body.credential
  const clientId = req.body.client_id
  const csrfTokenInCookie = req.cookies['g_csrf_token']
  const csrfTokenInBody = req.body['g_csrf_token']
  if (csrfTokenInCookie !== csrfTokenInBody) {
    res.status(400).send('CSRF token mismatch')
    return
  }

  const jwksResponse = await fetch('https://www.googleapis.com/oauth2/v3/certs')
  const jwks = await jwksResponse.json()
  const { keys } = jwks
  const key = keys[0]
  const importKey = await crypto.subtle.importKey(
    'jwk',
    key,
   { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ['verify']
  )

  const enc = new TextEncoder();
  const verified = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    importKey,
    base64UrlDecode(idToken.split('.')[2]),
    enc.encode(`${idToken.split('.')[0]}.${idToken.split('.')[1]}`)
  )

  if (!verified) {
    res.status(400).send('Invalid ID token')
    return
  }

  const payload = idToken.split('.')[1]
  const decodedPayload = Buffer.from(payload, 'base64').toString('utf-8')
  const parsedPayload = JSON.parse(decodedPayload)
  const { aud,iss,exp } = parsedPayload
  if (exp < Date.now() / 1000) {
    res.status(400).send('ID token has expired')
    return
  }
  if ((Array.isArray(aud) && !aud.includes(clientId)) || (typeof aud === 'string' && aud !== clientId)) {
    res.status(400).send('Invalid audience')
    return
  }

  if (!["https://accounts.google.com","accounts.google.com"].includes(iss)) {
    res.status(400).send('Invalid issuer')
    return
  }

  const bodyEntries = toEntries(req.body);

  const cookieEntries = toEntries(req.cookies);
  const headers = headerEntries(req.rawHeaders);

  // GET は認可コードの受け取りのようにクエリが主役なので、先に表示する
  const isGet = req.method === 'GET';
  const sections = [toSection('ボディのパラメータ', bodyEntries)];

  // GET でボディが無いときは、ボディ関連のセクションごと省く
  if (!isGet || raw.length > 0) {
    if (isGet) {
      sections.push(toSection('ボディのパラメータ', bodyEntries));
    }
    sections.push(toRawSection(raw));
  }
  sections.push(toSection('クッキー', cookieEntries));
  sections.push(toSection('ヘッダー', headers));

  console.log(`\n--- ${req.method} ${req.originalUrl} ---`);
  console.log('headers:', req.headers);
  console.log('query:', req.query);
  console.log('cookies:', req.cookies);
  console.log('body:', bodyEntries.length > 0 ? Object.fromEntries(bodyEntries) : raw.toString('utf-8'));

  const template = await readFile(CALLBACK_TEMPLATE_PATH, 'utf-8');
  const html = render(template, {
    title: 'Callback',
    heading: 'コールバックの内容',
    message: `${req.method} で受け取ったパラメータとヘッダーを表示しています。`,
    notice:
      req.method === 'GET' || req.method === 'POST'
        ? ''
        : `<p class="notice">このパスは GET と POST を想定しています（今回は ${escapeHtml(req.method)} で届きました）。</p>`,
    method: escapeHtml(req.method),
    path: escapeHtml(req.originalUrl),
    receivedAt: escapeHtml(formatDateTime(new Date())),
    contentType: escapeHtml(req.headers['content-type'] ?? '(なし)'),
    bodyKind: escapeHtml(describeBody(req, raw, parseError)),
    bodySize: escapeHtml(`${raw.length} バイト`),
    sections: sections.join('\n\n            '),
  });

  res.set('Cache-Control', 'no-store').type('html').send(html);
}

app.all('/callback', (req, res) => renderCallback(req, res));

app.get('/', async (req, res) => {
  // 編集をすぐ反映できるよう、リクエストごとにテンプレートを読み直す
  const template = await readFile(TEMPLATE_PATH, 'utf-8');
  const html = render(template, buildViewData(req.path));

  res.set('Cache-Control', 'no-store').type('html').send(html);
});

app.use((req, res) => {
  res.status(404).type('html').send('<!DOCTYPE html><meta charset="utf-8"><h1>404 Not Found</h1>');
});

// ボディが大きすぎる場合やテンプレートの読み込み失敗など
app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) {
    next(error);
    return;
  }

  // 壊れた JSON が届いたときも中身を確認できるよう、生のボディだけ表示する
  if (error.type === 'entity.parse.failed' && req.path === '/callback') {
    renderCallback(req, res, error).catch(next);
    return;
  }

  const status = error.status ?? error.statusCode ?? 500;
  const detail =
    error.type === 'entity.too.large'
      ? `リクエストボディが大きすぎます（上限 ${BODY_LIMIT} バイト）`
      : status >= 500
        ? 'サーバー側でエラーが発生しました。'
        : error.message;
  res
    .status(status)
    .type('html')
    .send(`<!DOCTYPE html><meta charset="utf-8"><h1>${status}</h1><p>${escapeHtml(detail)}</p>`);
});

const server = app.listen(PORT, () => {
  console.log(`SSR app listening on http://localhost:${PORT}`);
  console.log('停止するには Ctrl+C を押してください。');
});

/** Ctrl+C（SIGINT）や SIGTERM を受けたら、待ち受けを止めてから終了する */
let shuttingDown = false;

function shutdown(signal) {
  // 2回目の Ctrl+C はすぐに終了する
  if (shuttingDown) {
    console.log('強制終了します。');
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`\n${signal} を受け取りました。サーバーを停止します...`);

  server.close(() => {
    console.log('サーバーを停止しました。');
    process.exit(0);
  });

  // keep-alive で開いたままの接続を閉じる（これが無いと close が待ち続ける）
  server.closeAllConnections();

  // 念のため、5秒で終わらない場合は強制終了する
  setTimeout(() => {
    console.error('時間内に停止できなかったため強制終了します。');
    process.exit(1);
  }, 5000).unref();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(signal));
}
