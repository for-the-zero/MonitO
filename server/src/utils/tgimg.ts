import { Hono } from 'hono';

export const tgimg = new Hono<{ Bindings: Env }>();

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4' };

tgimg.get('/', async (c) => {
    const id = c.req.query('id');
    if (!id) return c.text('missing id', 400);
    try {
        return await proxy(c.env.TG_BOT, id);
    } catch (err) {
        return c.text(`tg_img failed: ${err}`, 502);
    };
});

async function proxy(token: string, fileId: string): Promise<Response> {
    const info = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const data = await info.json() as { ok: boolean; result?: { file_path: string } };
    if (!data.ok || !data.result) throw new Error('tg getFile failed');

    const img = await fetch(`https://api.telegram.org/file/bot${token}/${data.result.file_path}`);
    if (!img.ok) throw new Error(`tg file fetch failed: ${img.status}`);

    return new Response(img.body, {
        headers: {
            'content-type': MIME[data.result.file_path.split('.').pop() ?? ''] ?? 'image/jpeg',
            'cache-control': 'public, max-age=31536000, immutable',
        },
    });
}
