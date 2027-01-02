import { tg_send } from '../utils/tgbot.ts';
import type { ActivityardCommonItem } from '../utils/zod-schemas';

export type XTarget = 'none' | 'diary' | 'forward';

type Fetched = Pick<ActivityardCommonItem, 'url' | 'desc' | 'img' | 'publish_at'>;

interface FxMedia { type: string; url: string; thumbnail_url?: string; }
interface FxStatus {
    id: string;
    text: string;
    url?: string;
    created_timestamp?: number;
    author?: { id?: string; screen_name?: string };
    media?: { all?: FxMedia[] };
};
interface ApiShMedia { type: string; url?: string; image_original?: string; short_url?: string; }
interface ApiShTweet { id: string; text: string; url?: string; created_at?: string; media?: ApiShMedia[]; }

const STATUS_ID = /\/status(?:es)?\/(\d+)/;

async function getJson<T>(url: string, headers?: HeadersInit): Promise<T | null> {
    try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return null;
        return await res.json() as T;
    } catch {
        return null;
    };
};

const photos = (media?: { all?: FxMedia[] }) =>
    (media?.all ?? [])
        .map((m) => (m.type === 'photo' ? m.url : m.thumbnail_url))
        .filter((u): u is string => !!u);

async function fromFx(id: string): Promise<Fetched | null> {
    try {
        const data = await getJson<{ status?: FxStatus; thread?: FxStatus[] }>(`https://api.fxtwitter.com/2/thread/${id}`);
        const focal = data?.status;
        if (!focal || (!focal.text && !photos(focal.media).length)) return null;

        const all = data?.thread ?? [];
        const start = all.findIndex((t) => t.id === focal.id);
        const author = focal.author?.id ?? focal.author?.screen_name;
        const replies: FxStatus[] = [];
        for (const t of start < 0 ? [] : all.slice(start + 1)) {
            if (!author || (!t.text && !photos(t.media).length) || (t.author?.id ?? t.author?.screen_name) !== author) break;
            replies.push(t);
        };

        const chain = [focal, ...replies];
        const img = chain.flatMap((t) => photos(t.media));
        return {
            url: focal.url ?? '',
            desc: chain.map((t) => t.text).filter(Boolean).join('\n\n'),
            ...(img.length ? { img } : {}),
            publish_at: focal.created_timestamp ? focal.created_timestamp * 1000 : undefined,
        };
    } catch { return null; };
};

async function fromApiSh(id: string, key: string): Promise<Fetched | null> {
    try {
        const tweet = await getJson<ApiShTweet>(`https://api.api.sh/twitter/v1/tweet?url=${id}`, { 'x-api-key': key });
        if (!tweet?.id) return null;
        const media = tweet.media ?? [];
        let text = tweet.text ?? '';
        for (const m of media) if (m.short_url) text = text.replace(m.short_url, '');
        const img = media.map((m) => m.image_original ?? m.url).filter((u): u is string => !!u);
        return {
            url: tweet.url ?? '',
            desc: text.trim(),
            ...(img.length ? { img } : {}),
            publish_at: tweet.created_at ? Date.parse(tweet.created_at) : undefined,
        };
    } catch { return null; };
};

const hostOf = (url: string) => {
    try {
        const parsed = new URL(url);
        return /^https?:$/.test(parsed.protocol) ? parsed.hostname.toLowerCase() : '';
    } catch { return ''; };
};

export async function expandTco(url: string): Promise<string> {
    if (hostOf(url) !== 't.co') return url;
    try {
        const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        const location = res.headers.get('location');
        await res.body?.cancel();
        if (res.status < 300 || res.status >= 400 || !location) return url;
        const expanded = new URL(location.startsWith('//') ? `${new URL(url).protocol}${location}` : location).href;
        return hostOf(expanded) ? expanded : url;
    } catch {
        return url;
    };
};

export async function x_spider(env: Env, auths: Record<string, string>, url: string, target: XTarget): Promise<{ activityard: ActivityardCommonItem; tg_msg_id: number }> {
    const id = url.match(STATUS_ID)?.[1];
    const base: ActivityardCommonItem = { url, desc: '', id: id ?? url, grab_at: Date.now() };

    const tweet = id ? await fromFx(id) ?? (auths['api.sh'] ? await fromApiSh(id, auths['api.sh']) : null) : null;
    const text = [tweet?.desc, url].filter(Boolean).join('\n\n');

    let img = tweet?.img;
    let tg_msg_id = -1;
    if (target !== 'none') {
        try {
            const sent = await tg_send(env, auths, target === 'diary' ? 'diary' : 'forward', text, tweet?.img ?? []);
            if (sent.img.length) img = sent.img;
            tg_msg_id = sent.message_id;
        } catch (err) {
            if (target === 'forward') throw err;
            console.error('tg_send failed:', err);
        };
    };

    const activityard = !tweet ? base : { ...base, ...tweet, url: tweet.url || url, ...(img?.length ? { img } : {}) };
    return { activityard, tg_msg_id };
}
