export type TgKind = 'diary' | 'forward' | 'activity';

interface TgMessage { message_id: number; photo?: { file_id: string }[]; }
interface Media { type: 'photo'; media: string; caption?: string; parse_mode?: string; }

const CAPTION_MAX = 1024; // sendPhoto / sendMediaGroup 的 caption 上限
const TEXT_MAX = 4096; // sendMessage 的 text 上限
const ALBUM_MAX = 10; // sendMediaGroup 一次最多 10 张

async function post<T>(url: string, body: FormData | Record<string, unknown>): Promise<T> {
    const res = await fetch(url, {
        method: 'POST',
        ...(body instanceof FormData
            ? { body }
            : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const data = await res.json() as { ok: boolean; description?: string; error?: string; result: T };
    if (!data.ok) throw new Error(`${url}: ${data.description ?? data.error}`);
    return data.result;
};

export const viaProxy = (env: Env, url: string) => env.API_PROXY_BASE ? `${env.API_PROXY_BASE}/${url}` : url;

const tg = <T>(env: Env, method: string, body: FormData | Record<string, unknown>) =>
    post<T>(viaProxy(env, `https://api.telegram.org/bot${env.TG_BOT}/${method}`), body);

function toBlob(src: string): Blob {
    const [meta, b64] = src.split(',');
    return new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: meta.slice(5, meta.indexOf(';')) });
};

async function sendPhoto(env: Env, chat: string, src: string, caption: string, parseMode?: string): Promise<TgMessage[]> {
    if (!src.startsWith('data:')) return [await tg(env, 'sendPhoto', { chat_id: chat, photo: src, caption, ...(parseMode ? { parse_mode: parseMode } : {}) })];
    const fd = new FormData();
    fd.set('chat_id', chat);
    fd.set('caption', caption);
    if (parseMode) fd.set('parse_mode', parseMode);
    fd.set('photo', toBlob(src), 'img');
    return [await tg(env, 'sendPhoto', fd)];
};

async function sendAlbum(env: Env, chat: string, srcs: string[], caption?: string, parseMode?: string): Promise<TgMessage[]> {
    const fd = new FormData();
    fd.set('chat_id', chat);
    const media = srcs.map((src, i) => {
        const item: Media = { type: 'photo', media: src };
        if (i === 0 && caption) {
            item.caption = caption;
            if (parseMode) item.parse_mode = parseMode;
        }
        if (src.startsWith('data:')) {
            fd.set(`file${i}`, toBlob(src), `file${i}`);
            item.media = `attach://file${i}`;
        };
        return item;
    });
    fd.set('media', JSON.stringify(media));
    return tg(env, 'sendMediaGroup', fd);
};

async function telegraph(env: Env, text: string): Promise<string> {
    let token = await env.MONITO_KV.get('telegraph');
    if (!token) {
        token = (await post<{ access_token: string }>(viaProxy(env, 'https://api.telegra.ph/createAccount'), { short_name: 'monito' })).access_token;
        await env.MONITO_KV.put('telegraph', token);
    };
    const page = await post<{ url: string }>(viaProxy(env, 'https://api.telegra.ph/createPage'), {
        access_token: token,
        title: text.slice(0, 100),
        content: text.split(/\n+/).filter(Boolean).map((p) => ({ tag: 'p', children: [p] })),
    });
    return page.url;
};

async function fit(env: Env, text: string, limit: number): Promise<string> {
    if (text.length <= limit) return text;
    const tail = `\n\n全文：${await telegraph(env, text)}`;
    return text.slice(0, limit - tail.length) + tail;
};

export async function tg_send(env: Env, auths: Record<string, string>, kind: TgKind, text: string, img: string[] = [], parseMode?: string) {
    const chat = auths[`tg_${kind}`];
    if (!chat) throw new Error(`missing auths['tg_${kind}']`);

    const body = await fit(env, text, img.length ? CAPTION_MAX : TEXT_MAX);
    let msgs: TgMessage[];
    if (!img.length) {
        msgs = [await tg(env, 'sendMessage', { chat_id: chat, text: body, ...(parseMode ? { parse_mode: parseMode } : {}) })];
    } else if (img.length === 1) {
        msgs = await sendPhoto(env, chat, img[0], body, parseMode);
    } else {
        msgs = [];
        for (let i = 0; i < img.length; i += ALBUM_MAX) {
            msgs.push(...await sendAlbum(env, chat, img.slice(i, i + ALBUM_MAX), i === 0 ? body : undefined, parseMode));
        };
    };

    const links = msgs
        .map((msg) => msg.photo?.at(-1)?.file_id)
        .filter((id): id is string => !!id)
        .map((id) => `/tg_img?id=${id}`);
    return { img: links, message_id: msgs[0].message_id };
};