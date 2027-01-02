import { parseDocument } from "htmlparser2";
import { getAttributeValue, getChildren, getName } from "domutils";
import type { AnyNode, Element } from "domhandler";
import { marked, Renderer } from "marked";

export type RichInline =
    | { type: "text"; text: string }
    | { type: "br" }
    | { type: "strong"; children: RichInline[] }
    | { type: "em"; children: RichInline[] }
    | { type: "u"; children: RichInline[] }
    | { type: "s"; children: RichInline[] }
    | { type: "code"; text: string }
    | { type: "link"; href: string; children: RichInline[] };

export type RichBlock =
    | { type: "p"; children: RichInline[] }
    | { type: "heading"; level: number; children: RichInline[] }
    | { type: "quote"; blocks: RichBlock[] }
    | { type: "code"; lang?: string; text: string }
    | { type: "list"; ordered: boolean; items: RichBlock[][] }
    | { type: "hr" };

export interface RichDoc {
    blocks: RichBlock[];
    images: string[];
}

export interface RichMessage {
    doc: RichDoc;
    title?: string;
    sourceUrl?: string;
}

export type TelegraphNode = {
    tag: string;
    attrs?: Record<string, string>;
    children?: (TelegraphNode | string)[];
};

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const ENC = new TextEncoder();

const DROP_TAGS = new Set(["script", "style", "iframe", "noscript", "template", "head", "title", "meta", "link", "base"]);
const BLOCK_TAGS = new Set([
    "p", "div", "section", "article", "main", "header", "footer", "aside", "nav",
    "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "li",
    "table", "thead", "tbody", "tfoot", "tr", "td", "th", "figure", "figcaption",
    "hr", "form", "fieldset", "details", "summary", "address", "center", "dl", "dt", "dd",
    "video", "audio", "object", "embed", "svg", "canvas",
]);
const INLINE_TAGS = new Set([
    "strong", "b", "em", "i", "u", "ins", "s", "strike", "del", "a", "code",
    "span", "sub", "sup", "mark", "small", "font", "label", "abbr", "time",
    "kbd", "samp", "var", "cite", "q",
]);
const DROP_IFRAME_TAGS = new Set(["video", "audio", "object", "embed", "svg", "canvas"]);

function isElement(node: AnyNode): node is Element {
    return node.type === "tag" || node.type === "script" || node.type === "style";
};

function capInput(value: unknown): string {
    if (typeof value !== "string") return "";
    if (value.length * 3 <= MAX_INPUT_BYTES) return value;
    if (ENC.encode(value).length <= MAX_INPUT_BYTES) return value;
    const cps = Array.from(value);
    let lo = 0;
    let hi = cps.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ENC.encode(cps.slice(0, mid).join("")).length <= MAX_INPUT_BYTES) lo = mid;
        else hi = mid - 1;
    };
    return cps.slice(0, lo).join("");
};

function safeHttpUrl(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
    let value = raw.trim();
    if (!value) return null;
    if (value.startsWith("//")) value = "https:" + value;
    try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        return value.replace(/ /g, "%20");
    } catch {
        return null;
    };
};

function safeImageUrl(raw: unknown): string | null {
    const url = safeHttpUrl(raw);
    if (!url) return null;
    if (/zhihu\.com\/equation\b/i.test(url) || /\.svg(?:\?|$)/i.test(url)) return null;
    return url;
};

function textContent(node: AnyNode): string {
    if (node.type === "text") return (node as { data?: string }).data ?? "";
    if (!isElement(node)) return "";
    const tag = getName(node).toLowerCase();
    if (DROP_TAGS.has(tag)) return "";
    let out = "";
    for (const child of getChildren(node)) out += textContent(child);
    return out;
};

function normalizeText(text: string): string {
    return text.replace(/\u00a0/g, " ").replace(/[\t\r\n\f ]+/g, " ");
};

function cleanCodeText(text: string): string {
    return text.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n");
};

function hasBlockChild(node: AnyNode): boolean {
    if (!isElement(node)) return false;
    for (const child of getChildren(node)) {
        if (!isElement(child)) continue;
        const tag = getName(child).toLowerCase();
        if (DROP_TAGS.has(tag)) continue;
        if (BLOCK_TAGS.has(tag)) return true;
        if (hasBlockChild(child)) return true;
    };
    return false;
};

interface ParseCtx {
    images: string[];
    seen: Set<string>;
};

function collectImage(el: Element, ctx: ParseCtx) {
    for (const name of ["data-original", "data-actualsrc", "src", "data-src"]) {
        const raw = getAttributeValue(el, name);
        const url = safeImageUrl(raw);
        if (!url) continue;
        if (!ctx.seen.has(url)) {
            ctx.seen.add(url);
            ctx.images.push(url);
        };
        return;
    };
};

function trimStartInline(nodes: RichInline[]): RichInline[] {
    const out = [...nodes];
    while (out.length) {
        const first = out[0];
        if (first.type === "text") {
            const text = first.text.replace(/^\s+/, "");
            if (!text) { out.shift(); continue; };
            out[0] = { type: "text", text };
            break;
        };
        if (first.type === "br") { out.shift(); continue; };
        if (first.type === "code") {
            const text = first.text.replace(/^\s+/, "");
            if (!text) { out.shift(); continue; };
            out[0] = { type: "code", text };
            break;
        };
        const children = trimStartInline(first.children);
        if (!children.length) { out.shift(); continue; };
        out[0] = { ...first, children };
        break;
    };
    return out;
};

function trimEndInline(nodes: RichInline[]): RichInline[] {
    const out = [...nodes];
    while (out.length) {
        const last = out[out.length - 1];
        if (last.type === "text") {
            const text = last.text.replace(/\s+$/, "");
            if (!text) { out.pop(); continue; };
            out[out.length - 1] = { type: "text", text };
            break;
        };
        if (last.type === "br") { out.pop(); continue; };
        if (last.type === "code") {
            const text = last.text.replace(/\s+$/, "");
            if (!text) { out.pop(); continue; };
            out[out.length - 1] = { type: "code", text };
            break;
        };
        const children = trimEndInline(last.children);
        if (!children.length) { out.pop(); continue; };
        out[out.length - 1] = { ...last, children };
        break;
    };
    return out;
};

function cleanInline(nodes: RichInline[]): RichInline[] {
    const out: RichInline[] = [];
    for (const node of nodes) {
        if (node.type === "text") {
            const text = normalizeText(node.text);
            if (text) out.push({ type: "text", text });
        } else if (node.type === "br") {
            out.push(node);
        } else if (node.type === "code") {
            const text = node.text.replace(/\u00a0/g, " ");
            if (text) out.push({ type: "code", text });
        } else {
            const children = cleanInline(node.children);
            if (children.length) out.push({ ...node, children } as RichInline);
        };
    };
    return trimEndInline(trimStartInline(out));
};

function inlineFromNodes(nodes: AnyNode[], ctx: ParseCtx, inLink = false): RichInline[] {
    const out: RichInline[] = [];
    for (const node of nodes) {
        if (node.type === "text") {
            const text = normalizeText((node as { data?: string }).data ?? "");
            if (text) out.push({ type: "text", text });
            continue;
        };
        if (!isElement(node)) continue;
        const tag = getName(node).toLowerCase();
        if (DROP_TAGS.has(tag)) continue;
        if (tag === "br") { out.push({ type: "br" }); continue; };
        if (tag === "img") { collectImage(node, ctx); continue; };
        const tex = getAttributeValue(node, "data-tex");
        if (tex) {
            const text = normalizeText(tex);
            if (text) out.push({ type: "text", text });
            continue;
        };
        if (tag === "code") {
            const text = normalizeText(textContent(node));
            if (text) out.push({ type: "code", text });
            continue;
        };
        const children = inlineFromNodes(getChildren(node), ctx, inLink || tag === "a");
        if (!children.length) continue;
        if (tag === "strong" || tag === "b") out.push({ type: "strong", children });
        else if (tag === "em" || tag === "i") out.push({ type: "em", children });
        else if (tag === "u" || tag === "ins") out.push({ type: "u", children });
        else if (tag === "s" || tag === "strike" || tag === "del") out.push({ type: "s", children });
        else if (tag === "a") {
            const href = safeHttpUrl(getAttributeValue(node, "href"));
            if (href && !inLink) out.push({ type: "link", href, children });
            else out.push(...children);
        } else {
            out.push(...children);
        };
    };
    return out;
};

function tableInline(table: Element, ctx: ParseCtx): RichInline[] {
    const rows: string[][] = [];
    const visit = (nodes: AnyNode[]) => {
        for (const node of nodes) {
            if (!isElement(node)) continue;
            const tag = getName(node).toLowerCase();
            if (DROP_TAGS.has(tag)) continue;
            if (tag === "tr") {
                const cells: string[] = [];
                for (const cell of getChildren(node)) {
                    if (!isElement(cell)) continue;
                    const ct = getName(cell).toLowerCase();
                    if (ct !== "td" && ct !== "th") continue;
                    const text = renderInlinePlain(cleanInline(inlineFromNodes(getChildren(cell), ctx))).replace(/\s+/g, " ").trim();
                    cells.push(text);
                };
                if (cells.some(Boolean)) rows.push(cells);
            } else if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
                visit(getChildren(node));
            };
        };
    };
    visit(getChildren(table));
    const inline: RichInline[] = [];
    rows.forEach((row, i) => {
        if (i > 0) inline.push({ type: "br" });
        inline.push({ type: "text", text: row.join(" | ") });
    });
    return cleanInline(inline);
};

function walkBlocks(nodes: AnyNode[], ctx: ParseCtx): RichBlock[] {
    const out: RichBlock[] = [];
    let inlineBuf: RichInline[] = [];
    const flushInline = () => {
        const children = cleanInline(inlineBuf);
        inlineBuf = [];
        if (children.length) out.push({ type: "p", children });
    };
    const pushInlineElement = (el: Element) => {
        const tag = getName(el).toLowerCase();
        const tex = getAttributeValue(el, "data-tex");
        if (tex) {
            const text = normalizeText(tex);
            if (text) inlineBuf.push({ type: "text", text });
            return;
        };
        if (tag === "img") { collectImage(el, ctx); return; };
        if (tag === "br") { inlineBuf.push({ type: "br" }); return; };
        if (tag === "code") {
            const text = normalizeText(textContent(el));
            if (text) inlineBuf.push({ type: "code", text });
            return;
        };
        const children = inlineFromNodes(getChildren(el), ctx, tag === "a");
        if (!children.length) return;
        if (tag === "strong" || tag === "b") inlineBuf.push({ type: "strong", children });
        else if (tag === "em" || tag === "i") inlineBuf.push({ type: "em", children });
        else if (tag === "u" || tag === "ins") inlineBuf.push({ type: "u", children });
        else if (tag === "s" || tag === "strike" || tag === "del") inlineBuf.push({ type: "s", children });
        else if (tag === "a") {
            const href = safeHttpUrl(getAttributeValue(el, "href"));
            if (href) inlineBuf.push({ type: "link", href, children });
            else inlineBuf.push(...children);
        } else {
            inlineBuf.push(...children);
        };
    };

    for (const node of nodes) {
        if (node.type === "text") {
            const text = normalizeText((node as { data?: string }).data ?? "");
            if (text) inlineBuf.push({ type: "text", text });
            continue;
        };
        if (!isElement(node)) continue;
        const tag = getName(node).toLowerCase();
        if (DROP_TAGS.has(tag)) continue;
        if (tag === "img") { collectImage(node, ctx); continue; };
        if (tag === "br") { inlineBuf.push({ type: "br" }); continue; };

        if (INLINE_TAGS.has(tag)) {
            pushInlineElement(node);
            continue;
        };
        if (DROP_IFRAME_TAGS.has(tag)) {
            flushInline();
            const text = normalizeText(textContent(node));
            if (text.trim()) out.push({ type: "p", children: [{ type: "text", text }] });
            continue;
        };

        if (tag === "p" || tag === "figcaption" || tag === "dt" || tag === "dd") {
            flushInline();
            const children = cleanInline(inlineFromNodes(getChildren(node), ctx));
            if (children.length) out.push({ type: "p", children });
            continue;
        };
        if (/^h[1-6]$/.test(tag)) {
            flushInline();
            const children = cleanInline(inlineFromNodes(getChildren(node), ctx));
            if (children.length) out.push({ type: "heading", level: Number(tag[1]), children });
            continue;
        };
        if (tag === "blockquote") {
            flushInline();
            const blocks = walkBlocks(getChildren(node), ctx);
            if (blocks.length) out.push({ type: "quote", blocks });
            continue;
        };
        if (tag === "pre") {
            flushInline();
            const text = cleanCodeText(textContent(node)).replace(/^\n+/, "").replace(/\n+$/, "");
            if (text.trim()) {
                let lang: string | undefined;
                const codeChild = getChildren(node).find((c): c is Element => isElement(c) && getName(c).toLowerCase() === "code");
                const cls = getAttributeValue(codeChild ?? node, "class") ?? "";
                const m = cls.match(/(?:^|\s)language-([\w-]+)/i);
                if (m) lang = m[1];
                out.push({ type: "code", ...(lang ? { lang } : {}), text });
            };
            continue;
        };
        if (tag === "ul" || tag === "ol") {
            flushInline();
            const items: RichBlock[][] = [];
            for (const child of getChildren(node)) {
                if (!isElement(child) || getName(child).toLowerCase() !== "li") continue;
                const itemBlocks = walkBlocks(getChildren(child), ctx);
                if (itemBlocks.length) items.push(itemBlocks);
            };
            if (items.length) out.push({ type: "list", ordered: tag === "ol", items });
            continue;
        };
        if (tag === "li") {
            flushInline();
            const blocks = walkBlocks(getChildren(node), ctx);
            if (blocks.length) out.push(...blocks);
            continue;
        };
        if (tag === "hr") {
            flushInline();
            out.push({ type: "hr" });
            continue;
        };
        if (tag === "table") {
            flushInline();
            const children = tableInline(node, ctx);
            if (children.length) out.push({ type: "p", children });
            continue;
        };
        if (tag === "figure") {
            flushInline();
            out.push(...walkBlocks(getChildren(node), ctx));
            continue;
        };
        if (BLOCK_TAGS.has(tag)) {
            flushInline();
            out.push(...walkBlocks(getChildren(node), ctx));
            continue;
        };
        if (hasBlockChild(node)) {
            flushInline();
            out.push(...walkBlocks(getChildren(node), ctx));
        } else {
            pushInlineElement(node);
        };
    };
    flushInline();
    return out;
};

export function htmlToRich(html: unknown): RichDoc {
    const input = capInput(html);
    if (!input.trim()) return { blocks: [], images: [] };
    const ctx: ParseCtx = { images: [], seen: new Set() };
    let blocks: RichBlock[] = [];
    try {
        const root = parseDocument(input, { decodeEntities: true });
        blocks = walkBlocks(getChildren(root), ctx);
    } catch {
        blocks = [];
    };
    return { blocks, images: ctx.images };
};

export function textToRich(text: unknown): RichDoc {
    const input = capInput(text).replace(/\r\n?/g, "\n");
    if (!input.trim()) return { blocks: [], images: [] };
    const paragraphs = input.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    const blocks: RichBlock[] = [];
    for (const p of paragraphs) {
        const lines = p.split("\n").map((l) => l.trim()).filter(Boolean);
        if (!lines.length) continue;
        const children: RichInline[] = [];
        lines.forEach((line, i) => {
            if (i > 0) children.push({ type: "br" });
            children.push({ type: "text", text: line });
        });
        blocks.push({ type: "p", children });
    };
    return { blocks, images: [] };
};

export function markdownToRich(markdown: unknown): RichDoc {
    const input = capInput(markdown);
    if (!input.trim()) return { blocks: [], images: [] };
    try {
        const renderer = new Renderer();
        renderer.html = () => "";
        const html = marked.parse(input, { async: false, gfm: true, renderer }) as string;
        return htmlToRich(html);
    } catch {
        return textToRich(input);
    };
};

function renderInlinePlain(nodes: RichInline[]): string {
    let out = "";
    for (const node of nodes) {
        if (node.type === "text" || node.type === "code") out += node.text;
        else if (node.type === "br") out += "\n";
        else out += renderInlinePlain(node.children);
    };
    return out;
};

function renderPlainBlocks(blocks: RichBlock[]): string {
    const parts: string[] = [];
    for (const block of blocks) {
        if (block.type === "p" || block.type === "heading") {
            const text = renderInlinePlain(block.children);
            if (text) parts.push(text);
        } else if (block.type === "quote") {
            const text = renderPlainBlocks(block.blocks);
            if (text) parts.push(text);
        } else if (block.type === "code") {
            if (block.text) parts.push(block.text);
        } else if (block.type === "list") {
            const lines: string[] = [];
            let num = 0;
            for (const itemBlocks of block.items) {
                const text = renderPlainBlocks(itemBlocks);
                if (!text) continue;
                num++;
                const prefix = block.ordered ? `${num}. ` : "- ";
                lines.push(prefix + text.replace(/\n/g, "\n  "));
            };
            if (lines.length) parts.push(lines.join("\n"));
        } else if (block.type === "hr") {
            parts.push("");
        };
    };
    return parts.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
};

export function renderPlain(doc: RichDoc): string {
    return renderPlainBlocks(doc.blocks);
};

export function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
};

function escapeAttr(text: string): string {
    return escapeHtml(text).replace(/"/g, "&quot;");
};

function renderInlineTelegram(nodes: RichInline[], suppress: Set<string> = new Set()): string {
    let out = "";
    for (const node of nodes) {
        if (node.type === "text") out += escapeHtml(node.text);
        else if (node.type === "br") out += "\n";
        else if (node.type === "code") out += `<code>${escapeHtml(node.text)}</code>`;
        else {
            const children = renderInlineTelegram(node.children, suppress);
            if (!children) continue;
            if (node.type === "strong") out += suppress.has("strong") ? children : `<b>${children}</b>`;
            else if (node.type === "em") out += `<i>${children}</i>`;
            else if (node.type === "u") out += `<u>${children}</u>`;
            else if (node.type === "s") out += `<s>${children}</s>`;
            else if (node.type === "link") out += `<a href="${escapeAttr(node.href)}">${children}</a>`;
        };
    };
    return out;
};

function renderBlocksTelegram(blocks: RichBlock[]): string {
    const parts: string[] = [];
    for (const block of blocks) {
        if (block.type === "p") {
            const html = renderInlineTelegram(block.children);
            if (html) parts.push(html);
        } else if (block.type === "heading") {
            const html = renderInlineTelegram(block.children, new Set(["strong"]));
            if (html) parts.push(`<b>${html}</b>`);
        } else if (block.type === "quote") {
            const html = renderBlocksTelegram(block.blocks);
            if (html) parts.push(`<blockquote>${html}</blockquote>`);
        } else if (block.type === "code") {
            if (block.text) parts.push(`<pre>${escapeHtml(block.text)}</pre>`);
        } else if (block.type === "list") {
            const lines: string[] = [];
            let num = 0;
            for (const itemBlocks of block.items) {
                const html = renderBlocksTelegram(itemBlocks);
                if (!html) continue;
                num++;
                const prefix = block.ordered ? `${num}. ` : "• ";
                lines.push(prefix + html.replace(/\n/g, "\n  "));
            };
            if (lines.length) parts.push(lines.join("\n"));
        } else if (block.type === "hr") {
            parts.push("────────");
        };
    };
    return parts.join("\n");
};

export function renderTelegramHtml(doc: RichDoc, opts: { title?: string; sourceUrl?: string } = {}): string {
    const parts: string[] = [];
    if (opts.title) parts.push(`<b>${escapeHtml(opts.title)}</b>`);
    const body = renderBlocksTelegram(doc.blocks);
    if (body) parts.push(body);
    if (opts.sourceUrl) parts.push(escapeHtml(opts.sourceUrl));
    return parts.join("\n\n");
};

function renderInlineTelegraph(nodes: RichInline[]): (TelegraphNode | string)[] {
    const out: (TelegraphNode | string)[] = [];
    for (const node of nodes) {
        if (node.type === "text") {
            if (node.text) out.push(node.text);
        } else if (node.type === "br") {
            out.push({ tag: "br" });
        } else if (node.type === "code") {
            if (node.text) out.push({ tag: "code", children: [node.text] });
        } else {
            const children = renderInlineTelegraph(node.children);
            if (!children.length) continue;
            if (node.type === "strong") out.push({ tag: "strong", children });
            else if (node.type === "em") out.push({ tag: "em", children });
            else if (node.type === "u") out.push({ tag: "u", children });
            else if (node.type === "s") out.push({ tag: "s", children });
            else if (node.type === "link") out.push({ tag: "a", attrs: { href: node.href }, children });
        };
    };
    return out;
};

function flattenBlocksToInline(blocks: RichBlock[]): (TelegraphNode | string)[] {
    const out: (TelegraphNode | string)[] = [];
    const pushBreak = () => {
        if (out.length) out.push({ tag: "br" });
    };
    for (const block of blocks) {
        if (block.type === "p" || block.type === "heading") {
            pushBreak();
            out.push(...renderInlineTelegraph(block.children));
        } else if (block.type === "quote") {
            const inner = flattenBlocksToInline(block.blocks);
            if (inner.length) { pushBreak(); out.push(...inner); };
        } else if (block.type === "code") {
            if (block.text) { pushBreak(); out.push(block.text); };
        } else if (block.type === "list") {
            block.items.forEach((itemBlocks, idx) => {
                const text = renderPlainBlocks(itemBlocks);
                if (!text) return;
                pushBreak();
                out.push((block.ordered ? `${idx + 1}. ` : "• ") + text.replace(/\n/g, " "));
            });
        };
    };
    return out;
};

function renderBlockTelegraph(block: RichBlock): TelegraphNode | null {
    if (block.type === "p") {
        const children = renderInlineTelegraph(block.children);
        return children.length ? { tag: "p", children } : null;
    };
    if (block.type === "heading") {
        const children = renderInlineTelegraph(block.children);
        return children.length ? { tag: block.level <= 3 ? "h3" : "h4", children } : null;
    };
    if (block.type === "quote") {
        const children = flattenBlocksToInline(block.blocks);
        return children.length ? { tag: "blockquote", children } : null;
    };
    if (block.type === "code") {
        return block.text ? { tag: "pre", children: [block.text] } : null;
    };
    if (block.type === "list") {
        const items: TelegraphNode[] = [];
        for (const itemBlocks of block.items) {
            const children = flattenBlocksToInline(itemBlocks);
            if (children.length) items.push({ tag: "li", children });
        };
        return items.length ? { tag: block.ordered ? "ol" : "ul", children: items } : null;
    };
    if (block.type === "hr") return { tag: "hr" };
    return null;
};

export function renderTelegraphFigures(images: string[]): TelegraphNode[] {
    const out: TelegraphNode[] = [];
    const seen = new Set<string>();
    for (const raw of images) {
        const src = safeHttpUrl(raw);
        if (!src || seen.has(src)) continue;
        seen.add(src);
        out.push({ tag: "figure", children: [{ tag: "img", attrs: { src } }] });
    };
    return out;
};

export function renderTelegraphNodes(doc: RichDoc, opts: { includeImages?: boolean } = {}): TelegraphNode[] {
    const nodes: TelegraphNode[] = [];
    for (const block of doc.blocks) {
        const node = renderBlockTelegraph(block);
        if (node) nodes.push(node);
    };
    if (opts.includeImages !== false) nodes.push(...renderTelegraphFigures(doc.images));
    return nodes;
};

export function truncateTelegramHtml(html: string, maxVisible: number): string {
    if (maxVisible <= 0) return "";
    let root: AnyNode;
    try {
        root = parseDocument(html, { decodeEntities: true });
    } catch {
        let out = "";
        let count = 0;
        for (const ch of Array.from(html)) {
            if (count + ch.length > maxVisible) break;
            out += escapeHtml(ch);
            count += ch.length;
        };
        return out;
    };
    const open: { tag: string; attrs: string }[] = [];
    let out = "";
    let count = 0;
    let stopped = false;
    const allowedInline = new Set(["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "a", "code", "pre", "blockquote", "tg-spoiler"]);
    const appendText = (text: string) => {
        for (const ch of Array.from(text)) {
            if (count + ch.length > maxVisible) { stopped = true; return; };
            out += escapeHtml(ch);
            count += ch.length;
        };
    };
    const visit = (nodes: AnyNode[]) => {
        for (const node of nodes) {
            if (stopped) return;
            if (node.type === "text") {
                appendText((node as { data?: string }).data ?? "");
                continue;
            };
            if (!isElement(node)) continue;
            const tag = getName(node).toLowerCase();
            if (DROP_TAGS.has(tag)) continue;
            if (tag === "br") {
                if (count + 1 > maxVisible) { stopped = true; return; };
                out += "\n";
                count += 1;
                continue;
            };
            if (!allowedInline.has(tag)) {
                visit(getChildren(node));
                continue;
            };
            let attrStr = "";
            if (tag === "a") {
                const href = safeHttpUrl(getAttributeValue(node, "href"));
                if (!href) { visit(getChildren(node)); continue; };
                attrStr = ` href="${escapeAttr(href)}"`;
            } else if (tag === "code" || tag === "pre") {
                const cls = getAttributeValue(node, "class");
                if (cls && /^language-[\w-]+$/.test(cls)) attrStr = ` class="${escapeAttr(cls)}"`;
            };
            const openTag = `<${tag}${attrStr}>`;
            const closeTag = `</${tag}>`;
            const beforeOut = out.length;
            const beforeCount = count;
            out += openTag;
            open.push({ tag, attrs: attrStr });
            visit(getChildren(node));
            if (count === beforeCount) {
                out = out.slice(0, beforeOut);
                open.pop();
            } else if (open.length && open[open.length - 1].tag === tag) {
                out += closeTag;
                open.pop();
            };
        };
    };
    visit(getChildren(root));
    while (open.length) {
        const item = open.pop()!;
        out += `</${item.tag}>`;
    };
    return out;
};

// Telegraph 校验 64KB 时把非 ASCII 按 \\uXXXX 计长，这里用转义后的 JSON 字节数留出安全余量。

interface HtmlMark { open: string; close: string; }
interface HtmlToken { text: string; marks: HtmlMark[]; }

function flattenTelegramHtml(nodes: AnyNode[], marks: HtmlMark[] = [], out: HtmlToken[] = []): HtmlToken[] {
    for (const node of nodes) {
        if (node.type === "text") {
            const text = (node as { data?: string }).data ?? "";
            if (text) out.push({ text, marks });
            continue;
        };
        if (!isElement(node)) continue;
        const tag = getName(node).toLowerCase();
        if (DROP_TAGS.has(tag)) continue;
        if (tag === "br") {
            out.push({ text: "\n", marks });
            continue;
        };
        let mark: HtmlMark | null = null;
        if (tag === "b" || tag === "strong") mark = { open: "<b>", close: "</b>" };
        else if (tag === "i" || tag === "em") mark = { open: "<i>", close: "</i>" };
        else if (tag === "u" || tag === "ins") mark = { open: "<u>", close: "</u>" };
        else if (tag === "s" || tag === "strike" || tag === "del") mark = { open: "<s>", close: "</s>" };
        else if (tag === "code") mark = { open: "<code>", close: "</code>" };
        else if (tag === "pre") mark = { open: "<pre>", close: "</pre>" };
        else if (tag === "blockquote") mark = { open: "<blockquote>", close: "</blockquote>" };
        else if (tag === "tg-spoiler") mark = { open: "<tg-spoiler>", close: "</tg-spoiler>" };
        else if (tag === "a") {
            const href = safeHttpUrl(getAttributeValue(node, "href"));
            if (href) mark = { open: `<a href="${escapeAttr(href)}">`, close: "</a>" };
        };
        if (mark) flattenTelegramHtml(getChildren(node), [...marks, mark], out);
        else flattenTelegramHtml(getChildren(node), marks, out);
    };
    return out;
};

function wrapHtmlToken(escapedText: string, marks: HtmlMark[]): string {
    let out = escapedText;
    for (let i = marks.length - 1; i >= 0; i--) {
        out = marks[i].open + out + marks[i].close;
    };
    return out;
};

export function telegramHtmlVisibleLength(html: string): number {
    if (!html) return 0;
    try {
        const root = parseDocument(html, { decodeEntities: true });
        return flattenTelegramHtml(getChildren(root)).reduce((n, t) => n + t.text.length, 0);
    } catch {
        return 0;
    };
};

export function splitTelegramHtml(html: string, maxVisible: number): string[] {
    if (!html || maxVisible <= 0) return [];
    let root: AnyNode;
    try {
        root = parseDocument(html, { decodeEntities: true });
    } catch {
        return [truncateTelegramHtml(html, maxVisible)];
    };
    const tokens = flattenTelegramHtml(getChildren(root));
    const chunks: string[] = [];
    let cur = "";
    let count = 0;
    const flush = () => {
        if (cur) {
            chunks.push(cur);
            cur = "";
            count = 0;
        };
    };
    for (const token of tokens) {
        if (!token.text) continue;
        if (token.text.length <= maxVisible && count > 0 && count + token.text.length > maxVisible && /https?:\/\//i.test(token.text)) flush();
        const cps = Array.from(token.text);
        let idx = 0;
        while (idx < cps.length) {
            if (count >= maxVisible) flush();
            const room = maxVisible - count;
            let take = 0;
            let len = 0;
            while (idx + take < cps.length && len + cps[idx + take].length <= room) {
                len += cps[idx + take].length;
                take++;
            };
            if (take === 0) {
                if (!cur) {
                    const cp = cps[idx];
                    cur = wrapHtmlToken(escapeHtml(cp), token.marks);
                    count = cp.length;
                    idx++;
                    flush();
                } else {
                    flush();
                };
                continue;
            };
            const piece = cps.slice(idx, idx + take).join("");
            cur += wrapHtmlToken(escapeHtml(piece), token.marks);
            count += len;
            idx += take;
            if (count >= maxVisible) flush();
        };
    };
    flush();
    return chunks;
};

function jsonBytes(value: unknown): number {
    const s = JSON.stringify(value);
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) bytes += 1;
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            const d = s.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) { bytes += 12; i++; }
            else bytes += 6;
        } else bytes += 6;
    };
    return bytes;
};

export function telegraphBytes(value: unknown): number {
    return jsonBytes(value);
};

interface InlineMark { tag: string; attrs?: Record<string, string>; }
interface InlineToken { text?: string; br?: boolean; marks: InlineMark[]; }

function flattenInlineTokens(children: (TelegraphNode | string)[], marks: InlineMark[] = []): InlineToken[] {
    const out: InlineToken[] = [];
    for (const child of children) {
        if (typeof child === "string") {
            if (child) out.push({ text: child, marks });
            continue;
        };
        if (child.tag === "br") {
            out.push({ br: true, marks });
            continue;
        };
        const inline = child.tag === "strong" || child.tag === "em" || child.tag === "u" || child.tag === "s" || child.tag === "code" || child.tag === "a";
        const nextMarks = inline ? [...marks, { tag: child.tag, ...(child.attrs ? { attrs: child.attrs } : {}) }] : marks;
        out.push(...flattenInlineTokens(child.children ?? [], nextMarks));
    };
    return out;
};

function wrapToken(token: InlineToken): TelegraphNode | string {
    if (token.br) return { tag: "br" };
    let node: TelegraphNode | string = token.text ?? "";
    for (let i = token.marks.length - 1; i >= 0; i--) {
        const mark = token.marks[i];
        node = { tag: mark.tag, ...(mark.attrs ? { attrs: mark.attrs } : {}), children: [node] };
    };
    return node;
};

function splitInlineTag(node: TelegraphNode, maxBytes: number): TelegraphNode[] {
    const tokens = flattenInlineTokens(node.children ?? []);
    if (!tokens.length) return [];
    const make = (children: (TelegraphNode | string)[]): TelegraphNode => ({
        tag: node.tag,
        ...(node.attrs ? { attrs: node.attrs } : {}),
        children,
    });
    const out: TelegraphNode[] = [];
    let cur: (TelegraphNode | string)[] = [];
    const flush = () => {
        if (cur.length) {
            out.push(make(cur));
            cur = [];
        };
    };
    let i = 0;
    while (i < tokens.length) {
        const token = tokens[i];
        const wrapped = wrapToken(token);
        if (jsonBytes(make([...cur, wrapped])) <= maxBytes) {
            cur.push(wrapped);
            i++;
            continue;
        };
        if (cur.length) {
            flush();
            continue;
        };
        if (token.br) {
            cur.push(wrapped);
            flush();
            i++;
            continue;
        };
        const text = token.text ?? "";
        const cps = Array.from(text);
        let lo = 0;
        let hi = cps.length;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            const part = wrapToken({ ...token, text: cps.slice(0, mid).join("") });
            if (jsonBytes(make([part])) <= maxBytes) lo = mid;
            else hi = mid - 1;
        };
        if (lo <= 0) {
            const ch = cps[0] ?? "";
            if (!ch) { i++; continue; };
            const bare = wrapToken({ ...token, marks: [], text: ch });
            if (jsonBytes(make([bare])) > maxBytes) { i++; continue; };
            cur.push(bare);
            flush();
            if (cps.length <= 1) i++;
            else tokens[i] = { ...token, marks: [], text: cps.slice(1).join("") };
            continue;
        };
        const prefix = cps.slice(0, lo).join("");
        cur.push(wrapToken({ ...token, text: prefix }));
        flush();
        if (lo >= cps.length) i++;
        else tokens[i] = { ...token, text: cps.slice(lo).join("") };
    };
    flush();
    return out;
};

function plainTelegraphText(children: (TelegraphNode | string)[] = []): string {
    let out = "";
    for (const child of children) {
        if (typeof child === "string") out += child;
        else if (child.tag === "br") out += "\n";
        else out += plainTelegraphText(child.children ?? []);
    };
    return out;
};

function splitTelegraphNode(node: TelegraphNode, maxBytes: number): TelegraphNode[] {
    if (jsonBytes(node) <= maxBytes) return [node];
    const tag = node.tag;
    if (tag === "hr") return [node];
    if (tag === "figure") {
        const src = node.children?.find((c): c is TelegraphNode => typeof c !== "string" && c.tag === "img")?.attrs?.src;
        if (src) return splitInlineTag({ tag: "p", children: [src] }, maxBytes);
        return [node];
    };
    if (tag === "ul" || tag === "ol") {
        const listOverhead = jsonBytes({ tag, ...(node.attrs ? { attrs: node.attrs } : {}), children: [] });
        const itemBudget = Math.max(128, maxBytes - listOverhead - 1);
        const items: TelegraphNode[] = [];
        for (const child of node.children ?? []) {
            if (typeof child === "string") continue;
            const item = child.tag === "li" ? child : { tag: "li", children: [child] };
            items.push(...splitTelegraphNode(item, itemBudget));
        };
        const lists: TelegraphNode[] = [];
        let cur: TelegraphNode[] = [];
        const flush = () => {
            if (!cur.length) return;
            lists.push({ tag, ...(node.attrs ? { attrs: node.attrs } : {}), children: cur });
            cur = [];
        };
        for (const item of items) {
            const candidate = { tag, ...(node.attrs ? { attrs: node.attrs } : {}), children: [...cur, item] };
            if (cur.length && jsonBytes(candidate) > maxBytes) flush();
            cur.push(item);
        };
        flush();
        return lists;
    };
    if (tag === "p" || tag === "h3" || tag === "h4" || tag === "blockquote" || tag === "li" || tag === "code") {
        return splitInlineTag(node, maxBytes);
    };
    if (tag === "pre") {
        const text = plainTelegraphText(node.children ?? []);
        return splitInlineTag({ tag: "pre", ...(node.attrs ? { attrs: node.attrs } : {}), children: [text] }, maxBytes);
    };
    return splitTelegraphNode({ tag: "p", children: node.children ?? [] }, maxBytes);
};

export function paginateTelegraphNodes(nodes: TelegraphNode[], firstReserve = 0, pageBytes = 45_000): TelegraphNode[][] {
    const pages: TelegraphNode[][] = [];
    let cur: TelegraphNode[] = [];
    const budget = () => pages.length === 0 ? Math.max(1000, pageBytes - firstReserve) : pageBytes;
    const fits = (list: TelegraphNode[]) => jsonBytes(list) <= budget();
    const flush = () => {
        if (cur.length) {
            pages.push(cur);
            cur = [];
        };
    };
    const splitBudget = () => Math.max(128, budget() - 2);
    for (const raw of nodes) {
        if (cur.length && !fits([...cur, raw])) flush();
        if (!fits([raw])) {
            const pieces = splitTelegraphNode(raw, splitBudget());
            for (const piece of pieces) {
                if (cur.length && !fits([...cur, piece])) flush();
                if (!fits([piece])) {
                    const small = splitTelegraphNode(piece, splitBudget());
                    for (const s of small) {
                        if (cur.length && !fits([...cur, s])) flush();
                        cur.push(s);
                    };
                } else {
                    cur.push(piece);
                };
            };
        } else {
            cur.push(raw);
        };
    };
    flush();
    return pages.length ? pages : [[]];
};
