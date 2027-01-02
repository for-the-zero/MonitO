import { z } from "zod";

export const syncurrentUploadSchema = z.object({
    device_name: z.string(),
    time: z.number(),
    current: z.object({
        app_name: z.string(),
        app_id: z.string(),
        hw: z.object({
            cpu: z.number().optional(),
            mem: z.string().optional(),
            battery: z.number().optional(),
            charging: z.boolean().optional(),
        }).optional(),
    }),
});
export type SyncurrentUpload = z.infer<typeof syncurrentUploadSchema>;

const syncurrentCurrentWithDeviceSchema = syncurrentUploadSchema.shape.current.extend({
    device_name: z.string(),
});
const syncurrentCurrentWithTimeSchema = syncurrentUploadSchema.shape.current.extend({
    time: z.number(),
});

export const syncurrentGetTimeorderedSchema = z.record(
    z.number(),
    z.array(syncurrentCurrentWithDeviceSchema),
);
export type SyncurrentGetTimeordered = z.infer<typeof syncurrentGetTimeorderedSchema>;

export const syncurrentGetDeviceorderedSchema = z.record(
    z.string(),
    z.array(syncurrentCurrentWithTimeSchema),
);
export type SyncurrentGetDeviceordered = z.infer<typeof syncurrentGetDeviceorderedSchema>;

const shareTargetSchema = z.enum(["bsky", "tg"]);

export const sharentryDiarySchema = z.union([
    z.object({
        img: z.array(z.string()).optional(),
        text: z.string(),
        target: z.array(shareTargetSchema),
    }),
    z.object({
        x_url: z.string(),
        target: z.array(shareTargetSchema),
    }),
]);
export type SharentryDiary = z.infer<typeof sharentryDiarySchema>;

export const sharentryForwardSchema = z.discriminatedUnion("parsed", [
    z.object({
        parsed: z.literal(false),
        url: z.string().refine((s) => s.trim().length > 0, ""),
    }),
    z.object({
        parsed: z.literal(true),
        img: z.array(z.string()).optional(),
        url: z.string(),
        title: z.string().optional(),
        desc: z.string(),
    }).refine((r) => [r.url, r.title, r.desc].some((s) => s?.trim()) || !!r.img?.length, ""),
]);
export type SharentryForward = z.infer<typeof sharentryForwardSchema>;

export const sharentryUploadSchema = z.union([sharentryDiarySchema, sharentryForwardSchema]);
export type SharentryUpload = z.infer<typeof sharentryUploadSchema>;

export const activityardCommonItemSchema = z.object({
    img: z.array(z.string()).optional(),
    url: z.string(),
    title: z.string().optional(),
    desc: z.string(),
    publish_at: z.number().optional(),
    grab_at: z.number(),
    id: z.string(),
    action: z.string().optional(),
});
export type ActivityardCommonItem = z.infer<typeof activityardCommonItemSchema>;

export const activityardCommonItemWithSourceSchema = activityardCommonItemSchema.extend({
    source: z.string(),
});
export type ActivityardCommonItemWithSource = z.infer<typeof activityardCommonItemWithSourceSchema>;

export const activityardSpecialItemSchema = z.object({
    time: z.number(),
    source: z.string(),
    data: z.any(),
});
export type ActivityardSpecialItem = z.infer<typeof activityardSpecialItemSchema>;

export const kvSchema = z.object({
    auths: z.record(z.string(), z.string()),
    syncurrent: z.array(syncurrentUploadSchema),
    syncurrent_anonymized: z.array(z.string()),
    activityard_common_items: z.array(activityardCommonItemWithSourceSchema),
    activityard_special_items: z.array(activityardSpecialItemSchema),
    max_syncurrent: z.number(),
    max_activityard: z.number(),
    ai_prompt_short: z.string(),
    ai_prompt_long: z.string(),
    ai_models: z.array(z.object({
        base_url: z.string(),
        key: z.string(),
        model: z.string(),
    })),
});
export type KV = z.infer<typeof kvSchema>;

export const secretSchema = z.object({
    ADMIN_KEY: z.string(),
    TG_BOT: z.string(),
});
export type Secret = z.infer<typeof secretSchema>;