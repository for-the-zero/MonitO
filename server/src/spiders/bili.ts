import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { createHash } from "node:crypto";
import z from "zod";
import { activityardCommonItemSchema, type ActivityardCommonItem  } from "../utils/zod-schemas.ts";
import { tg_send } from "../utils/tgbot.ts";

const ReceiveSchema = z.object({
    fav: z.array(activityardCommonItemSchema),
    vid: z.array(activityardCommonItemSchema)
});
export const receiver = new Hono();
receiver.post(
    '/',
    zValidator('json', ReceiveSchema, (r, c) => {
        if (!r.success) return c.json({ error: r.error.issues }, 400);
    }),
    async (c) => {
        const data = c.req.valid('json');
        // TODO:
    }
);

const HEADERS = {
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    referer: "https://www.bilibili.com/",
    origin: "https://www.bilibili.com",
};
// B 站 WBI 混淆表（64 项下标），重排 img_key+sub_key 后取前 32 位作为 mixinKey
const MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19,
    29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
];

interface BiliInfo { id: string; url: string; title: string; desc: string; cover?: string; publish_at?: number; }
interface ViewData { bvid: string; title: string; desc?: string; pic?: string; pubdate?: number; }
interface ApiShVideo { bvid?: string; url?: string; title?: string; description?: string; cover?: string; published_at?: string; }

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const getJson = <T>(url: string, headers?: HeadersInit): Promise<T | null> =>
    fetch(url, { headers, signal: AbortSignal.timeout(10_000) }).then((r) => {
        if (r.status === 412) console.warn("bili 412:", url);
        return r.ok ? r.json() as Promise<T> : null;
    }).catch(() => null);

let wbiKey: { day: string; key: string } | null = null;

export async function bili_videtail_spider(env: Env, auths: Record<string, string>, input: string): Promise<ActivityardCommonItem> {
    const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const bv = /BV[0-9A-Za-z]{10}/;
    let p = input.match(/[?&]p=(\d+)/)?.[1];
    let bvid = input.match(bv)?.[0];
    let av: string | undefined;
    if (!bvid && /(?:b23\.tv|bili2233\.cn)/i.test(input)) {
        const raw = input.match(/(?:https?:\/\/)?(?:b23\.tv|bili2233\.cn)\/[\w-]+/i)?.[0];
        const short = raw ? (/^https?:/i.test(raw) ? raw : `https://${raw}`) : undefined;
        const get = (redirect: "manual" | "follow") => short
            ? fetch(short, { redirect, headers: HEADERS, signal: AbortSignal.timeout(10_000) })
                .then(async (r) => {
                    const loc = redirect === "manual" ? r.headers.get("location") ?? "" : r.url;
                    await r.body?.cancel();
                    return loc;
                }).catch(() => "")
            : Promise.resolve("");
        let loc = await get("manual");
        bvid = loc.match(bv)?.[0];
        av = bvid ? undefined : loc.match(/\/video\/av(\d+)/i)?.[1];
        if (!bvid && !av) {
            loc = await get("follow");
            bvid = loc.match(bv)?.[0];
            av = bvid ? undefined : loc.match(/\/video\/av(\d+)/i)?.[1];
        }
        p ??= loc.match(/[?&]p=(\d+)/)?.[1];
    }
    if (!bvid && !av) av = (input.match(/^(?:av)?(\d+)$/i) ?? input.match(/\/video\/av(\d+)/i))?.[1];
    const idKey = bvid ? "bvid" : "aid";
    const idVal = bvid ?? av;
    const query = idVal ? `${idKey}=${idVal}` : "";
    const pArg = p ? `?p=${p}` : "";
    const fallbackUrl = bvid ? `https://www.bilibili.com/video/${bvid}${pArg}` : av ? `https://www.bilibili.com/video/av${av}${pArg}` : input;

    let info: BiliInfo | null = null;
    if (idVal) {
        let key = wbiKey?.day === day ? wbiKey.key : "";
        if (!key) {
            const nav = await getJson<{ data?: { wbi_img?: { img_url: string; sub_url: string } } }>("https://api.bilibili.com/x/web-interface/nav", HEADERS);
            const img = nav?.data?.wbi_img;
            const raw = [img?.img_url, img?.sub_url].map((u) => (typeof u === "string" ? u : "").split("/").pop()?.split(".")[0] ?? "").join("");
            key = MIXIN_TAB.map((i) => raw[i] ?? "").join("").slice(0, 32);
            if (key.length === 32) wbiKey = { day, key };
        };
        const params: Record<string, string> = { [idKey]: idVal, wts: String(Math.floor(Date.now() / 1000)) };
        const signed = Object.keys(params).sort()
            .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k].replace(/[!'()*]/g, ""))}`)
            .join("&");
        const urls = [
            ...(key.length === 32 ? [`https://api.bilibili.com/x/web-interface/wbi/view?${signed}&w_rid=${md5(signed + key)}`] : []),
            `https://api.bilibili.com/x/web-interface/view?${query}`,
        ];
        for (const url of urls) {
            const res = await getJson<{ code?: number; data?: ViewData }>(url, HEADERS);
            const d = res?.data;
            if (res?.code !== 0 || typeof d?.bvid !== "string" || typeof d.title !== "string") {
                if (url.includes("/wbi/view") && res && (res.code === -352 || res.code === -412 || (res.code === 0 && !d?.bvid))) wbiKey = null;
                continue;
            }
            info = {
                id: d.bvid, url: `https://www.bilibili.com/video/${d.bvid}${pArg}`, title: d.title, desc: typeof d.desc === "string" ? d.desc : "",
                cover: typeof d.pic === "string" ? d.pic : undefined, publish_at: d.pubdate ? d.pubdate * 1000 : undefined,
            };
            break;
        };
    };
    if (!info && auths["api.sh"] && (query || /bilibili\.com|b23\.tv|bili2233\.cn/i.test(input))) {
        const q = query || `url=${encodeURIComponent(input)}`;
        const v = await getJson<ApiShVideo>(`https://api.api.sh/bilibili/v1/video?${q}`, { ...HEADERS, "x-api-key": auths["api.sh"] });
        if (typeof v?.title === "string" && v.title) {
            const apiBvid = typeof v.bvid === "string" && v.bvid ? v.bvid : undefined;
            let apiUrl: string | undefined;
            if (typeof v.url === "string") {
                try {
                    const u = new URL(v.url);
                    if (/^https?:$/i.test(u.protocol) && /(?:^|\.)(?:bilibili\.com|b23\.tv|bili2233\.cn)$/i.test(u.hostname)) apiUrl = u.href;
                } catch { };
            };
            info = {
                id: apiBvid ?? bvid ?? (av ? `av${av}` : input),
                url: apiBvid ? `https://www.bilibili.com/video/${apiBvid}${pArg}` : apiUrl ?? fallbackUrl,
                title: v.title, desc: typeof v.description === "string" ? v.description : "", cover: typeof v.cover === "string" ? v.cover : undefined,
                publish_at: v.published_at ? Date.parse(v.published_at) : undefined,
            };
        };
    };

    const url = info?.url ?? fallbackUrl;
    const text = info ? [`<b>${esc(info.title)}</b>`, info.desc ? esc(info.desc) : "", url].filter(Boolean).join("\n\n") : url;
    let img = (await tg_send(env, auths, "forward", text, info?.cover ? [info.cover] : [], info ? "HTML" : undefined)).img;
    if (!img.length && info?.cover) img = [info.cover];
    return {
        id: info?.id ?? bvid ?? (av ? `av${av}` : input),
        url,
        desc: info?.desc ?? "",
        ...(info?.title ? { title: info.title } : {}),
        ...(info?.publish_at ? { publish_at: info.publish_at } : {}),
        ...(img.length ? { img } : {}),
        grab_at: Date.now(),
    };
};
