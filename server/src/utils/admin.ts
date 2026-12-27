import { Hono } from 'hono';
import { kvSchema, type KV } from './zod-schemas';

export const admin = new Hono<{ Bindings: Env }>();

const shape = kvSchema.shape;
const keys = Object.keys(shape) as (keyof KV)[];

admin.get('/kv/:key', async (c) => {
    const key = c.req.param('key');
    if (!keys.includes(key as keyof KV)){
        return c.text('unknown key', 404);
    };
    const value = await c.env.MONITO_KV.get(key, 'json');
    if (value === null){
        return c.text('unset', 404);
    };
    return c.json(value);
});

admin.post('/kv/:key', async (c) => {
    const key = c.req.param('key') as keyof KV;
    const schema = shape[key];
    if (!schema){
        return c.text('unknown key', 404);
    };
    const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success){
        return c.json({ error: parsed.error.issues }, 400);
    };
    await c.env.MONITO_KV.put(key, JSON.stringify(parsed.data));
    return c.json({ ok: true });
});