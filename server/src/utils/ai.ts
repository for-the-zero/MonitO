import { Hono } from 'hono';

export const ai = new Hono<{ Bindings: Env }>();

ai.get('/short_summary', (c) => c.text('TODO: GET /ai/short_summary', 501));
ai.post('/long', (c) => c.text('TODO: POST /ai/long', 501));
