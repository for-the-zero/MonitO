import { viaProxy } from '../utils/tgbot.ts';

interface TgShareCount { // ActivityardSpecialItem真子集
    time: number; // 昨天时间戳（Asia/Shanghai 昨日0点，ms）
    source: 'tgshare';
    data: {
        count: number; // 新增消息id差值（近似消息数，删除消息的空隙也计入）
        to: number; // 已计到的最大消息id（下次据此算count）
    };
};

export async function tg_share_count(env: Env, auths: Record<string, string>): Promise<TgShareCount> {
    const rawChat = auths?.['tg_forward'];
    if (!rawChat) throw new Error("missing auths['tg_forward']");
    const name = rawChat.trim().replace(/^[@＠]+/, '');
    if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(name)) throw new Error(`invalid auths['tg_forward']: ${rawChat}`);
    const tz = 8 * 3600_000;
    const today = Math.floor((Date.now() + tz) / 86_400_000) * 86_400_000 - tz;
    const time = today - 86_400_000;
    const raw = await env.MONITO_KV.get('activityard_special_items', 'json');
    const items: activityard_special_item[] = Array.isArray(raw) ? raw : [];
    let prev: number | null = null;
    for (const it of items) {
        if (it?.source !== 'tgshare' || !it.data) continue;
        const to = (it.data as Partial<TgShareCount['data']>).to;
        if (typeof to !== 'number' || !Number.isSafeInteger(to) || to <= 0) continue;
        prev = prev === null ? to : Math.max(prev, to);
    };
    const res = await fetch(viaProxy(env, `https://t.me/s/${name}`), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`t.me/s/${name}: HTTP ${res.status}`);
    const html = await res.text();
    let latestId = 0;
    const postRe = new RegExp(`data-post="${name}/(\\d+)(?:\\?[^"]*)?"`, 'gi');
    for (const m of html.matchAll(postRe)) latestId = Math.max(latestId, Number(m[1]));
    if (!latestId && (!html.includes('tgme_channel_info') || /data-post=["']/.test(html) || /class="[^"]*\btgme_widget_message\b/.test(html)))
        throw new Error(`t.me/s/${name}: unrecognized page (channel=${html.includes('tgme_channel_info')}, post=${/data-post=["']/.test(html)})`);
    if (prev === null) {
        if (!latestId) throw new Error(`t.me/s/${name}: no message id to establish baseline`);
        return { time, source: 'tgshare', data: { count: 0, to: latestId } };
    };
    const latest = Math.max(prev, latestId);
    return { time, source: 'tgshare', data: { count: latest - prev, to: latest } };
};