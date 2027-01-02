import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sharentryDiarySchema, type ActivityardCommonItem, type ActivityardCommonItemWithSource } from './utils/zod-schemas.ts';
import { tg_send } from './utils/tgbot.ts';
import { bsky_send } from './utils/send2.ts';
import { x_spider } from './spiders/x.ts';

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

sharentry.post('/forward', (c) => {
    return c.text('TODO:', 501);
});
