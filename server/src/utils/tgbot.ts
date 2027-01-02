import { decode } from 'html-entities';
import { 
    paginateTelegraphNodes, renderPlain, renderTelegraphFigures, renderTelegraphNodes, renderTelegramHtml, splitTelegramHtml, telegraphBytes, telegramHtmlVisibleLength, truncateTelegramHtml,
    type RichMessage, type TelegraphNode,
} from './rich.ts';

export type TgKind = 'diary' | 'forward' | 'activity';

interface TgMessage { message_id: number; photo?: { file_id: string }[]; }
interface Media { type: 'photo'; media: string; caption?: string; parse_mode?: string; }
interface TgResponse<T> { ok?: boolean; description?: string; error?: string; result?: T; parameters?: { retry_after?: number }; }

const CAPTION_MAX = 1024; // sendPhoto / sendMediaGroup 的 caption 上限
const TEXT_MAX = 4096; // sendMessage 的 text 上限
const NORMAL_MAX = 4000; // 富文本不超过该长度时用普通消息，超过转 Telegraph
const SLICE_MAX = 1024; // 普通消息切片长度，同时适配相册 caption 上限
const ALBUM_MAX = 10; // sendMediaGroup 一次最多 10 张

export const tgLimit = (imgCount: number) => imgCount ? CAPTION_MAX : TEXT_MAX;

const redact = (s: string, secrets: string[] = []) => {
    let out = s.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot***');
    for (const secret of secrets) if (secret) out = out.split(secret).join('***');
    return out;
};

async function post<T>(url: string, body: FormData | Record<string, unknown>, secrets: string[] = []): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await postOnce<T>(url, body, secrets);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const wait = Number(msg.match(/FLOOD_WAIT_(\d+)/i)?.[1] ?? 0);
            if (!wait || attempt >= 2 || wait > 30) throw err;
            await new Promise((r) => setTimeout(r, wait * 1000 + 500));
        };
    };
};

async function postOnce<T>(url: string, body: FormData | Record<string, unknown>, secrets: string[] = []): Promise<T> {
    const safeUrl = redact(url, secrets);
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            ...(body instanceof FormData
                ? { body }
                : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(60_000),
        });
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`${safeUrl}: ${redact(msg, secrets)}`);
    };
    const text = await res.text();
    let data: TgResponse<T> | null = null;
    try { data = JSON.parse(text) as TgResponse<T>; } catch {};
    if (!res.ok || !data?.ok) {
        const detail = data?.description ?? data?.error ?? text.slice(0, 300);
        const err = new Error(redact(`${safeUrl}: ${res.status} ${detail}`, secrets)) as Error & { retryAfter?: number };
        if (typeof data?.parameters?.retry_after === 'number') err.retryAfter = data.parameters.retry_after;
        throw err;
    };
    return data.result as T;
};

export const viaProxy = (env: Env, url: string) => env.API_PROXY_BASE ? `${env.API_PROXY_BASE.replace(/\/$/, '')}/${url}` : url;
async function tg<T>(env: Env, method: string, body: FormData | Record<string, unknown>): Promise<T> {
    if (!env.TG_BOT) throw new Error('missing env.TG_BOT');
    const url = viaProxy(env, `https://api.telegram.org/bot${env.TG_BOT}/${method}`);
    for (let attempt = 0; ; attempt++) {
        try {
            return await post<T>(url, body, env.TG_BOT ? [env.TG_BOT] : []);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const retryAfter = (err as { retryAfter?: number }).retryAfter ?? Number(msg.match(/retry after (\d+)/i)?.[1] ?? 0);
            const limited = (err as { retryAfter?: number }).retryAfter !== undefined || /\b429\b|retry after/i.test(msg);
            if (!limited || attempt >= 2 || retryAfter > 20) throw err;
            await new Promise((r) => setTimeout(r, retryAfter ? retryAfter * 1000 : 1000));
        };
    };
};

function toBlob(src: string): Blob {
    const comma = src.indexOf(',');
    if (comma < 0) throw new Error('invalid data URL');
    const meta = src.slice(5, comma);
    const payload = src.slice(comma + 1);
    const mime = meta.split(';')[0] || 'application/octet-stream';
    const bytes = /;base64/i.test(meta)
        ? Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
        : new TextEncoder().encode(decodeURIComponent(payload));
    return new Blob([bytes], { type: mime });
};

function checkImageSrc(src: string) {
    if (!/^data:/i.test(src) && !/^https?:\/\//i.test(src)){
        throw new Error('invalid image url');
    };
};
async function sendPhoto(env: Env, chat: string, src: string, caption?: string, parseMode?: string, replyTo?: number): Promise<TgMessage[]> {
    checkImageSrc(src);
    if (!/^data:/i.test(src)) {
        return [await tg(env, 'sendPhoto', {
            chat_id: chat,
            photo: src,
            ...(caption !== undefined ? { caption } : {}),
            ...(parseMode ? { parse_mode: parseMode } : {}),
            ...(replyTo ? { reply_to_message_id: replyTo } : {}),
        })];
    };
    const fd = new FormData();
    fd.set('chat_id', chat);
    if (caption !== undefined) fd.set('caption', caption);
    if (parseMode) fd.set('parse_mode', parseMode);
    if (replyTo) fd.set('reply_to_message_id', String(replyTo));
    fd.set('photo', toBlob(src), 'img');
    return [await tg(env, 'sendPhoto', fd)];
};

async function sendAlbum(env: Env, chat: string, srcs: string[], caption?: string, parseMode?: string, replyTo?: number): Promise<TgMessage[]> {
    const fd = new FormData();
    fd.set('chat_id', chat);
    if (replyTo) fd.set('reply_to_message_id', String(replyTo));
    const media = srcs.map((src, i) => {
        checkImageSrc(src);
        const item: Media = { type: 'photo', media: src };
        if (i === 0 && caption) {
            item.caption = caption;
            if (parseMode) item.parse_mode = parseMode;
        };
        if (/^data:/i.test(src)) {
            fd.set(`file${i}`, toBlob(src), `file${i}`);
            item.media = `attach://file${i}`;
        };
        return item;
    });
    fd.set('media', JSON.stringify(media));
    return tg(env, 'sendMediaGroup', fd);
};

type TgNode = TelegraphNode;
const PAGE_BYTES = 60_000;
const pBytes = (p: string) => telegraphBytes({ tag: 'p', children: [p] });

export function maxPrefix(text: string, maxBytes: number): number {
    const cps = Array.from(text);
    let lo = 0;
    let hi = cps.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (pBytes(cps.slice(0, mid).join('')) <= maxBytes) lo = mid;
        else hi = mid - 1;
    };
    return cps.slice(0, lo).join('').length;
};
export function splitPages(text: string, firstReserve = 0): string[][] {
    const pages: string[][] = [];
    let cur: string[] = [];
    let bytes = 0;
    const flush = () => {
        if (cur.length) { pages.push(cur); cur = []; bytes = 0; };
    };
    for (const p of text.split(/\n+/).filter(Boolean)) {
        let rest = p;
        while (rest) {
            const budget = pages.length === 0 ? Math.max(1, PAGE_BYTES - firstReserve) : PAGE_BYTES;
            const room = budget - bytes;
            const whole = pBytes(rest);
            if (whole <= room) {
                cur.push(rest);
                bytes += whole;
                break;
            };
            const cut = maxPrefix(rest, room);
            if (cut > 0) {
                const part = rest.slice(0, cut);
                cur.push(part);
                bytes += pBytes(part);
                rest = rest.slice(cut);
            } else if (!cur.length) {
                const cp = Array.from(rest)[0] ?? rest[0];
                cur.push(cp);
                bytes += pBytes(cp);
                rest = rest.slice(cp.length);
            };
            flush();
        };
    };
    flush();
    return pages.length ? pages : [[]];
};

async function telegraphToken(env: Env, auths: Record<string, string>): Promise<string> {
    let token = auths.telegraph || await env.MONITO_KV.get('telegraph');
    if (!token) {
        token = (await post<{ access_token: string }>(viaProxy(env, 'https://api.telegra.ph/createAccount'), { short_name: 'monito' })).access_token;
        await env.MONITO_KV.put('telegraph', token);
    };
    return token;
};

async function telegraph(env: Env, auths: Record<string, string>, text: string, img: string[] = []): Promise<string> {
    const token = await telegraphToken(env, auths);
    const sourceMatch = text.match(/\n\n(https?:\/\/\S+)\s*$/);
    const sourceUrl = sourceMatch?.[1] ?? '';
    const body = sourceMatch ? text.slice(0, sourceMatch.index) : text;
    const baseTitle = truncate((body.split(/\n+/).find(Boolean) ?? 'monito').replace(/\s+/g, ' ').trim(), 100) || 'monito';
    const figures: TgNode[] = img
        .filter((u) => /^https?:\/\//i.test(u))
        .map((src) => ({ tag: 'figure', children: [{ tag: 'img', attrs: { src } }] }));
    const figuresBytes = figures.length ? telegraphBytes(figures) : 0;
    const pages = splitPages(body, figuresBytes + 2000);
    const urls: string[] = [];
    let nextUrl = '';
    let firstUrl = '';
    let firstPath = '';
    let firstTitle = '';
    let firstNodes: TgNode[] = [];
    for (let i = pages.length - 1; i >= 0; i--) {
        const nodes: TgNode[] = pages[i].map((p) => ({ tag: 'p', children: [p] }));
        if (i === 0 && figures.length) nodes.push(...figures);
        if (nextUrl) {
            nodes.push({ tag: 'p', children: ['下一页：', { tag: 'a', attrs: { href: nextUrl }, children: [nextUrl] }] });
        } else if (sourceUrl) {
            nodes.push({ tag: 'hr' });
            nodes.push({ tag: 'p', children: ['原文链接：', { tag: 'a', attrs: { href: sourceUrl }, children: [sourceUrl] }] });
        };
        const title = pages.length > 1 ? `${baseTitle} (${i + 1}/${pages.length})` : baseTitle;
        const page = await post<{ url: string; path?: string }>(viaProxy(env, 'https://api.telegra.ph/createPage'), {
            access_token: token,
            title,
            content: nodes,
        });
        urls[i] = page.url;
        if (i === 0) {
            firstUrl = page.url;
            firstPath = page.path ?? decodeURIComponent(new URL(page.url).pathname.slice(1));
            firstTitle = title;
            firstNodes = nodes;
        };
        nextUrl = page.url;
    };
    if (pages.length > 1) {
        const toc: TgNode[] = [
            { tag: 'h3', children: ['目录'] },
            {
                tag: 'ul',
                children: urls.map((u, idx) => ({
                    tag: 'li',
                    children: [{ tag: 'a', attrs: { href: u }, children: [`第 ${idx + 1} 页`] }],
                })),
            },
            { tag: 'hr' },
        ];
        try {
            await post(viaProxy(env, 'https://api.telegra.ph/editPage'), {
                access_token: token,
                path: firstPath,
                title: firstTitle,
                content: [...toc, ...firstNodes],
            });
        } catch (err) {
            console.error('telegraph editPage failed:', err);
        };
    };
    return firstUrl;
};

async function telegraphRich(env: Env, auths: Record<string, string>, message: RichMessage, img: string[] = []): Promise<string> {
    const token = await telegraphToken(env, auths);
    let figures = renderTelegraphFigures(img);
    let figuresBytes = figures.length ? telegraphBytes(figures) : 0;
    if (figuresBytes > PAGE_BYTES - 2000) { figures = []; figuresBytes = 0; };
    const bodyNodes = renderTelegraphNodes(message.doc, { includeImages: false });
    let pages = paginateTelegraphNodes(bodyNodes, figuresBytes + 2000, PAGE_BYTES);
    if (pages.length > 1) {
        for (let i = 0; i < 3; i++) {
            const reserve = figuresBytes + 2000 + pages.length * 260;
            const next = paginateTelegraphNodes(bodyNodes, reserve, PAGE_BYTES);
            if (next.length <= pages.length) { pages = next; break; };
            pages = next;
        };
    };
    const plain = renderPlain(message.doc);
    const sourceUrl = message.sourceUrl && /^https?:\/\//i.test(message.sourceUrl) ? message.sourceUrl : '';
    const baseTitle = truncate((message.title || plain.split(/\n+/).find(Boolean) || 'monito').replace(/\s+/g, ' ').trim(), 100) || 'monito';
    const urls: string[] = [];
    let nextUrl = '';
    let firstUrl = '';
    let firstPath = '';
    let firstTitle = '';
    let firstNodes: TgNode[] = [];
    for (let i = pages.length - 1; i >= 0; i--) {
        const nodes: TgNode[] = [...pages[i]];
        if (i === 0 && figures.length) nodes.push(...figures);
        if (nextUrl) {
            nodes.push({ tag: 'p', children: ['下一页：', { tag: 'a', attrs: { href: nextUrl }, children: [nextUrl] }] });
        } else if (sourceUrl) {
            nodes.push({ tag: 'hr' });
            nodes.push({ tag: 'p', children: ['原文链接：', { tag: 'a', attrs: { href: sourceUrl }, children: [sourceUrl] }] });
        };
        const title = pages.length > 1 ? `${baseTitle} (${i + 1}/${pages.length})` : baseTitle;
        const page = await post<{ url: string; path?: string }>(viaProxy(env, 'https://api.telegra.ph/createPage'), {
            access_token: token,
            title,
            content: nodes,
        });
        urls[i] = page.url;
        if (i === 0) {
            firstUrl = page.url;
            firstPath = page.path ?? decodeURIComponent(new URL(page.url).pathname.slice(1));
            firstTitle = title;
            firstNodes = nodes;
        };
        nextUrl = page.url;
    };
    if (pages.length > 1) {
        const toc: TgNode[] = [
            { tag: 'h3', children: ['目录'] },
            {
                tag: 'ul',
                children: urls.map((u, idx) => ({
                    tag: 'li',
                    children: [{ tag: 'a', attrs: { href: u }, children: [`第 ${idx + 1} 页`] }],
                })),
            },
            { tag: 'hr' },
        ];
        try {
            await post(viaProxy(env, 'https://api.telegra.ph/editPage'), {
                access_token: token,
                path: firstPath,
                title: firstTitle,
                content: [...toc, ...firstNodes],
            });
        } catch (err) {
            console.error('telegraph editPage failed:', err);
        };
    };
    return firstUrl;
};

function truncate(text: string, max: number): string {
    if (max <= 0) return '';
    let out = '';
    for (const ch of text) {
        if (out.length + ch.length > max) break;
        out += ch;
    };
    return out;
};
function htmlToPlain(text: string): string {
    return decode(text
        .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|h[1-6]|li|blockquote|tr)>/gi, '\n')
        .replace(/<\/(?:td|th)>/gi, ' ')
        .replace(/<li\b[^>]*>/gi, '- ')
        .replace(/<[^>]+>/g, ''))
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
};

function isRichMessage(value: string | RichMessage): value is RichMessage {
    return typeof value === 'object' && value !== null && 'doc' in value && typeof value.doc === 'object';
};

async function sendText(env: Env, chat: string, text: string, parseMode?: string, replyTo?: number): Promise<TgMessage> {
    return tg<TgMessage>(env, 'sendMessage', {
        chat_id: chat,
        text,
        ...(parseMode ? { parse_mode: parseMode } : {}),
        ...(replyTo ? { reply_to_message_id: replyTo } : {}),
    });
};

async function sendImages(env: Env, chat: string, imgs: string[], caption?: string, parseMode?: string, replyTo?: number) {
    const msgs: TgMessage[] = [];
    let lastId = replyTo;
    let idx = 0;
    while (idx < imgs.length) {
        const left = imgs.length - idx;
        let take = Math.min(ALBUM_MAX, left);
        if (left > ALBUM_MAX && left - take === 1) take--;
        const part = imgs.slice(idx, idx + take);
        let received = false;
        try {
            const partMsgs = take === 1
                ? await sendPhoto(env, chat, part[0], idx === 0 ? caption : undefined, idx === 0 ? parseMode : undefined, lastId)
                : await sendAlbum(env, chat, part, idx === 0 ? caption : undefined, idx === 0 ? parseMode : undefined, lastId);
            received = true;
            tgResult(partMsgs);
            if (partMsgs.length !== part.length) throw new Error('incomplete Telegram album result');
            msgs.push(...partMsgs);
            lastId = partMsgs.at(-1)?.message_id ?? lastId;
        } catch (err) {
            if (msgs.length || received) throw Object.assign(new Error('image batch failed after partial send', { cause: err }), { partialSend: true });
            throw err;
        };
        idx += take;
    };
    return { msgs, lastId };
};

function tgResult(msgs: TgMessage[]) {
    if (!msgs.length || msgs.some((msg) => !Number.isInteger(msg?.message_id) || msg.message_id <= 0)) throw new Error('invalid Telegram message result');
    const links = msgs
        .map((msg) => msg.photo?.at(-1)?.file_id)
        .filter((id): id is string => !!id)
        .map((id) => `/tg_img?id=${id}`);
    return { img: links, message_id: msgs[0]?.message_id ?? -1 };
};

async function sendRichNormal(env: Env, chat: string, html: string, imgs: string[]) {
    if (!imgs.length) {
        if (!html) throw new Error('empty message');
        return tgResult([await sendText(env, chat, html, 'HTML')]);
    };
    const chunks = splitTelegramHtml(html, SLICE_MAX);
    const caption = chunks[0] ?? '';
    const rest = chunks.slice(1).join('');
    const msgs: TgMessage[] = [];
    let lastId: number | undefined;
    try {
        const result = await sendImages(env, chat, imgs, caption || undefined, caption ? 'HTML' : undefined);
        msgs.push(...result.msgs);
        lastId = result.lastId;
    } catch (err) {
        if ((err as { partialSend?: boolean })?.partialSend) throw err;
        console.error('send images failed:', err);
        if (!html) throw err;
        const fallbackChunks = splitTelegramHtml(html, NORMAL_MAX);
        for (const chunk of fallbackChunks) {
            const msg = await sendText(env, chat, chunk, 'HTML', lastId);
            msgs.push(msg);
            lastId = msg.message_id;
        };
        if (!fallbackChunks.length) msgs.push(await sendText(env, chat, html, 'HTML'));
        return tgResult(msgs);
    };
    if (rest) {
        for (const chunk of splitTelegramHtml(rest, NORMAL_MAX)) {
            const msg = await sendText(env, chat, chunk, 'HTML', lastId);
            msgs.push(msg);
            lastId = msg.message_id;
        };
    };
    return tgResult(msgs);
};

export async function tg_send(env: Env, auths: Record<string, string>, kind: TgKind, text: string | RichMessage, img: string[] = [], parseMode?: string) {
    const chat = auths[`tg_${kind}`];
    if (!chat) throw new Error(`missing auths['tg_${kind}']`);
    if (isRichMessage(text)) {
        const images = img.length ? img : text.doc.images;
        const fullHtml = renderTelegramHtml(text.doc, { title: text.title, sourceUrl: text.sourceUrl });
        if (telegramHtmlVisibleLength(fullHtml) > NORMAL_MAX) {
            let url: string;
            try {
                url = await telegraphRich(env, auths, text, images);
            } catch (err) {
                console.error('telegraph failed:', err);
                const suffix = '\n\n…';
                const body = truncateTelegramHtml(fullHtml, Math.max(0, NORMAL_MAX - suffix.length)) + suffix;
                return await sendRichNormal(env, chat, body, images);
            };
            const inline = images.filter((src) => /^data:/i.test(src));
            return inline.length ? await sendRichNormal(env, chat, url, inline) : tgResult([await sendText(env, chat, url)]);
        };
        return await sendRichNormal(env, chat, fullHtml, images);
    };

    const limit = tgLimit(img.length);
    const plain = parseMode === 'HTML' ? htmlToPlain(text) : text;
    let body = text;
    let sendImg = img;
    let mode = parseMode;
    if (plain.length > limit) {
        try {
            body = await telegraph(env, auths, plain, img);
            sendImg = img.filter((src) => /^data:/i.test(src));
            mode = undefined;
        } catch (err) {
            console.error('telegraph failed:', err);
            const suffix = '\n\n…';
            if (parseMode === 'HTML') {
                body = truncateTelegramHtml(text, Math.max(0, limit - suffix.length)) + suffix;
                mode = 'HTML';
            } else {
                body = truncate(plain, Math.max(0, limit - suffix.length)) + suffix;
                mode = undefined;
            };
        };
    };
    let msgs: TgMessage[];
    try {
        if (!sendImg.length) {
            if (!body) throw new Error('empty message');
            msgs = [await tg(env, 'sendMessage', { chat_id: chat, text: body, ...(mode ? { parse_mode: mode } : {}) })];
        } else if (sendImg.length === 1) {
            msgs = await sendPhoto(env, chat, sendImg[0], body, mode);
        } else {
            const result = await sendImages(env, chat, sendImg, body, mode);
            msgs = result.msgs;
        };
    } catch (err) {
        if (!sendImg.length || (err as { partialSend?: boolean })?.partialSend) throw err;
        console.error('send images failed:', err);
        msgs = [await sendText(env, chat, body, mode)];
    };
    return tgResult(msgs);
};