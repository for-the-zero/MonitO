import { Hono } from 'hono';

export const tgimg = new Hono<{ Bindings: Env }>();

tgimg.get('/', (c) => c.text('TODO: GET /tg_img', 501));
