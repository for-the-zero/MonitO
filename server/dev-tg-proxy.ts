// 本地开发用转发器：workerd 不支持出站代理，worker 请求先打到这，再由 bun 经本地代理转发出去
// 用法：bun run dev:tg-proxy（.env 里 TG_API_BASE=http://127.0.0.1:8790）

const PORT = 8790;

Bun.serve({
    port: PORT,
    async fetch(req) {
        const url = new URL(req.url);
        const target = url.pathname.slice(1) + url.search;
        if (!target.startsWith('https://')) return new Response('bad target', { status: 400 });
        const headers = new Headers(req.headers);
        headers.delete('host');
        return fetch(target, {
            method: req.method,
            headers,
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
            proxy: process.env.LOCAL_PROXY ?? 'http://127.0.0.1:7890',
        });
    },
});
console.log(`tg proxy forwarder on http://127.0.0.1:${PORT}`);
