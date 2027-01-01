import { viaProxy } from './tgbot.ts';

const PDS = 'https://bsky.social';
const TEXT_MAX = 300; // 单帖 300 字素
const IMG_MAX = 4; // 单帖最多 4 图

interface Session { did: string; accessJwt: string; refreshJwt: string; }
interface BlobRef { $type: 'blob'; ref: { $link: string }; mimeType: string; size?: number; }
interface Facet { index: { byteStart: number; byteEnd: number }; features: { $type: 'app.bsky.richtext.facet#link'; uri: string }[]; }

class RpcError extends Error {
    status: number;
    code?: string;
    constructor(method: string, status: number, code?: string, message?: string) {
        super(`bsky ${method}: ${message ?? code ?? status}`);
        this.status = status;
        this.code = code;
    };
};

const isTokenError = (err: unknown) =>
    err instanceof RpcError && (err.status === 401 || err.code === 'ExpiredToken' || err.code === 'InvalidToken');

async function rpc<T>(env: Env, method: string, opts: { json?: unknown; bytes?: { data: Uint8Array; mime: string }; auth?: string }): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts.bytes){
        headers['content-type'] = opts.bytes.mime;
    }else if (opts.json !== undefined){
        headers['content-type'] = 'application/json';
    };
    if (opts.auth){
        headers.authorization = `Bearer ${opts.auth}`;
    };
    const res = await fetch(viaProxy(env, `${PDS}/xrpc/${method}`), {
        method: 'POST',
        headers,
        body: opts.bytes ? opts.bytes.data : opts.json === undefined ? undefined : JSON.stringify(opts.json),
    });
    const text = await res.text();
    let data: (T & { error?: string; message?: string }) | null = null;
    try { data = JSON.parse(text); } catch {};
    if (!res.ok) throw new RpcError(method, res.status, data?.error, data?.message ?? (text || undefined));
    if (!data) throw new RpcError(method, res.status, undefined, 'invalid json response');
    return data;
};

async function toUpload(env: Env, src: string, base?: string): Promise<{ data: Uint8Array; mime: string }> {
    if (src.startsWith('data:')) {
        const comma = src.indexOf(',');
        if (comma < 0){
            throw new Error('invalid data url: missing comma');
        };
        const meta = src.slice(5, comma);
        const payload = src.slice(comma + 1);
        const semi = meta.indexOf(';');
        const mime = semi >= 0 ? meta.slice(0, semi) : meta;
        const isB64 = /;base64$/i.test(meta);
        const data = isB64
            ? Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
            : enc.encode(decodeURIComponent(payload));
        return { data, mime: mime || 'text/plain' };
    };
    const url = src.startsWith('/') && base ? new URL(src, base).href : src;
    const res = await fetch(url.startsWith('http://') ? url : viaProxy(env, url));
    if (!res.ok) throw new Error(`fetch image ${url}: ${res.status}`);
    const mime = (res.headers.get('content-type') ?? 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
    if (!mime.startsWith('image/')) throw new Error(`not an image: ${url} (${mime})`);
    return { data: new Uint8Array(await res.arrayBuffer()), mime };
};

function parseJwt(token?: string): { did: string; exp: number } | null {
    if (!token) return null;
    try {
        const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const p = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='))) as { sub?: string; exp?: number };
        if (typeof p.sub !== 'string' || typeof p.exp !== 'number') return null;
        return { did: p.sub, exp: p.exp };
    } catch {
        return null;
    };
};

async function refresh(env: Env, auths: Record<string, string>): Promise<Session> {
    if (!auths.bsky_refresh_jwt) throw new Error("missing auths['bsky_refresh_jwt']");
    const s = await rpc<Session>(env, 'com.atproto.server.refreshSession', { auth: auths.bsky_refresh_jwt });
    auths.bsky_access_jwt = s.accessJwt;
    auths.bsky_refresh_jwt = s.refreshJwt;
    await env.MONITO_KV.put('auths', JSON.stringify(auths));
    return s;
};

async function login(env: Env, auths: Record<string, string>): Promise<{ did: string; accessJwt: string; reused: boolean }> {
    const info = parseJwt(auths.bsky_access_jwt);
    if (info && info.exp * 1000 > Date.now() + 60_000) {
        return { did: info.did, accessJwt: auths.bsky_access_jwt, reused: true };
    };
    const s = await refresh(env, auths);
    return { did: s.did, accessJwt: s.accessJwt, reused: false };
};

const enc = new TextEncoder();
const URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
const URL_LOOKAHEAD = 2048;

function linkFacets(text: string): Facet[] {
    const facets: Facet[] = [];
    for (const m of text.matchAll(URL_RE)) {
        let uri = m[0].replace(/[.,;:!?'"]+$/, '');
        while (uri.endsWith(')') && (uri.match(/\(/g)?.length ?? 0) < (uri.match(/\)/g)?.length ?? 0)) {
            uri = uri.slice(0, -1);
        };
        const byteStart = enc.encode(text.slice(0, m.index)).byteLength;
        facets.push({
            index: { byteStart, byteEnd: byteStart + enc.encode(uri).byteLength },
            features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
        });
    };
    return facets;
};

const graphemes = (s: string) => [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);

function split(text: string, max: number): string[] {
    if (max <= 0) return [text];
    const g = graphemes(text.replace(/\r\n/g, '\n'));
    if (g.length <= max) return [g.join('')];
    const out: string[] = [];
    let pos = 0;
    while (g.length - pos > max) {
        const end = pos + max;
        let cut = -1;
        for (let i = end - 1; i > pos; i--) {
            if (g[i] === '\n') { cut = i; break; }
        };
        if (cut < 0) {
            cut = end;
            const winG = g.slice(pos, end + URL_LOOKAHEAD);
            const win = winG.join('');
            const pref: number[] = [0];
            for (const gs of winG) pref.push(pref[pref.length - 1] + gs.length);
            const gAt = (cu: number) => {
                let i = 0;
                while (i < pref.length - 1 && pref[i + 1] <= cu) i++;
                return i;
            };
            for (const m of win.matchAll(URL_RE)) {
                const s = gAt(m.index);
                const e = gAt(m.index + m[0].length);
                if (s > 0 && s < max && e > max) { cut = pos + s; break; }
            };
        };
        if (cut <= pos) cut = end; 
        out.push(g.slice(pos, cut).join(''));
        pos = cut;
        while (pos < g.length && g[pos] === '\n' && pos - cut < max) pos++;
    };
    if (pos < g.length) out.push(g.slice(pos).join(''));
    return out;
};

export async function bsky_send(env: Env, auths: Record<string, string>, text: string, img: string[] = [], base?: string) {
    let s = await login(env, auths);
    const authedRpc = async <T>(method: string, opts: Omit<Parameters<typeof rpc>[2], 'auth'>): Promise<T> => {
        try {
            return await rpc<T>(env, method, { ...opts, auth: s.accessJwt });
        } catch (err) {
            if (!s.reused || !isTokenError(err)) throw err;
            s = { ...(await refresh(env, auths)), reused: false };
            return await rpc<T>(env, method, { ...opts, auth: s.accessJwt });
        };
    };
    const chunks = text ? split(text, TEXT_MAX - 11) : [];
    const imgGroups = Array.from({ length: Math.ceil(img.length / IMG_MAX) }, (_, i) => img.slice(i * IMG_MAX, (i + 1) * IMG_MAX));
    const count = Math.max(imgGroups.length, chunks.length);
    if (!count) throw new Error('bsky: nothing to post');
    const posts = Array.from({ length: count }, (_, i) => ({
        imgs: imgGroups[i] ?? [],
        text: chunks[i] ?? '',
    }));
    if (posts.length > 1) {
        posts.forEach((p, i) => {
            const tag = `(${i + 1}/${posts.length})`;
            p.text = p.text ? `${p.text}\n\n${tag}` : tag;
        });
    };

    let root: { uri: string; cid: string } | null = null;
    let parent: { uri: string; cid: string } | null = null;
    let url = '';
    const cdn: string[] = [];
    for (const p of posts) {
        const images: { image: BlobRef; alt: string }[] = [];
        for (const src of p.imgs) {
            const { blob } = await authedRpc<{ blob: BlobRef }>('com.atproto.repo.uploadBlob', { bytes: await toUpload(env, src, base) });
            images.push({ image: blob, alt: '' });
            const fmt = blob.mimeType === 'image/webp' ? 'webp' : 'jpeg';
            cdn.push(`https://cdn.bsky.app/img/feed_fullsize/plain/${s.did}/${blob.ref.$link}@${fmt}`);
        };
        const facets = linkFacets(p.text);
        const r: { uri: string; cid: string } = await authedRpc<{ uri: string; cid: string }>('com.atproto.repo.createRecord', {
            json: {
                repo: s.did,
                collection: 'app.bsky.feed.post',
                record: {
                    $type: 'app.bsky.feed.post',
                    text: p.text,
                    createdAt: new Date().toISOString(),
                    ...(facets.length ? { facets } : {}),
                    ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images } } : {}),
                    ...(root && parent ? { reply: { root, parent } } : {}),
                },
            },
        });
        root ??= r;
        parent = r;
        url ||= `https://bsky.app/profile/${s.did}/post/${r.uri.split('/').pop()}`;
    };
    return { url, img: cdn };
};
