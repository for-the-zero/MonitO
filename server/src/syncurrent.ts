import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { syncurrentUploadSchema } from './utils/zod-schemas';

export const syncurrent = new Hono<{ Bindings: Env }>();

syncurrent.get('/', (c) => c.redirect('/syncurrent/get'));

syncurrent.get('/get', async (c) => {
    const [list, anonymized] = await Promise.all([
        c.env.MONITO_KV.get<syncurrent_upload[]>('syncurrent', 'json'),
        c.env.MONITO_KV.get<string[]>('syncurrent_anonymized', 'json'),
    ]);
    const items = (list ?? []).map(({ device_name, time, current }) => ({
        device_name,
        time,
        ...(anonymized?.includes(current.app_id)
            ? { ...current, app_name: '', app_id: '' }
            : current),
    }));
    if (c.req.query('order') === 'device') {
        const out: syncurrent_get_deviceordered = {};
        for (const { device_name, time, ...current } of items)
            (out[device_name] ??= []).push({ ...current, time });
        return c.json(out);
    };
    const out: syncurrent_get_timeordered = {};
    for (const { device_name, time, ...current } of items) (out[time] ??= []).push({ ...current, device_name });
    return c.json(out);
});

syncurrent.post(
    '/upload',
    zValidator('json', syncurrentUploadSchema, (r, c) => {
        if (!r.success) return c.json({ error: r.error.issues }, 400);
    }),
    async (c) => {
        const data = c.req.valid('json');
        const kv = c.env.MONITO_KV;
        const [list, max] = await Promise.all([
            kv.get<syncurrent_upload[]>('syncurrent', 'json'),
            kv.get<number>('max_syncurrent', 'json'),
        ]);
        const next = [...(list ?? []), data]
            .sort((a, b) => a.time - b.time)
            .slice(-(max ?? 100));
        await kv.put('syncurrent', JSON.stringify(next));
        return c.json({ ok: true, size: next.length });
    }
);