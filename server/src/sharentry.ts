import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sharentryDiarySchema, sharentryForwardSchema, type ActivityardCommonItem, type ActivityardCommonItemWithSource } from './utils/zod-schemas.ts';
import { tg_send } from './utils/tgbot.ts';
import { bsky_send } from './utils/send2.ts';
import { expandTco, x_spider } from './spiders/x.ts';
import { bili_videtail_spider } from './spiders/bili.ts';
import { ld_spider } from './spiders/linuxdo.ts';
import { qq_kyak_spider, qq_pd_spider } from './spiders/qq.ts';
import { zhihu_spider } from './spiders/zhihu.ts';

export const sharentry = new Hono<{ Bindings: Env }>();

const tg_url = (chat: string | undefined, id: number) => {
    if (!chat || id <= 0) return '';
    if (chat.startsWith('@')) return `https://t.me/${chat.slice(1)}/${id}`;
    if (chat.startsWith('-100')) return `https://t.me/c/${chat.slice(4)}/${id}`;
    return '';
};

async function remember(env: Env, item: ActivityardCommonItem) {
    const items = (await env.MONITO_KV.get('activityard_common_items', 'json') as ActivityardCommonItemWithSource[] | null) ?? [];
    items.push({ ...item, source: 'diary' });
    const max = (await env.MONITO_KV.get('max_activityard', 'json') as number | null) ?? 20;
    await env.MONITO_KV.put('activityard_common_items', JSON.stringify(max > 0 ? items.slice(-max) : []));
};

sharentry.post(
    '/diary',
    zValidator('json', sharentryDiarySchema, (r, c) => {
        if (!r.success) return c.json({ error: r.error.issues }, 400);
    }),
    async (c) => {
        const req = c.req.valid('json');
        const auths = (await c.env.MONITO_KV.get('auths', 'json') as Record<string, string> | null) ?? {};

        let item: ActivityardCommonItem;
        if ('x_url' in req) {
            const { activityard, tg_msg_id } = await x_spider(c.env, auths, req.x_url, req.target.includes('tg') ? 'diary' : 'none');
            item = activityard;
            let bsky_url = '';
            if (req.target.includes('bsky')) {
                try {
                    bsky_url = (await bsky_send(c.env, auths, [item.desc, item.url].filter(Boolean).join('\n\n'), item.img ?? [], c.req.url)).url;
                } catch (err) {
                    console.error('bsky_send failed:', err);
                };
            };
            item.url = item.url || bsky_url || tg_url(auths.tg_diary, tg_msg_id) || '';
        } else {
            let tg_img: string[] = [];
            let tg_msg_id = -1;
            if (req.target.includes('tg')) {
                try {
                    const sent = await tg_send(c.env, auths, 'diary', req.text, req.img ?? []);
                    tg_img = sent.img;
                    tg_msg_id = sent.message_id;
                } catch (err) {
                    console.error('tg_send failed:', err);
                };
            };
            let bsky: { url: string; img: string[] } | null = null;
            if (req.target.includes('bsky')) {
                try {
                    bsky = await bsky_send(c.env, auths, req.text, req.img ?? [], c.req.url);
                } catch (err) {
                    console.error('bsky_send failed:', err);
                };
            };
            const img = tg_img.length ? tg_img : bsky?.img ?? [];
            item = {
                url: bsky?.url || tg_url(auths.tg_diary, tg_msg_id) || '',
                desc: req.text,
                id: crypto.randomUUID(),
                grab_at: Date.now(),
                ...(img.length ? { img } : {}),
            };
        };
        await remember(c.env, item);
        return c.json(item);
    }
);

const hostOf = (url: string) => {
    try {
        const parsed = new URL(url);
        return /^https?:$/.test(parsed.protocol) ? parsed.hostname.toLowerCase() : '';
    } catch { return ''; };
};
const forwardText = (title: string | undefined, desc: string, url: string) => [title, desc, url].filter(Boolean).join('\n\n');
sharentry.post(
    '/forward',
    zValidator('json', sharentryForwardSchema, (r, c) => {
        if (!r.success) return c.json({ error: r.error.issues }, 400);
    }),
    async (c) => {
        const req = c.req.valid('json');
        try {
            const auths = (await c.env.MONITO_KV.get('auths', 'json') as Record<string, string> | null) ?? {};
            if (req.parsed) {
                await tg_send(c.env, auths, 'forward', forwardText(req.title, req.desc, req.url), req.img ?? []);
                return c.json({ ok: true });
            };
            const url = await expandTco(req.url.trim());
            const host = hostOf(url);
            if (/(^|\.)(bilibili\.com|b23\.tv|bili2233\.cn)$/.test(host) || /^BV[0-9A-Za-z]{10}$/.test(url)) {
                await bili_videtail_spider(c.env, auths, url);
            } else if (host === 'qzone.qq.com' || host.endsWith('.qzone.qq.com')) {
                await qq_kyak_spider(c.env, auths, url);
            } else if (host === 'pd.qq.com') {
                await qq_pd_spider(c.env, auths, url);
            } else if (host === 'x.com' || host === 'twitter.com' || host.endsWith('.x.com') || host.endsWith('.twitter.com')) {
                await x_spider(c.env, auths, url, 'forward');
            } else if (host === 'zhihu.com' || host.endsWith('.zhihu.com')) {
                await zhihu_spider(c.env, auths, url);
            } else if (host === 'linux.do' || host.endsWith('.linux.do')) {
                const topic = new URL(url).pathname.match(/^\/t\/(?:(\d+)|[^/]+\/(\d+))(?:\/|$)/);
                const id = topic?.[1] ?? topic?.[2];
                if (id) await ld_spider(c.env, auths, id);
                else await tg_send(c.env, auths, 'forward', url);
            } else {
                await tg_send(c.env, auths, 'forward', url === req.url.trim() ? req.url : url);
            };
            return c.json({ ok: true });
        } catch (err) {
            console.error('sharentry forward failed:', err);
            return c.json({ ok: false });
        };
    }
);
