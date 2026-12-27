import { Hono } from 'hono';

export const activityard = new Hono<{ Bindings: Env }>();

activityard.get('/feed.json', (c) => {
    return c.text('TODO:', 501);
});
activityard.get('/rss.xml', (c) => {
    return c.text('TODO:', 501);
});
activityard.get('/more', (c) => {
    return c.text('TODO:', 501);
});
activityard.post('/receive_bili', (c) => {
    return c.text('TODO:', 501);
});
