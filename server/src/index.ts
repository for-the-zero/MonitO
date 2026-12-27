import { Hono } from 'hono';
import { secretAuth } from './utils/auth';

import { syncurrent } from './syncurrent';
import { sharentry } from './sharentry';
import { activityard } from './activityard';
import { admin } from './utils/admin';
import { ai } from './utils/ai';
import { tgimg } from './utils/tgimg';

const app = new Hono<{ Bindings: Env }>();

app.use('/admin/*', secretAuth);
app.use('/syncurrent/upload', secretAuth);
app.use('/sharentry/*', secretAuth);
app.use('/activityard/receive_bili', secretAuth);

app.get('/health', (c) => c.json({ ok: true }));
app.route('/syncurrent', syncurrent);
app.route('/sharentry', sharentry);
app.route('/activityard', activityard);
app.route('/ai', ai);
app.route('/tg_img', tgimg);
app.route('/admin', admin);

export default app;
