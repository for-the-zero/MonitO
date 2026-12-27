import { Hono } from 'hono';

export const sharentry = new Hono<{ Bindings: Env }>();

sharentry.post('/get', (c) => {
    return c.text('TODO:', 501);
});
sharentry.post('/upload', (c) => {
    return c.text('TODO:', 501);
});
