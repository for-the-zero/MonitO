interface syncurrent_upload{
    device_name: string;
    time: number; // 客户端,ms
    current: {
        app_name: string;
        app_id: string;
        hw?: {
            cpu?: number; // 0-100
            mem?: string; // `{} GB/ {}%`
            battery?: number; // 0-100
            charging?: boolean;
        }
    }
};
type syncurrent_get_timeordered = Record<
    number, // time
    (syncurrent_upload['current'] & { device_name: string })[]
>;
type syncurrent_get_deviceordered = Record<
    string, // device_name
    (syncurrent_upload['current'] & { time: number })[]
>;

type sharentry_diary = {
    img?: string[]; // dataurl
    text: string;
    target: ('bsky' | 'tg')[];
} | {
    x_url: string;
    target: ('bsky' | 'tg')[];
};
type sharentry_forward = {
    parsed: false;
    url: string;
} | {
    parsed: true;
    img?: string[]; // dataurl或直链
    url: string;
    title?: string;
    desc: string;
};
type sharentry_upload = sharentry_diary | sharentry_forward;

interface activityard_common_item{
    img?: string[]; // 直链 或 /tg_img 链接
    url: string;
    title?: string;
    desc: string;
    publish_at?: number;  // ms
    grab_at: number; // ms
    id: string; // 相对于同一个source的
    action?: string; // 对来源的行为的描述（"发布文章："/"发布视频："）
};
interface activityard_special_item{
    time: number;
    source: string;
    data: any;
};

interface kv{ // 每个键均为json存储
    auths: Record<string, string>;
    syncurrent: syncurrent_upload[];
    syncurrent_anonymized: string[]; // 匹配app_id 隐去app_name和app_id
    activityard_common_items: (activityard_common_item & { source: string; })[];
    activityard_special_items: activityard_special_item[];
    max_syncurrent: number; // 留存个数
    max_activityard: number; // 留存天数
    ai_prompt_short: string;
    ai_prompt_long: string;
    ai_models: {
        base_url: string;
        key: string;
        model: string
    }[];
};
interface secret{
    ADMIN_KEY: string;
    TG_BOT: string;
};
type Env = CloudflareBindings & secret;

// 时间统一Asia/Shanghai

/*
======
=== 后端路由参考 ===
======

GET|POST /admin/... (前端用key登陆后修改数据用)
GET      /tg_img? channel=... & msg_id=...
GET      /syncurrent/get ? order=time(default)|device
POST     /syncurrent/upload
POST     /sharentry/diary
POST     /sharentry/forward
GET      /activityard/feed.json ? sort=time(default)|source & exclude_blog=false(default)|true
GET      /activityard/rss.xml
GET      /activityard/more (activityard_special_items)
POST     /activityard/receive_bili (需要手机客户端爬取)(接收activityard_common_items)
GET      /ai/short_summary ? include_activityard=false(default)|true
POST     /ai/long
*/