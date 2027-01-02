import { decode } from 'html-entities';
import { viaProxy, tg_send } from '../utils/tgbot.ts';
import type { ActivityardCommonItem } from '../utils/zod-schemas.ts';

interface LdAction {
    topic_id?: number;
    slug?: string;
    title?: string;
    excerpt?: string;
    created_at?: string;
    post_url?: string;
};

interface LdTopic {
    id?: number;
    title?: string;
    slug?: string;
    created_at?: string;
    post_stream?: {
        posts?: {
            post_number?: number;
            cooked?: string;
            raw?: string;
            created_at?: string;
            username?: string;
        }[];
    };
};

const ld_origin = 'https://linux.do';

const stripHtml = (s: string) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export async function ld_activty(env: Env, auths: Record<string, string>): Promise<ActivityardCommonItem[]> {
    const username = auths['ld_username'] ?? '';
    if (!username) return [];
    try {
        const res = await fetch(
            viaProxy(env, `${ld_origin}/user_actions.json?username=${encodeURIComponent(username)}&filter=4`),
            { headers: { accept: 'application/json' } },
        );
        if (!res.ok) return [];
        const data = await res.json() as { user_actions?: LdAction[] };
        const max = (await env.MONITO_KV.get('max_activityard', 'json') as number | null) ?? 20;
        const limit = Math.max(1, Math.floor(max / 4));

        return (data.user_actions ?? [])
            .filter((a) => a.topic_id)
            .slice(0, limit)
            .map((a) => {
                const fallback = `${ld_origin}/t/${a.slug || 'topic'}/${a.topic_id}`;
                let url = fallback;
                try {
                    if (a.post_url) url = new URL(a.post_url, ld_origin).toString();
                } catch {
                    url = fallback;
                };
                const publish_at = a.created_at ? Date.parse(a.created_at) : NaN;
                return {
                    url,
                    desc: stripHtml(a.excerpt || a.title || ''),
                    id: String(a.topic_id),
                    ...(a.title ? { title: decode(a.title) } : {}),
                    ...(Number.isFinite(publish_at) ? { publish_at } : {}),
                    grab_at: Date.now(),
                };
            });
    } catch {
        return [];
    };
};

export async function ld_spider(env: Env, auths: Record<string, string>, id: string | number): Promise<ActivityardCommonItem> {
    const sid = encodeURIComponent(String(id));
    const base: ActivityardCommonItem = { url: `${ld_origin}/t/${sid}`, desc: '', id: String(id), grab_at: Date.now() };
    let item = base;
    try {
        const res = await fetch(
            viaProxy(env, `${ld_origin}/t/${sid}.json`),
            { headers: { accept: 'application/json' } },
        );
        if (res.ok) {
            const topic = await res.json() as LdTopic;
            const posts = topic.post_stream?.posts ?? [];
            const main = posts.find((p) => p.post_number === 1)
                ?? (posts[0]?.post_number == null ? posts[0] : undefined);
            if (topic.title || main) {
                const publish_at = Date.parse(main?.created_at || topic.created_at || '');
                item = {
                    ...base,
                    url: topic.slug ? `${ld_origin}/t/${topic.slug}/${topic.id ?? id}` : base.url,
                    ...(topic.title ? { title: decode(topic.title) } : {}),
                    desc: main?.raw?.trim() || stripHtml(main?.cooked ?? ''),
                    ...(Number.isFinite(publish_at) ? { publish_at } : {}),
                    grab_at: Date.now(),
                };
            };
        };
    } catch {};
    const text = [item.title, item.desc, item.url].filter(Boolean).join('\n\n');
    try {
        await tg_send(env, auths, 'forward', text);
    } catch (err) {
        console.error('tg_send failed:', err);
    };
    return item;
};
