import { Hono } from 'hono';
import { sharentryDiarySchema, type ActivityardCommonItem, type ActivityardCommonItemWithSource } from './utils/zod-schemas.ts';
import { tg_send } from './utils/tgbot.ts';
import { x_spider } from './spiders/x.ts';

export const sharentry = new Hono<{ Bindings: Env }>();

async function remember(env: Env, item: ActivityardCommonItem) {
    const items = (await env.MONITO_KV.get('activityard_common_items', 'json') as ActivityardCommonItemWithSource[] | null) ?? [];
    items.push({ ...item, source: 'diary' });
    const max = (await env.MONITO_KV.get('max_activityard', 'json') as number | null) ?? 20;
    await env.MONITO_KV.put('activityard_common_items', JSON.stringify(items.slice(-max)));
};

sharentry.post('/diary', async (c) => {
    const body = sharentryDiarySchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: body.error.issues }, 400);
    const req = body.data;
    if (req.target.includes('bsky')) return c.text('TODO: bsky', 501);
    const auths = (await c.env.MONITO_KV.get('auths', 'json') as Record<string, string> | null) ?? {};

    let item: ActivityardCommonItem;
    if ('x_url' in req) {
        item = await x_spider(c.env, auths, req.x_url, req.target.includes('tg') ? 'diary' : 'none');
    } else {
        const img = req.target.includes('tg') ? (await tg_send(c.env, auths, 'diary', req.text, req.img ?? [])).img : [];
        item = {
            url: '',
            desc: req.text,
            id: crypto.randomUUID(),
            grab_at: Date.now(),
            ...(img.length ? { img } : {}),
        };
    };
    await remember(c.env, item);
    return c.json(item);
});

sharentry.post('/forward', (c) => {
    return c.text('TODO:', 501);
});
