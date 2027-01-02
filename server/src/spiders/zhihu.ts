import { decode } from "html-entities";
import type { ActivityardCommonItem } from "../utils/zod-schemas.ts";
import { tg_send, tgLimit } from "../utils/tgbot.ts";
import { htmlToRich, markdownToRich, renderPlain, textToRich, type RichBlock, type RichDoc } from "../utils/rich.ts";

const HYBRID_UA = "ZhihuHybrid com.zhihu.android/Futureve/10.57.0 Mozilla/5.0";
const HYBRID_HEADERS = {
    "user-agent": HYBRID_UA,
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "zh-CN,zh;q=0.9",
};
const COLUMN_PAGE = 50;

interface ZhihuInfo {
    id: string;
    url: string;
    title?: string;
    desc: string;
    doc?: RichDoc;
    img?: string[];
    publish_at?: number;
}
type ParsedUrl =
    | { kind: "article"; id: string }
    | { kind: "answer"; id: string; qid?: string }
    | { kind: "pin"; id: string }
    | { kind: "question"; id: string }
    | { kind: "unknown"; id: string };
interface PinContentItem { type?: string; title?: string; content?: string; own_text?: string; url?: string; original_url?: string; src?: string; original?: string; image_url?: string; } interface PinData { content?: PinContentItem[]; content_html?: string; excerpt?: string; created?: number; createdTime?: number; created_time?: number; } interface AnswerData { content?: string; createdTime?: number; created_time?: number; created?: number; question?: { id?: string | number; title?: string }; } interface PostData { title?: string; created?: number; createdTime?: number; imageUrl?: string | { url?: string }; titleImage?: string | { url?: string }; image_url?: string; column?: string | { id?: string | number; url_token?: string }; } interface QuestionData { title?: string; detail?: string; excerpt?: string; created?: number; updatedTime?: number; } interface ColumnArticle { id?: number | string; title?: string; content?: string; created?: number; image_url?: string; title_image?: string; } interface ColumnResponse { data?: ColumnArticle[]; paging?: { totals?: number; is_end?: boolean }; }
interface ApiShArticle { title?: string; text?: string; html?: string; created?: string; updated?: string; image?: string | null; url?: string; } interface TavilyExtract { results?: { url?: string; raw_content?: string; images?: string[]; published_date?: string }[]; }

function parseZhihuUrl(input: string): ParsedUrl {
    let url: URL;
    try {
        const raw = input.trim();
        url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
        return { kind: "unknown", id: input };
    };
    const host = url.hostname.toLowerCase();
    if (host !== "zhihu.com" && !host.endsWith(".zhihu.com")) return { kind: "unknown", id: input };
    const path = url.pathname;
    const qa = path.match(/^\/question\/(\d+)\/answer\/(\d+)/i);
    if (qa) return { kind: "answer", qid: qa[1], id: qa[2] };
    const ans = path.match(/^\/answer\/(\d+)/i);
    if (ans) return { kind: "answer", id: ans[1] };
    const art = path.match(/^\/(?:appview\/)?p\/(\d+)/i);
    if (art) return { kind: "article", id: art[1] };
    const pin = path.match(/^\/pin\/(\d+)/i);
    if (pin) return { kind: "pin", id: pin[1] };
    const question = path.match(/^\/question\/(\d+)(?:\/|$)/i);
    if (question) return { kind: "question", id: question[1] };
    return { kind: "unknown", id: input };
};

function toMs(t: unknown): number | undefined {
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return n > 1e10 ? Math.round(n) : n * 1000;
};

function normalizeImageUrl(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let url = decode(raw).trim();
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url)) return null;
    if (/zhihu\.com\/equation\b/i.test(url) || /\.svg(?:\?|$)/i.test(url)) return null;
    return url;
};

function initialState(html: string): Record<string, any> | null {
    const open = html.match(/<script[^>]*\bid=["']js-initialData["'][^>]*>/i);
    if (!open || open.index === undefined) return null;
    const start = open.index + open[0].length;
    for (let end = html.indexOf("</script>", start); end >= 0; end = html.indexOf("</script>", end + 1)) {
        try {
            const parsed = JSON.parse(html.slice(start, end)) as { initialState?: Record<string, any> };
            if (parsed?.initialState) return parsed.initialState;
        } catch {};
    };
    return null;
};

async function fetchHtmlPage(url: string): Promise<{ html: string; url: string } | null> {
    try {
        const res = await fetch(url, { headers: HYBRID_HEADERS, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return null;
        const len = Number(res.headers.get("content-length"));
        if (Number.isFinite(len) && len > 5_000_000) return null;
        const html = await readTextLimited(res, 5_000_000);
        if (html === null) return null;
        return { html, url: res.url };
    } catch {
        return null;
    };
};

async function fetchHtml(url: string): Promise<string | null> {
    return (await fetchHtmlPage(url))?.html ?? null;
};

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

function isZhihuImageUrl(url: string): boolean {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host === "zhimg.com" || host.endsWith(".zhimg.com") || host === "zhihu.com" || host.endsWith(".zhihu.com");
    } catch {
        return false;
    };
};

async function readLimited(res: Response, max: number): Promise<Uint8Array | null> {
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > max) return null;
    if (!res.body) {
        const buf = new Uint8Array(await res.arrayBuffer());
        return buf.length > max ? null : buf;
    };
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > max) {
                await reader.cancel();
                return null;
            };
            chunks.push(value);
        };
    } finally {
        try { reader.releaseLock(); } catch {};
    };
    const buf = new Uint8Array(total);
    let off = 0;
    for (const chunk of chunks) {
        buf.set(chunk, off);
        off += chunk.byteLength;
    };
    return buf;
};

async function readTextLimited(res: Response, max: number): Promise<string | null> {
    const buf = await readLimited(res, max);
    if (buf === null) return null;
    return new TextDecoder().decode(buf);
};

async function toDataUrl(url: string): Promise<string> {
    if (!isZhihuImageUrl(url)) return url;
    try {
        const res = await fetch(url, {
            headers: { ...HYBRID_HEADERS, referer: "https://www.zhihu.com/" },
            signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) return url;
        const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (!mime.startsWith("image/") || mime === "image/svg+xml") return url;
        const buf = await readLimited(res, MAX_IMAGE_BYTES);
        if (!buf?.length) return url;
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x2000) {
            let part = "";
            const end = Math.min(i + 0x2000, buf.length);
            for (let j = i; j < end; j++) part += String.fromCharCode(buf[j]);
            bin += part;
        };
        return `data:${mime};base64,${btoa(bin)}`;
    } catch {
        return url;
    };
};

async function mapLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<string>): Promise<string[]> {
    const out = new Array<string>(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]);
        };
    }));
    return out;
};

async function getJson<T>(url: string, headers: Record<string, string> = HYBRID_HEADERS): Promise<T | null> {
    try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return null;
        const len = Number(res.headers.get("content-length"));
        if (Number.isFinite(len) && len > 5_000_000) return null;
        const text = await readTextLimited(res, 5_000_000);
        if (text === null) return null;
        return JSON.parse(text) as T;
    } catch {
        return null;
    };
};

function parsePin(pin: PinData | null | undefined, id: string): ZhihuInfo | null {
    if (!pin) return null;
    const blocks: RichBlock[] = [];
    const img: string[] = [];
    const seen = new Set<string>();
    const addImage = (raw: unknown) => {
        const url = normalizeImageUrl(raw);
        if (url && !seen.has(url)) { seen.add(url); img.push(url); };
    };
    for (const item of Array.isArray(pin.content) ? pin.content : []) {
        if (!item || typeof item !== "object") continue;
        if (item.type === "image" || (!item.type && !item.content && (item.url || item.original_url))) {
            let url: string | null = null;
            for (const raw of [item.original_url, item.url, item.src, item.original, item.image_url]) {
                url = normalizeImageUrl(raw);
                if (url) break;
            };
            if (url && !seen.has(url)) { seen.add(url); img.push(url); };
            continue;
        };
        if (typeof item.title === "string" && item.title.trim()) blocks.push(...textToRich(item.title).blocks);
        const content = item.content ?? item.own_text;
        if (typeof content === "string" && content.trim()) {
            const part = htmlToRich(content);
            blocks.push(...part.blocks);
            for (const url of part.images) addImage(url);
        };
    };
    if (typeof pin.content_html === "string") {
        const part = htmlToRich(pin.content_html);
        if (!blocks.length) blocks.push(...part.blocks);
        for (const url of part.images) addImage(url);
    };
    if (!blocks.length && typeof pin.excerpt === "string") blocks.push(...textToRich(pin.excerpt).blocks);
    const doc: RichDoc = { blocks, images: img };
    const desc = renderPlain(doc);
    if (!desc && !img.length) return null;
    return {
        id,
        url: `https://www.zhihu.com/pin/${id}`,
        desc,
        doc,
        ...(img.length ? { img } : {}),
        publish_at: toMs(pin.created ?? pin.createdTime ?? pin.created_time),
    };
};

async function fetchPin(id: string): Promise<ZhihuInfo | null> {
    for (const url of [
        `https://www.zhihu.com/api/v4/pins/${id}?include=topics`,
        `https://api.zhihu.com/pins/${id}`,
    ]) {
        const info = parsePin(await getJson<PinData>(url), id);
        if (info) return info;
    };
    const state = initialState((await fetchHtml(`https://www.zhihu.com/pin/${id}`)) ?? "");
    return parsePin(state?.entities?.pins?.[id], id);
};

function parseAnswer(answer: AnswerData | undefined, id: string, qid?: string): ZhihuInfo | null {
    if (!answer || typeof answer.content !== "string") return null;
    const question = answer.question;
    const rawQid = question?.id;
    const questionId = (typeof rawQid === "string" || typeof rawQid === "number") && String(rawQid).trim()
        ? String(rawQid)
        : qid;
    const doc = htmlToRich(answer.content);
    const img = doc.images;
    const desc = renderPlain(doc);
    if (!desc && !img.length) return null;
    const title = question?.title?.trim() || undefined;
    return {
        id,
        url: questionId
            ? `https://www.zhihu.com/question/${questionId}/answer/${id}`
            : `https://www.zhihu.com/answer/${id}`,
        desc,
        doc,
        ...(title ? { title } : {}),
        ...(img.length ? { img } : {}),
        publish_at: toMs(answer.createdTime ?? answer.created_time ?? answer.created),
    };
};

async function fetchAnswer(qid: string | undefined, id: string): Promise<ZhihuInfo | null> {
    const url = qid
        ? `https://www.zhihu.com/question/${qid}/answer/${id}`
        : `https://www.zhihu.com/answer/${id}`;
    const page = await fetchHtmlPage(url);
    let resolvedQid = qid ?? page?.url.match(/\/question\/(\d+)\/answer\/\d+/)?.[1];
    const state = initialState(page?.html ?? "");
    const info = parseAnswer(state?.entities?.answers?.[id], id, resolvedQid);
    if (info) return info;
    if (!resolvedQid) return null;
    const questionState = initialState((await fetchHtml(`https://www.zhihu.com/question/${resolvedQid}`)) ?? "");
    const qInfo = parseAnswer(questionState?.entities?.answers?.[id], id, resolvedQid);
    if (qInfo && !qInfo.title) {
        const title = questionState?.entities?.questions?.[resolvedQid]?.title;
        if (typeof title === "string" && title.trim()) qInfo.title = title.trim();
    };
    return qInfo;
};

async function fetchQuestion(id: string): Promise<ZhihuInfo | null> {
    const state = initialState((await fetchHtml(`https://www.zhihu.com/question/${id}`)) ?? "");
    const q = state?.entities?.questions?.[id] as QuestionData | undefined;
    if (!q || typeof q !== "object") return null;
    const doc: RichDoc = { blocks: [], images: [] };
    const seen = new Set<string>();
    const addPart = (part: RichDoc, separator: boolean) => {
        if (!part.blocks.length && !part.images.length) return;
        if (separator && doc.blocks.length && part.blocks.length) doc.blocks.push({ type: "hr" });
        doc.blocks.push(...part.blocks);
        for (const url of part.images) {
            if (!seen.has(url)) { seen.add(url); doc.images.push(url); };
        };
    };
    addPart(htmlToRich(typeof q.detail === "string" ? q.detail : ""), false);
    const answersRaw = state?.entities?.answers;
    const answers = answersRaw && typeof answersRaw === "object"
        ? Object.values(answersRaw) as (AnswerData | null | undefined)[]
        : [];
    let picked = 0;
    for (const answer of answers) {
        if (picked >= 3) break;
        if (!answer || typeof answer !== "object") continue;
        const answerQid = answer.question?.id;
        if (answerQid !== undefined && answerQid !== null && String(answerQid) !== id) continue;
        const part = htmlToRich(typeof answer.content === "string" ? answer.content : "");
        if (!part.blocks.length && !part.images.length) continue;
        picked++;
        addPart(part, true);
    };
    if (!doc.blocks.length && typeof q.excerpt === "string") addPart(textToRich(q.excerpt), false);
    const desc = renderPlain(doc);
    const img = doc.images;
    const title = typeof q.title === "string" ? q.title.trim() : "";
    if (!desc && !img.length && !title) return null;
    return {
        id,
        url: `https://www.zhihu.com/question/${id}`,
        desc,
        doc,
        ...(title ? { title } : {}),
        ...(img.length ? { img } : {}),
        publish_at: toMs(q.created ?? q.updatedTime),
    };
};

function parseColumnArticle(article: ColumnArticle, id: string): ZhihuInfo {
    const cover = normalizeImageUrl(article.image_url) ?? normalizeImageUrl(article.title_image);
    const title = typeof article.title === "string" ? article.title.trim() : "";
    const doc = htmlToRich(article.content);
    const img: string[] = [];
    const add = (url: string | null) => { if (url && !img.includes(url)) img.push(url); };
    add(cover);
    for (const url of doc.images) add(url);
    doc.images = img;
    return {
        id,
        url: `https://zhuanlan.zhihu.com/p/${id}`,
        desc: renderPlain(doc),
        doc,
        ...(title ? { title } : {}),
        ...(img.length ? { img } : {}),
        publish_at: toMs(article.created),
    };
};

async function fetchColumnArticle(slug: string, id: string, meta: { title?: string; created?: number }): Promise<ZhihuInfo | null> {
    const base = `https://zhuanlan.zhihu.com/api/columns/${encodeURIComponent(slug)}/articles?limit=${COLUMN_PAGE}&offset=`;
    const getPage = async (offset: number) => await getJson<ColumnResponse>(base + offset);
    const idNum = Number(id);
    const matches = (article: ColumnArticle) => {
        if (!article || typeof article !== "object") return false;
        const idMatch = /^\d+$/.test(id)
            && (String(article.id) === id || (Number.isFinite(idNum) && Number(article.id) === idNum));
        const createdMatch = meta.created !== undefined && Number(article.created) === meta.created;
        const titleMatch = !meta.title || (typeof article.title === "string" && article.title === meta.title);
        if (createdMatch && titleMatch) return true;
        return idMatch && (createdMatch || titleMatch);
    };
    const pick = (articles: ColumnArticle[] | undefined) => (articles ?? []).find(matches);
    const toInfo = (article: ColumnArticle | undefined) => {
        if (!article) return null;
        const info = parseColumnArticle(article, id);
        return info.desc || info.img?.length ? info : null;
    };

    const first = await getPage(0);
    if (!first?.data?.length) return null;
    const firstHit = pick(first.data);
    if (firstHit) {
        const info = toInfo(firstHit);
        if (info) return info;
    };

    if (meta.created === undefined) return null;
    const total = Number(first.paging?.totals);
    if (!Number.isFinite(total) || total <= 0) return null;
    let lo = 0;
    let hi = total - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const data = mid === 0 ? first.data : (await getPage(mid))?.data;
        if (!data) return null;
        if (!data.length) { hi = mid - 1; continue; };
        const hit = pick(data);
        if (hit) return toInfo(hit);
        const newest = Number(data[0]?.created);
        const oldest = Number(data[data.length - 1]?.created);
        if (!Number.isFinite(newest) || !Number.isFinite(oldest)) return null;
        if (meta.created > newest) hi = mid - 1;
        else if (meta.created < oldest) lo = mid + data.length;
        else return null;
    };
    return null;
};

async function fetchArticle(id: string): Promise<ZhihuInfo | null> {
    const state = initialState((await fetchHtml(`https://www.zhihu.com/appview/p/${id}`)) ?? "");
    const post = (state?.post?.[id] ?? state?.entities?.posts?.[id] ?? state?.entities?.articles?.[id]) as PostData | undefined;
    if (!post || typeof post !== "object") return null;
    const rawSlug = typeof post.column === "string" ? post.column : post.column?.url_token || post.column?.id;
    const created = post.created ?? post.createdTime;
    if (rawSlug === undefined || rawSlug === null || rawSlug === "") return null;
    return fetchColumnArticle(String(rawSlug), id, {
        title: typeof post.title === "string" ? post.title : undefined,
        created: created !== undefined ? Number(created) : undefined,
    });
};

async function fromApiSh(auths: Record<string, string>, id: string, fallbackUrl: string): Promise<ZhihuInfo | null> {
    const key = auths["api.sh"];
    if (!key) return null;
    const data = await getJson<ApiShArticle>(
        `https://api.api.sh/zhihu/v1/article?id=${encodeURIComponent(id)}`,
        { "x-api-key": key },
    );
    if (!data || typeof data !== "object") return null;
    const html = typeof data.html === "string" ? data.html : "";
    const text = typeof data.text === "string" ? data.text.trim() : "";
    const htmlDoc = html.trim() ? htmlToRich(html) : { blocks: [], images: [] };
    let doc: RichDoc;
    if (htmlDoc.blocks.length) doc = htmlDoc;
    else if (text) doc = { blocks: textToRich(text).blocks, images: htmlDoc.images };
    else doc = htmlDoc;
    const img: string[] = [];
    const pushImg = (u: unknown) => {
        const url = normalizeImageUrl(u);
        if (url && !img.includes(url) && img.length < 10) img.push(url);
    };
    pushImg(data.image);
    for (const url of doc.images) pushImg(url);
    const desc = renderPlain(doc);
    if (!desc && !img.length) return null;
    doc.images = img;
    const title = typeof data.title === "string" ? data.title.trim() : "";
    const createdTs = Date.parse(typeof data.created === "string" ? data.created : "");
    const updatedTs = Date.parse(typeof data.updated === "string" ? data.updated : "");
    const timestamp = Number.isFinite(createdTs) ? createdTs : Number.isFinite(updatedTs) ? updatedTs : NaN;
    return {
        id,
        url: typeof data.url === "string" && data.url ? data.url : fallbackUrl,
        desc,
        doc,
        ...(title ? { title } : {}),
        ...(img.length ? { img } : {}),
        publish_at: toMs(timestamp),
    };
};

async function fromTavily(auths: Record<string, string>, url: string, id: string): Promise<ZhihuInfo | null> {
    const key = auths.tavily;
    if (!key) return null;
    try {
        const res = await fetch("https://api.tavily.com/extract", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
            body: JSON.stringify({ urls: [url], extract_depth: "basic", include_published_date: true, include_images: true }),
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) return null;
        const data = await res.json() as TavilyExtract;
        const results = Array.isArray(data?.results) ? data.results : [];
        const result = results.find((r) => typeof r?.raw_content === "string" && r.raw_content.trim());
        let raw = typeof result?.raw_content === "string" ? result.raw_content.trim() : "";
        if (!raw) return null;
        let title: string | undefined;
        const heading = raw.match(/^#\s+(.+)\n+/);
        if (heading) {
            title = heading[1].trim();
            raw = raw.slice(heading[0].length).trim();
        };
        if (!raw) return null;
        const doc = markdownToRich(raw);
        const desc = renderPlain(doc);
        const img: string[] = [];
        const pushImg = (u: unknown) => {
            const normalized = normalizeImageUrl(u);
            if (normalized && !img.includes(normalized) && img.length < 10) img.push(normalized);
        };
        for (const u of doc.images) pushImg(u);
        if (Array.isArray(result?.images)) for (const u of result.images) pushImg(u);
        if (!desc && !img.length) return null;
        doc.images = img;
        return {
            id,
            url,
            desc,
            doc,
            ...(title ? { title } : {}),
            ...(img.length ? { img } : {}),
            publish_at: toMs(Date.parse(typeof result?.published_date === "string" ? result.published_date : "")),
        };
    } catch {
        return null;
    };
};

export async function zhihu_spider(env: Env, auths: Record<string, string>, url: string): Promise<ActivityardCommonItem> {
    const parsed = parseZhihuUrl(url);
    const canonicalUrl = parsed.kind === "article"
        ? `https://zhuanlan.zhihu.com/p/${parsed.id}`
        : parsed.kind === "answer"
            ? (parsed.qid ? `https://www.zhihu.com/question/${parsed.qid}/answer/${parsed.id}` : `https://www.zhihu.com/answer/${parsed.id}`)
            : parsed.kind === "pin"
                ? `https://www.zhihu.com/pin/${parsed.id}`
                : parsed.kind === "question"
                    ? `https://www.zhihu.com/question/${parsed.id}`
                    : url;

    let info: ZhihuInfo | null = null;
    try {
        if (parsed.kind === "pin") info = await fetchPin(parsed.id);
        else if (parsed.kind === "answer") info = await fetchAnswer(parsed.qid, parsed.id);
        else if (parsed.kind === "question") info = await fetchQuestion(parsed.id);
        else if (parsed.kind === "article") {
            info = await fetchArticle(parsed.id)
                ?? await fromApiSh(auths, parsed.id, canonicalUrl)
                ?? await fromTavily(auths, canonicalUrl, parsed.id);
        };
    } catch (err) {
        console.error("zhihu fetch failed:", err);
    };

    const finalUrl = info?.url ?? canonicalUrl;
    const doc: RichDoc = info?.doc ?? (info?.desc ? textToRich(info.desc) : { blocks: [], images: [] });
    const text = [info?.title, info?.desc, finalUrl].filter(Boolean).join("\n\n");
    const rawImg = (info?.img ?? []).slice(0, 10);
    let img = rawImg;
    try {
        const proxyImage = (u: string) => /^https?:\/\//i.test(u) ? `https://wsrv.nl/?url=${encodeURIComponent(u)}` : u;
        const sendImg = text.length > tgLimit(rawImg.length)
            ? rawImg.map(proxyImage)
            : (await mapLimited(rawImg, 3, toDataUrl)).map((u) => isZhihuImageUrl(u) ? proxyImage(u) : u);
        const sent = await tg_send(env, auths, "forward", {
            doc,
            ...(info?.title ? { title: info.title } : {}),
            sourceUrl: finalUrl,
        }, sendImg);
        if (sent.img.length) img = sent.img;
    } catch (err) {
        console.error("tg_send failed:", err);
    };

    return {
        id: info?.id ?? parsed.id,
        url: finalUrl,
        desc: info?.desc ?? "",
        ...(info?.title ? { title: info.title } : {}),
        ...(info?.publish_at ? { publish_at: info.publish_at } : {}),
        ...(img.length ? { img } : {}),
        grab_at: Date.now(),
    };
};
