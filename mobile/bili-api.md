# Bilibili 用户投稿列表 / 公开收藏夹获取规范（Kotlin / Android）

> 2027-01 调研（本机 + 公开源码/实测）。需求：只读获取指定用户(mid)发布的视频列表、公开收藏夹列表与内容，免登录优先。
> 参考实现：bilimiao2（`bilimiao-comm`）、PiliPlus（`lib/http`）、yt-dlp、bilibili-API-collect 镜像。

## 0. 能力矩阵

| 能力 | 免登录 | 推荐途径 |
|---|---|---|
| 用户投稿列表 | ✅（App 签名接口） | `app.bilibili.com/x/v2/space/archive/cursor`（游标分页） |
| 用户投稿列表（备用 A） | ✅ | `api.bilibili.com/x/series/recArchivesByKeywords`（无签名） |
| 用户投稿列表（备用 B） | ⚠️ 需 SESSDATA | WBI `x/space/wbi/arc/search`，游客基本 412/-352 |
| 用户公开收藏夹目录 | ✅ 多数环境 | `x/v3/fav/folder/created/list-all?up_mid=`（匿名部分环境返回空，需 cookie） |
| 收藏夹内容 | ✅ 公开夹 | `x/v3/fav/resource/list?media_id=`（ps ≤ 20） |
| 兜底（第三方 API） | ✅ | api.sh `/bilibili/v1/user/videos` |

## 1. 通用请求要素

### 1.1 Header

- `User-Agent`：`Mozilla/5.0 BiliDroid/1.45.0 (bbcallen@gmail.com) os/android model/<MODEL> mobi_app/android_hd build/1450000 channel/bili innerVer/1450000 osVer/15 network/2`
- `Referer: https://www.bilibili.com/`
- `buvid: <37 位本地 buvid>`（所有请求都带）
- URL 含 `bilibili.com` 时追加：`env: prod`、`app-key: android_hd`；登录后加 `x-bili-mid`
- 登录后带 `Cookie`（WebView CookieManager 可同步 `SESSDATA`）与 query `access_key`

buvid 生成（与 bilimiao2 一致，不需要激活接口）：`"XY" + UUID去横线×2 的大写前 35 位`（共 37 字符），持久化到本地。

### 1.2 App 签名（app.bilibili.com 接口必带）

- HD 凭据：`appkey=dfca71928277209b`、`appsec=b5475a8825547a4fc26c7d518eaaa02e`（登录 token 必须与登录 App 一致，所以统一用 HD）
- 公共参数：`platform=android`、`channel=bili`、`mobi_app=android_hd`、`build=1450000`、`c_locale=zh_CN`、`s_locale=zh_CN`、`statistics={"appId":5,"platform":3,"version":"1.45.0","abtest":""}`、`ts=<秒>`
- 登录后追加：`access_key=...`，无 `mid` 参数时加 `mid=<token.mid>`
- 签名：参数按 key 升序，`k=v` 用 `&` 拼接（跳过空值，UTF-8 URL 编码，空格 `+`，保留 `*`），末尾拼 `appsec` 取 MD5 小写 = `sign`

```kotlin
object BiliSign {
    private const val APP_KEY = "dfca71928277209b"
    private const val APP_SECRET = "b5475a8825547a4fc26c7d518eaaa02e"

    fun appSign(params: Map<String, String>): Map<String, String> {
        val all = (params + mapOf("appkey" to APP_KEY, "ts" to (System.currentTimeMillis() / 1000).toString()))
            .filterValues { it.isNotEmpty() }
        val query = all.toSortedMap().entries
            .joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
        return all + ("sign" to md5Hex(query + APP_SECRET))
    }

    fun md5Hex(s: String): String =
        MessageDigest.getInstance("MD5").digest(s.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}
```

### 1.3 WBI 签名（Web 接口备用链使用）

1. `GET https://api.bilibili.com/x/web-interface/nav`（未登录也返回 `data.wbi_img`）取 `img_url`/`sub_url` 文件名（去扩展名）拼成 64 位 `raw`。
2. 用 64 项 `MIXIN_KEY_ENC_TAB` 重排：`mixinKey = MIXIN_TAB.joinToString("") { raw[it].toString() }.take(32)`，按天缓存（同日复用）。
3. 参数加 `wts=<秒>` → key 升序 → 值去掉 `!'()*` → percent-encode → `&` 拼接 → 末尾拼 `mixinKey` → MD5 小写即 `w_rid`。
4. 原始参数 + `wts` + `w_rid` 发请求。错签/漏签可能返回 `code:0` 但 `data.v_voucher`，需检查 `data` 是否正常结构。

```kotlin
private val MIXIN_TAB = intArrayOf(
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19,
    29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
)

// encodeURIComponent 语义：空格 %20、保留 ~（URLEncoder 默认 + / %7E 会算错 w_rid）
private fun wbiEnc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20").replace("%7E", "~")

fun wbiSign(params: Map<String, String>, mixinKey: String): String {
    val all = params + ("wts" to (System.currentTimeMillis() / 1000).toString())
    val query = all.toSortedMap().entries.joinToString("&") { (k, v) ->
        "${wbiEnc(k)}=${wbiEnc(v.replace(Regex("[!'()*]"), ""))}"
    }
    return "$query&w_rid=${BiliSign.md5Hex(query + mixinKey)}"
}
```

### 1.4 错误分类与重试

| 现象 | 含义 | 处理 |
|---|---|---|
| HTTP 412 / HTML 风控页 | IP/环境级拦截 | 不立即重试；冷却出口，切下一条链 |
| 业务 `-352` | 风控校验失败 | 换带 `SESSDATA` 的链 |
| 业务 `-403` / `-412` | 权限/请求被拦截 | `-412` 退避重试一次，其余降级 |
| 业务 `-101` | 未登录 | 游客链继续；写操作放弃 |
| 业务 `-400` / `-404` | 参数/资源不存在 | 不重试 |
| 网络异常/超时 | — | 指数退避 + 抖动，最多 2 次（全为幂等 GET） |

- 按 mid 串行请求，间隔 300ms + 随机 0–300ms；不要并发轰炸。
- `SESSDATA` / `access_key` 过期时自动刷新（refreshToken）或降级到游客链。
- 本地缓存（Room/DataStore）：投稿列表/收藏夹目录 TTL 5–30 分钟，收藏夹内容 TTL 10 分钟。

## 2. 用户投稿视频列表

### 2.1 主链：App 游标接口

`GET https://app.bilibili.com/x/v2/space/archive/cursor`

| 参数 | 说明 |
|---|---|
| `vmid` | 目标用户 mid |
| `aid` | 游标；首屏传空串，下一页传上一页最后一条的 `item.param` |
| `ps` | 每页条数（20） |
| `order` | `pubdate` / `click` 等 |
| `keyword` | 可选，过滤关键词 |
| + 公共参数 + App 签名 + `access_key`(可选) | 见 §1.2 |

响应：`data.item[]{param(aid游标), bvid, first_cid, duration, title, author, cover, ...}`、`data.has_next`、`data.count`、`data.order[]`。
翻页：`nextCursor = items.lastOrNull()?.param ?: ""`，`has_next == false` 结束。

```kotlin
data class CursorPage<T>(val items: List<T>, val next: String?, val hasMore: Boolean)

suspend fun userVideosCursor(mid: Long, cursor: String = "", ps: Int = 20): CursorPage<BiliVideoBrief> {
    val params = BiliSign.appSign(mapOf(
        "vmid" to mid.toString(), "aid" to cursor, "ps" to ps.toString(),
        "order" to "pubdate",
        "platform" to "android", "channel" to "bili", "mobi_app" to "android_hd",
        "build" to "1450000", "c_locale" to "zh_CN", "s_locale" to "zh_CN",
        "statistics" to "{\"appId\":5,\"platform\":3,\"version\":\"1.45.0\",\"abtest\":\"\"}"
    ) + (token?.let { mapOf("access_key" to it.accessToken) } ?: emptyMap()))
    val url = "https://app.bilibili.com/x/v2/space/archive/cursor?" +
        params.entries.joinToString("&") { "${it.key}=${URLEncoder.encode(it.value, "UTF-8")}" }
    val body = http.get(url, biliHeaders(mid)).json<CursorResponse>()
    check(body.code == 0) { "bili ${body.code}: ${body.message}" }
    val raw = body.data.item.orEmpty()
    val items = raw.map { it.toBrief() }
    return CursorPage(items, raw.lastOrNull()?.param, body.data.hasNext) // 注意 snake_case 字段需 @SerialName
}
```

### 2.2 降级 A：关键词接口（游客友好，无签名无 WBI）

`GET https://api.bilibili.com/x/series/recArchivesByKeywords?mid=&keywords=&ps=50&pn=1`

- `keywords` 传空串即取全部；`ps` 最大 100；`pn=0` 忽略 ps 取全部；`orderby=pubdate|views|senddate`
- 响应 `data.archives[]{aid,bvid,title,pic,pubdate,ctime,state,duration,stat{view},desc,upMid}`、`data.page{num,size,total}`
- 文档标注「暂未发现风控校验」，2027-01 实测无 Cookie 200 正常返回；偶发 HTML 风控页隔 2s 重试即可

### 2.3 降级 B：WBI 空间接口（必须登录态）

`GET https://api.bilibili.com/x/space/wbi/arc/search`

- 参数：`mid`、`pn`（经验上限 100）、`ps=30`、`order=pubdate`、`platform=web`、`web_location=333.1387`、`dm_img_list=[]`、`dm_img_str`、`dm_cover_img_str`、`dm_img_inter`，再加 WBI `wts/w_rid`
- Header：浏览器 UA + `Referer: https://space.bilibili.com/<mid>` + `Origin: https://space.bilibili.com`
- Cookie 必须：`SESSDATA` + `buvid3/buvid4/b_nut`（`/x/frontend/finger/spi` 取 `b_3/b_4`）+ `bili_ticket`（3 天 JWT，可降风控概率）
- `dm_img_str/dm_cover_img_str` 可用随机 base64 假图字符串；`dm_img_inter` 复用会过期需轮换
- 响应 `data.list.vlist[]{bvid,aid,title,description,pic,created,length,play}`、`data.page{count,pn,ps}`
- 游客直接调用 2025–2027 多方实测稳定 412/-352，只作为登录用户兜底

### 2.4 降级链

```kotlin
// 全局 Json 建议 JsonNamingStrategy.SnakeCase，或在 DTO 上用 @SerialName("has_next"/"has_more"/"media_count"/"next_cursor")
suspend fun fetchUserVideos(mid: Long, cursor: String = "", apiKey: String): CursorPage<BiliVideoBrief> {
    // 1) App cursor：首屏传空串，翻页把上一页的 next 传回来
    runCatching { userVideosCursor(mid, cursor) }.getOrNull()?.let { return it }
    // 2) 无签关键词接口（按页，仅取第一页；如需翻页按 pn 另封装）
    runCatching { CursorPage(recArchivesByKeywords(mid, 1), null, false) }.getOrNull()?.let { return it }
    // 3) WBI 空间接口（需登录 cookie，仅取第一页）
    runCatching { CursorPage(wbiSpaceArcSearch(mid, 1), null, false) }.getOrNull()?.let { return it }
    // 4) 全部失败：api.sh 兜底（见 §5）
    return apiShUserVideos(mid, cursor, apiKey)
}
// 注意：runCatching 会吞 CancellationException；真实代码请在 catch 中重新抛出 CancellationException
```

## 3. 用户公开收藏夹

### 3.1 收藏夹目录

主：`GET https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=<mid>&type=2`

- 无 WBI；一次返回全部；`data` 为 `null` 表示用户隐藏/无公开收藏夹
- `data.list[]`：`id`（完整 mlid）、`fid`、`mid`、`attr`（bit0：0 公开 / 1 私有）、`title`、`media_count`
- 匿名部分环境返回空列表或 `null` → 带 `SESSDATA` 重试一次；仍 `null` 判隐藏

降级：`GET https://api.bilibili.com/x/v3/fav/folder/created/list?up_mid=&pn=&ps=20`（分页拉取 `data.list` + `data.has_more`），或 App 风格 `x/v3/fav/folder/space`。

只保留公开夹：`(attr and 1) == 0`。**内容接口的 media_id 用 `id`（完整 mlid），不是 `fid`。**

### 3.2 收藏夹内容

`GET https://api.bilibili.com/x/v3/fav/resource/list?media_id=<id>&ps=20&pn=1&platform=web`

- `ps` 上限 20；公开夹匿名可读；私有夹（attr=1）返回 `-403`
- 响应 `data.info`、`data.medias[]{id, type, title, cover, intro, duration, upper{mid,name,face}, attr, bv_id, bvid, pubtime, fav_time}`、`data.has_more`
- `attr`：0 正常，1/9 已失效视频（标题为「已失效视频」，过滤）
- `has_more == false` 或 `medias` 为空停止；`info.media_count > 0` 但 medias 空视为失败重试
- 只要 id 列表：`GET /x/v3/fav/resource/ids?media_id=`（返回 `{id,type,bv_id,bvid}[]`）

```kotlin
suspend fun publicFavFolders(mid: Long): List<FavFolder> {
    val url = "/x/v3/fav/folder/created/list-all?up_mid=$mid&type=2"
    var r = api.get<FavListAllResp>(url, withCookie = false)
    if (r.code != 0 || r.data == null || r.data.list.isEmpty()) {
        r = api.get(url, withCookie = true) // 匿名被拒/空列表时带 SESSDATA 重试一次
    }
    check(r.code == 0)
    return r.data?.list.orEmpty().filter { (it.attr and 1) == 0 }
        .map { FavFolder(it.id, it.title, it.mediaCount) }
}

suspend fun favFolderItems(mediaId: Long): List<FavItem> = buildList {
    var pn = 1
    var more = true
    var retried = false
    while (more) {
        val r = api.get<FavResourceResp>("/x/v3/fav/resource/list?media_id=$mediaId&ps=20&pn=$pn&platform=web")
        check(r.code == 0) { "fav ${r.code}: ${r.message}" }
        val medias = r.data?.medias.orEmpty()
        if (medias.isEmpty() && (r.data?.info?.mediaCount ?: 0) > 0 && !retried) {
            retried = true
            delay(1000)
            continue // media_count > 0 但 medias 为空视为失败重试一次
        }
        retried = false
        addAll(medias.filter { it.attr == 0 }.map { it.toItem() })
        more = r.data?.hasMore == true && medias.isNotEmpty() && pn < 100
        pn++
        delay(300 + Random.nextLong(300))
    }
}
```

## 4. 高可用落地清单（Kotlin）

- 网络层：OkHttp + kotlinx.serialization；单例 CookieJar；统一拦截器注入 header/签名；超时 10s。
- 重试：仅网络异常/超时/`-412`，指数退避 + 抖动，最多 2 次；HTTP 412 走冷却熔断（记录 endpoint + 时间）。
- 降级链：投稿 `app cursor → recArchivesByKeywords → wbi arc/search → api.sh`；收藏夹 `list-all → created/list → (带 cookie 重试)`。
- 缓存：本地 Room/DataStore，列表/目录 TTL 5–30 分钟，收藏内容 TTL 10 分钟；请求串行 + 300ms 间隔。
- 登录（可选增强）：WebView 拿 `SESSDATA` / App 扫码拿 `access_key`（可 refresh），仅用于 WBI 空间接口和匿名空列表时的收藏夹降级。

## 5. 兜底：api.sh 用户视频列表

当本地链路全部失败（服务器/客户端被风控、gRPC/WBI 变更）时，可直接用 api.sh 兜底 **用户发布的视频列表**：

- 文档：<https://api.sh/docs/bilibili-user-videos>
- 请求：`GET https://api.api.sh/bilibili/v1/user/videos?mid=<mid>&order=pubdate&page_size=20&cursor=<next_cursor>`
- Header：`x-api-key: <auths['api.sh']>`（仓库 `default-kv.json` 已有该 key）
- 响应：`{ mid, order, total, count, items[{ bvid, aid, url, title, cover, duration, published_at, category, parts, stats{views,danmaku}, author, ... }], next_cursor }`
- 翻页：把 `next_cursor` 原样回传 `cursor`，为 `null` 时结束；每次成功调用消耗 1 credit。
- 另有 `GET /bilibili/v1/video?bvid=|aid=|url=`（文档 <https://api.sh/docs/bilibili-video>）可兜底单视频详情。
- ⚠️ `x-api-key` 不要硬编码进 Android 客户端（APK 可解包泄露额度）；应经自己的服务端代理转发，或让用户填自己的 key，示例里的 `apiKey` 作为参数传入。

```kotlin
suspend fun apiShUserVideos(mid: Long, cursor: String = "", apiKey: String): CursorPage<BiliVideoBrief> {
    val url = "https://api.api.sh/bilibili/v1/user/videos?mid=$mid&order=pubdate&page_size=20" +
        (if (cursor.isNotEmpty()) "&cursor=${URLEncoder.encode(cursor, "UTF-8")}" else "")
    val body = http.get(url, mapOf("x-api-key" to apiKey)).json<ApiShUserVideosResp>()
    val items = body.items.map { BiliVideoBrief(it.bvid, it.title, it.cover, it.published_at, it.stats?.views ?: 0) }
    return CursorPage(items, next = body.nextCursor, hasMore = body.nextCursor != null)
}
```
