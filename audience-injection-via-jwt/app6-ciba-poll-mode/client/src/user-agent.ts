/**
 * ユーザーの操作を自動にした、ブラウザの代わり。画面を開き、リダイレクトをたどり、フォームを送る。
 *
 * 動きの記録に一つひとつのリクエストを残すため、リダイレクトは自分でたどる（fetch の redirect: 'manual'）。
 * クッキーは、応答の Set-Cookie から覚えて、次のリクエストに付ける。簡単のため、オリジン（ホストとポート）ごとに覚え、
 * 属性は Max-Age=0（消す）のほかは見ない。実際のブラウザは、ポートが違っても同じホストならクッキーを送る。
 * フォームを送るときは、ブラウザと同じく Origin ヘッダーを付ける（生成物は、フォームの送り元を Origin で確かめる）。
 * フォームの値は、返った HTML の <form> から読む。生成物の画面（hono/jsx）が出す形の HTML だけを相手にする、簡単なものである。
 */
import type { Actor } from '@aud-sample/trace';

/** HTML の中のフォーム。 */
export interface Form {
  /** 送り先（絶対 URL） */
  action: string;
  method: string;
  /** 入力欄と隠し項目の名前と値 */
  fields: Record<string, string>;
  /** 名前のあるボタン（name と value を送る） */
  buttons: { name: string; value: string; text: string }[];
}

export interface UserAgent {
  /** 画面を開く（GET）。 */
  open(url: string, intent: string | string[]): Promise<Response>;
  /** 応答がリダイレクトなら、Location を開く（GET）。リダイレクトでなければ例外を投げる。 */
  follow(response: Response, intent: string | string[]): Promise<Response>;
  /** 応答の HTML を読み、フォームを取り出す。 */
  read(response: Response): Promise<{ html: string; forms: Form[] }>;
  /** フォームを送る。`values` は、入力欄に入れる値と、押すボタンの name と value。 */
  submit(form: Form, values: Record<string, string>, intent: string | string[]): Promise<Response>;
}

export function createUserAgent(actor: Actor): UserAgent {
  /** オリジンごとの、クッキーの名前と値。 */
  const cookies = new Map<string, Map<string, string>>();

  async function send(url: string, intent: string | string[], form?: URLSearchParams): Promise<Response> {
    const { origin } = new URL(url);
    const headers = new Headers();
    const jar = cookies.get(origin);
    if (jar !== undefined && jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    if (form !== undefined) {
      headers.set('content-type', 'application/x-www-form-urlencoded');
      headers.set('origin', origin);
    }
    const response = await actor.fetch(url, {
      method: form === undefined ? 'GET' : 'POST',
      headers,
      ...(form === undefined ? {} : { body: form }),
      redirect: 'manual',
      intent,
    });
    for (const cookie of response.headers.getSetCookie()) remember(origin, cookie);
    return response;
  }

  function remember(origin: string, setCookie: string): void {
    const [pair, ...attributes] = setCookie.split(';');
    const index = pair.indexOf('=');
    const name = pair.slice(0, index).trim();
    const jar = cookies.get(origin) ?? new Map<string, string>();
    cookies.set(origin, jar);
    if (attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))) jar.delete(name);
    else jar.set(name, pair.slice(index + 1).trim());
  }

  return {
    open: (url, intent) => send(url, intent),

    async follow(response, intent) {
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || location === null) {
        throw new Error(`${response.url} はリダイレクトではなく ${response.status} を返した: ${await response.text()}`);
      }
      return send(new URL(location, response.url).href, intent);
    },

    async read(response) {
      const html = await response.text();
      if (response.status !== 200) throw new Error(`${response.url} が 200 ではなく ${response.status} を返した: ${html}`);
      return { html, forms: formsOf(html, response.url) };
    },

    submit(form, values, intent) {
      return send(form.action, intent, new URLSearchParams({ ...form.fields, ...values }));
    },
  };
}

/** HTML の中のフォームを取り出す。 */
function formsOf(html: string, base: string): Form[] {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].map(([, attributes, inner]) => {
    const form = attributesOf(attributes);
    const fields: Record<string, string> = {};
    for (const [, input] of inner.matchAll(/<input\b([^>]*)>/gi)) {
      const { name, value = '' } = attributesOf(input);
      if (name !== undefined) fields[name] = value;
    }
    const buttons: Form['buttons'] = [];
    for (const [, button, text] of inner.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const { name, value = '' } = attributesOf(button);
      if (name !== undefined) buttons.push({ name, value, text: text.trim() });
    }
    return { action: new URL(form.action ?? base, base).href, method: (form.method ?? 'get').toUpperCase(), fields, buttons };
  });
}

/** タグの属性（name="value" の形だけ）。値の文字参照は戻す。 */
function attributesOf(text: string): Record<string, string | undefined> {
  const attributes: Record<string, string> = {};
  for (const [, name, value] of text.matchAll(/([\w-]+)="([^"]*)"/g)) {
    attributes[name.toLowerCase()] = value
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }
  return attributes;
}
