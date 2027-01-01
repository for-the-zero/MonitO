import { tg_send } from '../utils/tgbot.ts';
import type { ActivityardCommonItem } from '../utils/zod-schemas';

export type XTarget = 'none' | 'diary' | 'share';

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
        const res = await fetch(url, { headers });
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
    const data = await getJson<{ status?: FxStatus; thread?: FxStatus[] }>(`https://api.fxtwitter.com/2/thread/${id}`);
    const focal = data?.status;
    if (!focal?.text) return null;

    const all = data?.thread ?? [];
    const start = all.findIndex((t) => t.id === focal.id);
    const author = focal.author?.id ?? focal.author?.screen_name;
    const replies: FxStatus[] = [];
    for (const t of start < 0 ? [] : all.slice(start + 1)) {
        if (!t.text || (t.author?.id ?? t.author?.screen_name) !== author) break;
        replies.push(t);
    };

    const chain = [focal, ...replies];
    const img = chain.flatMap((t) => photos(t.media));
    return {
        url: focal.url ?? '',
        desc: chain.map((t) => t.text).join('\n\n'),
        ...(img.length ? { img } : {}),
        publish_at: focal.created_timestamp ? focal.created_timestamp * 1000 : undefined,
    };
};

async function fromApiSh(id: string, key: string): Promise<Fetched | null> {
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
            console.error('tg_send failed:', err);
        };
    };

    const activityard = !tweet ? base : { ...base, ...tweet, url: tweet.url || url, ...(img?.length ? { img } : {}) };
    return { activityard, tg_msg_id };
}
