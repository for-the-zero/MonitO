import { Buffer } from "node:buffer";
import type { ActivityardCommonItem } from "../utils/zod-schemas.ts";
import { tg_send } from "../utils/tgbot.ts";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
type Dict = Record<string, unknown>;
const EMPTY: Dict = { false: false, true: true, null: null, "\"\"": "", _: null, 0: 0 };
const REF_TAGS = new Set(["Ref", "Reactive", "ShallowReactive", "ShallowRef"]);
const SEC_OF_YEAR_2100 = 4102444800;

function nuxtArray(html: string): unknown[] | null {
    let best: unknown[] | null = null;
    for (const m of html.matchAll(/<script[^>]*>(\[\[.*?\])\s*<\/script>/gis)) {
        let arr: unknown;
        try { arr = JSON.parse(m[1]); } catch { continue; };
        if (Array.isArray(arr) && arr.length && (!best || arr.length > best.length)) best = arr;
    };
    return best;
};
function decodeNuxt(html: string): unknown {
    const maybe = nuxtArray(html);
    if (!maybe) return null;
    const arr: unknown[] = maybe;
    const memo = new Map<number, unknown>();
    const dec = (x: unknown): unknown => (typeof x === "number" && Number.isInteger(x) ? decIdx(x) : x);
    function decIdx(i: number): unknown {
        if (memo.has(i)) return memo.get(i);
        const v = arr[i];
        if (Array.isArray(v)) {
            if (v.length && typeof v[0] === "string") {
                const tag = v[0];
                if (REF_TAGS.has(tag)) {
                    if (v.length <= 1 || typeof v[1] !== "number") { memo.set(i, null); return null; };
                    memo.set(i, undefined);
                    const out = dec(v[1]);
                    memo.set(i, out);
                    return out;
                };
                if (tag === "EmptyRef") {
                    let out: unknown = null;
                    if (v.length > 1 && typeof v[1] === "number") {
                        const t = arr[v[1]];
                        out = typeof t === "string" && Object.hasOwn(EMPTY, t) ? EMPTY[t] : dec(v[1]);
                    };
                    memo.set(i, out);
                    return out;
                };
                if (tag === "Map") {
                    const out: Dict = Object.create(null);
                    memo.set(i, out);
                    let rest = v.slice(1);
                    if (rest.length === 1 && Array.isArray(rest[0])) rest = rest[0] as unknown[];
                    for (let j = 0; j + 1 < rest.length; j += 2) {
                        const k = dec(rest[j]);
                        out[typeof k === "string" ? k : String(k)] = dec(rest[j + 1]);
                    };
                    return out;
                };
                if (tag === "Set") {
                    let rest = v.slice(1);
                    if (rest.length === 1 && Array.isArray(rest[0])) rest = rest[0] as unknown[];
                    const out: unknown[] = [];
                    memo.set(i, out);
                    for (const el of rest) out.push(dec(el));
                    return out;
                };
                if (tag === "Date" || tag === "BigInt") {
                    const out = v.length > 1 ? v[1] : null;
                    memo.set(i, out);
                    return out;
                };
            };
            const out: unknown[] = [];
            memo.set(i, out);
            for (const el of v) out.push(dec(el));
            return out;
        };
        if (v !== null && typeof v === "object") {
            const out: Dict = Object.create(null);
            memo.set(i, out);
            for (const [k, val] of Object.entries(v as Dict)) out[k] = dec(val);
            return out;
        };
        memo.set(i, v);
        return v;
    };
    return decIdx(0);
};

function* walk(node: unknown, seen: Set<object>): Generator<Dict> {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
        for (const el of node) yield* walk(el, seen);
        return;
    };
    yield node as Dict;
    for (const v of Object.values(node as Dict)) yield* walk(v, seen);
};
function findDict(root: unknown, pred: (d: Dict) => boolean): Dict | null {
    for (const d of walk(root, new Set())) if (pred(d)) return d;
    return null;
};
function maybeJson(x: unknown): unknown {
    if (typeof x !== "string") return x;
    const s = x.trim();
    if (!s.startsWith("{") && !s.startsWith("[")) return x;
    try { return JSON.parse(s); } catch { return x; };
};
function toInt(x: unknown): number | null {
    if (x === null || x === undefined || (typeof x === "string" && x.trim() === "")) return null;
    const n = Number(x);
    return Number.isFinite(n) ? Math.trunc(n) : null;
};
function toMs(x: unknown): number | undefined {
    const t = toInt(x);
    if (t === null) return undefined;
    return t > SEC_OF_YEAR_2100 ? Math.floor(t / 1000) * 1000 : t * 1000;
};
function segmentsText(segs: unknown): string {
    if (typeof segs === "string") return segs;
    const list = segs !== null && typeof segs === "object" && !Array.isArray(segs)
        ? (segs as Dict).contents : segs;
    if (!Array.isArray(list)) return "";
    const out: string[] = [];
    for (const seg of list) {
        if (typeof seg === "string") { out.push(seg); continue; };
        if (seg === null || typeof seg !== "object") continue;
        const s = seg as Dict;
        const tc = s.text_content as Dict | undefined;
        if (tc && typeof tc.text === "string") out.push(tc.text);
        else if (typeof s.content === "string") out.push(s.content);
        else if (typeof s.text === "string") out.push(s.text);
    };
    return out.join("");
};
function qzoneText(content: unknown): string {
    if (!Array.isArray(content)) return "";
    const out: string[] = [];
    for (const item of content) {
        if (typeof item === "string") { out.push(item); continue; };
        if (item === null || typeof item !== "object") continue;
        const it = item as Dict;
        for (const key of ["content", "text"]) {
            if (typeof it[key] === "string") { out.push(it[key] as string); break; };
        };
    };
    return out.join("");
};
function query(url: string): URLSearchParams {
    try { return new URL(url).searchParams; } catch { return new URLSearchParams(); };
};
function qzoneIds(sourceUrl: string, td: Dict): { feedId: string | null; shareId: string | null; canonical: string | null } {
    const busi = maybeJson(query(sourceUrl).get("busi_data"));
    let shareId = busi !== null && typeof busi === "object" && !Array.isArray(busi) && typeof (busi as Dict).share_id === "string"
        ? (busi as Dict).share_id as string : null;
    let feedId: string | null = null;
    let canonical: string | null = null;
    const jump = typeof td.jump_url === "string" ? td.jump_url : "";
    const schema = jump ? query(jump).get("schema") : null;
    if (schema) {
        try {
            const b64 = schema.replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/"); // URLSearchParams 空格 + URL-safe 变体
            const raw = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
            const inner = new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
            const iq = query(inner);
            feedId = iq.get("cellid") || feedId;
            shareId = iq.get("ciphertext") || shareId;
            const oldlink = iq.get("oldlink");
            if (oldlink) {
                try {
                    feedId = new URL(oldlink).searchParams.get("i") || feedId;
                    canonical = oldlink;
                } catch {};
            };
        } catch {};
    };
    return { feedId, shareId, canonical };
};
function channelImages(feed: Dict): string[] {
    let imgs = feed.images;
    if (!Array.isArray(imgs) || !imgs.length) imgs = ((feed.contents as Dict | undefined) ?? {}).images;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(imgs) ? imgs : []) {
        if (item === null || typeof item !== "object") continue;
        const img = item as Dict;
        let best: Dict = {};
        let bestArea = -1;
        for (const c of Array.isArray(img.vecImageUrl) ? img.vecImageUrl as unknown[] : []) {
            if (c === null || typeof c !== "object") continue;
            const v = c as Dict;
            if (typeof v.url !== "string") continue;
            const area = (toInt(v.width) ?? 0) * (toInt(v.height) ?? 0);
            if (area > bestArea) { bestArea = area; best = v; };
        };
        const url = typeof best.url === "string" ? best.url
            : typeof img.picUrl === "string" ? img.picUrl
            : typeof img.url === "string" ? img.url : null;
        if (!url || seen.has(url)) continue;
        seen.add(url);
        out.push(url);
    };
    return out;
};
export function parseQzoneHtml(html: string, sourceUrl: string): ActivityardCommonItem | null {
    const decoded = decodeNuxt(html);
    if (!decoded) return null;
    const holder = findDict(decoded, (d) => "template_data" in d);
    const td = holder ? maybeJson(holder.template_data) : null;
    if (td === null || typeof td !== "object" || Array.isArray(td)) return null;
    const t = td as Dict;
    const img: string[] = [];
    for (const item of Array.isArray(t.album) ? t.album : []) {
        if (item === null || typeof item !== "object") continue;
        const it = item as Dict;
        if (it.video_url) continue;
        const big = (it.big_img ?? {}) as Dict;
        const small = (it.small_img ?? {}) as Dict;
        const cover = typeof big.url === "string" ? big.url : typeof small.url === "string" ? small.url : null;
        if (cover) img.push(cover);
    };
    const toolbar = (t.toolbar ?? {}) as Dict;
    const { feedId, shareId, canonical } = qzoneIds(sourceUrl, t);
    const publishAt = toMs(toolbar.ctime);
    return {
        url: canonical ?? sourceUrl,
        desc: qzoneText(t.content),
        id: feedId ?? shareId ?? sourceUrl,
        grab_at: Date.now(),
        ...(typeof t.title === "string" && t.title ? { title: t.title } : {}),
        ...(img.length ? { img } : {}),
        ...(publishAt !== undefined ? { publish_at: publishAt } : {}),
    };
};
export function parseChannelHtml(html: string, sourceUrl: string): ActivityardCommonItem | null {
    const decoded = decodeNuxt(html);
    if (!decoded) return null;
    const feed = findDict(decoded, (d) => "poster" in d && "channelInfo" in d && "contents" in d && "id" in d);
    if (!feed) return null;
    const ci = (feed.channelInfo ?? {}) as Dict;
    const title = segmentsText(feed.title);
    const body = segmentsText(feed.contents);
    const img = channelImages(feed);
    const publishAt = toMs(feed.createTime);
    const postUrl = typeof ci.guild_number === "string" && typeof feed.id === "string"
        ? `https://pd.qq.com/g/${ci.guild_number}/post/${feed.id}` : sourceUrl;
    return {
        url: postUrl,
        desc: body || title,
        id: typeof feed.id === "string" ? feed.id : sourceUrl,
        grab_at: Date.now(),
        ...(title ? { title } : {}),
        ...(img.length ? { img } : {}),
        ...(publishAt !== undefined ? { publish_at: publishAt } : {}),
    };
};

async function fetchHtml(url: string): Promise<string | null> {
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "zh-CN,zh;q=0.9" },
            signal: AbortSignal.timeout(15000),
        });
        return res.ok ? await res.text() : null;
    } catch {
        return null;
    };
};
async function qzoneImage(src: string): Promise<string | null> {
    try {
        if (new URL(src).hostname.toLowerCase() !== "m.qpic.cn") return src;
        const res = await fetch(src, { headers: { Referer: "https://h5.qzone.qq.com/" }, signal: AbortSignal.timeout(15000) });
        const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (!res.ok || !mime.startsWith("image/") || mime === "image/svg+xml" || !res.body) {
            await res.body?.cancel();
            return null;
        };
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                size += value.length;
                if (size > 8 * 1024 * 1024) { await reader.cancel(); return null; };
                chunks.push(value);
            };
        } finally { reader.releaseLock(); };
        return size ? `data:${mime};base64,${Buffer.concat(chunks).toString("base64")}` : null;
    } catch { return null; };
};
async function forwardItem(env: Env, auths: Record<string, string>, item: ActivityardCommonItem) {
    const text = [item.title, item.desc === item.title ? "" : item.desc, item.url].filter(Boolean).join("\n\n");
    const img: string[] = [];
    for (const src of item.img ?? []) {
        const image = await qzoneImage(src);
        if (image) img.push(image);
    };
    const sent = await tg_send(env, auths, "forward", text, img);
    if (sent.img.length) item.img = sent.img;
    else delete item.img;
};
export async function qq_kyak_spider(env: Env, auths: Record<string, string>, url: string): Promise<ActivityardCommonItem> {
    const html = await fetchHtml(url);
    let item: ActivityardCommonItem | null = null;
    try {
        if (html !== null) item = parseQzoneHtml(html, url);
    } catch {};
    item ??= { url, desc: "", id: url, grab_at: Date.now() };
    await forwardItem(env, auths, item);
    return item;
};
export async function qq_pd_spider(env: Env, auths: Record<string, string>, url: string): Promise<ActivityardCommonItem> {
    const html = await fetchHtml(url);
    let item: ActivityardCommonItem | null = null;
    try {
        if (html !== null) item = parseChannelHtml(html, url);
    } catch {};
    item ??= { url, desc: "", id: url, grab_at: Date.now() };
    await forwardItem(env, auths, item);
    return item;
};
