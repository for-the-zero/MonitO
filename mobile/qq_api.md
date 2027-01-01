# QQ 免登录爬取规范（Kotlin / Android，含全部实测细节）

> 2027-01 实测（本机网络环境）。需求：免登录、只读、正文+图片。
> 只解析两类链接：
> 1. QQ频道 `pd.qq.com/s/{code}`（`/hs/{code}`、直链 `/g/{guild_number}/post/{id}` 同族）
> 2. QQ空间空友爱看 `h5.qzone.qq.com/universal-share/share?busi_data=...&data=...`
>
> 原始研究：`D:\Projects\2027\VIBES\qq_parser`（qq_parser.py 为 Python 参考实现）。

## 0. 总能力矩阵

| 能力 | 免登录 | 途径 |
|---|---|---|
| 频道帖正文+图片（分享页） | ✅ | GET /s/{code} SSR HTML 解析 |
| 频道帖正文+图片（RPC） | ✅ | GetFeedDetail noauth |
| 频道帖子列表/翻页 | ✅ | GetGuildFeeds noauth |
| 频道版块时间线 | ✅ | GetChannelTimelineFeeds noauth |
| 频道发现 | ✅ | GetContentRecommend noauth |
| 频道评论 | ❌ | auth 路径，需真实 p_skey + bkn |
| 空友爱看推荐流 | ❌ | 19 路由全部需 skey/p_skey + g_tk（无 cookie 实测 retcode 4001） |
| 空友爱看单帖 | ✅ | universal-share 分享页 SSR |
| 图片下载 | ✅ | 见 §7（qzone 图需 Referer，签名 ~1h） |

EdgeOne JS 挑战（EO-Bot-Js-Token）**只出现在频道主页**；分享页与全部 `/qunng/guild/gotrpc/` RPC 均无挑战。

## 1. RPC 通用要素

- Base：`https://pd.qq.com/qunng/guild/gotrpc/noauth/{service}/{method}`
- Method：HTTP POST，`Content-Type: application/json`
- **必须带 Cookie（假值即可）**：`p_uin=144115359999999999`；完全不带 → `retcode 10006`
- `x-oidb` 头随端点不同（见各节）；`x-qq-client-appid: 537246381`（GetFeedDetail 实测需要）
- 浏览器 UA（部分路径校验）：`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36`
- 响应统一 JSON 包络：`{retcode, data, ...}`；`retcode !== 0` 即失败（错误码见 §8）

## 2. 频道发现 GetContentRecommend

- `POST .../noauth/trpc.group_pro.hot_recommend.HotRecommend/GetContentRecommend`
- 头：`x-oidb: {"uint32_command":"0x90f4","uint32_service_type":"3"}`
- Body：

```json
{"source":{"scene_id":11,"bid":"PC"},"cookies":"","direction":1,"refresh_num":0,
 "session_id":"","busi_info":"","visitor_msg":"","user_recommend_type":0,"navigation_version":""}
```

- 响应：`data.recommend_list[]`（实测一次 200 条），每条：

```json
{"content_recommend_guild":{"guild_id":"47919241652327090",
  "guild_number":"dHdrYWRva2F3YQ==","guild_name":"天闻角川官方频道","member_num":...}}
```

- `guild_id` 是纯数字字符串（GetGuildFeeds 用）；`guild_number` 是 base64（**仅展示用，喂给 GetChannelTimelineFeeds 会 10000 参数错误**，时间线要用 URL 短码）

## 3. 频道帖子列表 GetGuildFeeds（含翻页算法）

- `POST .../noauth/trpc.qchannel.commreader.ComReader/GetGuildFeeds`
- 头：`x-oidb: {"uint32_service_type":12}`
- Body（`guild_key` 规则：纯数字串 → `guild_id`；否则短码 → `guild_number`）：

```json
{"count":20,"from":7,"get_type":2,"sortOption":1,
 "need_channel_list":false,"need_top_info":false,
 "guild_id":"47919241652327090",
 "feedAttchInfo":"pageNum=1"}
```

- 响应（已实测字段）：

```json
{"retcode":0,"cost":59,"data":{
  "vecFeed":[ /* Feed 对象，字段见 §6 */ ],
  "feedAttchInfo":"pageNum=2&notUsed=&ChannelRead=%0A%0F%08%EA..." }}
```

- **翻页算法**（qchancrawler 语义）：
  1. 首次请求 `feedAttchInfo="pageNum=1"`（任意 pageNum 值均返回第一页）
  2. 每页把响应 `data.feedAttchInfo`（~500B 不透明游标）原样作为下次的 `feedAttchInfo` **回传**；自己拼 `pageNum=N` 只会得到重复内容（实测 20/20 重叠）
  3. `vecFeed` 为空数组 → 到底
  4. `retcode 153` → 限流，退避重试（参考 5s × attempt）
- 需要置顶帖时 `need_top_info:true`；版块信息 `need_channel_list:true`

## 4. 频道版块时间线 GetChannelTimelineFeeds

- `POST .../noauth/trpc.qchannel.commreader.ComReader/GetChannelTimelineFeeds`
- 头：`x-oidb: {"uint32_service_type":11}`
- **必须用 URL 短码 guild_number**（如 `13yp4xbn32`）+ 真实 `channelSign.channel_id`（如 `711608461`；从分享页 channelInfo 拿）
- Body：

```json
{"count":20,"from":7,"guild_number":"13yp4xbn32",
 "channelSign":{"channel_id":"650967831"},
 "feedAttchInfo":"","sortOption":1,"need_top_info":false}
```

- 响应结构同 GetGuildFeeds（`data.vecFeed` + 游标翻页）

## 5. 频道帖详情 GetFeedDetail

- `POST .../noauth/trpc.qchannel.commreader.ComReader/GetFeedDetail`
- 头：`x-oidb: {"uint32_service_type":5}`、`x-qq-client-appid: 537246381`
- Body（实测 **feedId + channelSign.guild_id 即够**，userId/createTime 可选）：

```json
{"feedId":"B_ecc32d6bcadf0a001441152187844452660X60",
 "channelSign":{"guild_id":"602198344003261940"},
 "from":2,"detail_type":1,
 "extInfo":{"mapInfo":[{"key":"qc-tabid","value":"ark"},{"key":"qc-pageid","value":"pc"}]}}
```

- 响应：`{retcode:0, data:{feed:{...同 §6 Feed 结构...}}}`
- `channelSign` 也可用 `{guild_number, channel_id}`（短码形式）

## 6. Feed 对象字段提取表（实测结构）

```kotlin
data class Feed提取(
  val id: String,            // feed.id，如 "B_26fc0a6bfe6e0c001441152192645222040X60"
  val title: String?,        // feed.title.contents[0].text_content.text
  val text: String,          // feed.contents.contents[].text_content.text 拼接（含 \n）
  val authorName: String,    // feed.poster.nick
  val authorId: Long,       // feed.poster.id
  val authorAvatar: String,  // feed.poster.icon.iconUrl
  val time: Long,            // feed.createTime（unix 秒；另 feed.share.channelShareInfo.feedPublishAt 同值）
  val ip: String?,           // feed.ip_location_province，如 "四川"
  val likeCount: Long,       // feed.total_like
  val commentCount: Long,    // feed.commentCount
  val collectCount: Long,    // feed.total_collect
  val images: List<Img>,     // feed.images[]
  val videos: List<Any>,     // feed.videos[]（与 images 同层）
)
// feed.images[] 每项：picUrl(签名直链), vecImageUrl, width, height, picId, is_gif, orig_size, layerPicUrl
// feed.contents.contents[] 每项键：text_content{text}, images[], type, topic_content, at_content,
//   url_content, emoji_content, channel_content, guild_content, icon_content, pattern_id
// 富文本：feed.patternInfo（JSON 字符串）type 1:text / 2:emoji / 5:link / 6:image / 9:newline + textAlignment
// 帖子页：https://pd.qq.com/g/{guild_id}/post/{feed.id}
// 频道名：feed.channelInfo.guild_name（guild 元数据在列表第一页 channelInfo）
```

帖子页 `view`（阅读量，如 39744）与 `share`（转发 136）只在**分享页 ark JSON**里出现，vecFeed 未见。

## 7. 分享页 SSR 解析（免登录兜底，两类链接）

### 7.1 频道分享链 `pd.qq.com/s/{code}`（含 `?b=2` 等参数）、`/hs/{code}`

- GET（浏览器 UA）→ 200，~150-300KB SSR HTML，无挑战
- 页面内嵌**双重转义**的 ark JSON（`app: com.tencent.forum`）。Kotlin 正则（对原始 HTML 匹配，注意 `\\\"` 是页面里字面的反斜杠+引号）：

```kotlin
val feedId  = Regex("""\\\\"feed_id\\\\"\\s*:\\s*\\\\"(B_[A-Za-z0-9]+)\\\\"""").find(html)?.groupValues?.get(1)
val guildId = Regex("""\\\\"guild_id\\\\"\\s*:\\s*(\\d{15,})""").find(html)?.groupValues?.get(1)
val pics    = Regex("""\\\\"pic_url\\\\"\\s*:\\s*\\\\"((?:[^"\\\\]|\\\\.)+?)\\\\"""").findAll(html).map { it.groupValues[1] }.toList()
val texts   = Regex("""\\\\"text\\\\"\\s*:\\s*\\\\"((?:[^"\\\\]|\\\\.)*)\\\\"""").findAll(html).map { it.groupValues[1] }.toList()
```

- 取到 `feedId + guild_id` 后可直接走 §5 RPC 补全结构化数据（比正则更稳）
- `\u002F` 等 JSON 转义：把片段包成 `"...内容..."` 后用 JSON 解析器解一次
- `/hs/` 页面数据完整但**无 guild_id**（RPC 不可用，页面数据已够用）
- 直链 `/g/{guild_number}/post/{id}`：URL 里即有短码 + feedId，可跳过页面解析直接 RPC

### 7.2 空友爱看分享链 `h5.qzone.qq.com/universal-share/share?busi_data=...&data=...&svctype=1&tempid=h5_feed&feed_action_domain_type=3&banner_type=1`

- 无 cookie GET（浏览器 UA）→ 200，~175KB SSR HTML，无「QQ内打开」墙
- 数据路径：HTML 内嵌 Nuxt devalue 数组中 `data.useServerFetchTemplate.data.template_data`（**JSON 字符串**，需再解一层）
- 参考实现：`D:\Projects\2027\VIBES\qq_parser\qq_parser.py`（devalue flat array 解码，支持 Ref/Map/Set 标签 + 循环引用）——移植 Kotlin 需实现同款 devalue 解码（核心 ~100 行：flat 数组按索引回填 + 特殊标签处理）
- 解出字段（对齐 qq_parser 归一化输出）：`id`、`share_id`、正文 `text`、作者（nick/uin/avatar qh.hlogo.cn）、时间、图片（m.qpic.cn，含宽高）、stats（like/comment/share/upvote）、评论列表（每条含作者、点赞数、正文）及嵌套回复、`jump_url`（mqqapi://qzoneschema）

## 8. 图片下载规则

| 域名 | Referer | 签名 |
|---|---|---|
| `channel.qpic.cn`、`channel*.photo.store.qq.com`（频道图） | 不需要 | 长期有效 |
| `m.qpic.cn`（qzone 图） | **必须** `Referer: https://h5.qzone.qq.com/` | `tm=` 签名 **~1h 过期** |

→ 图片必须抓取当场下载/转存，不能只存 URL。

## 9. 错误码表（实测）

| retcode | 含义 | 处理 |
|---|---|---|
| 0 | 成功 | — |
| 153 | 限流 | 退避重试（5s × attempt） |
| 10000 | 参数错误（APISIX `[backend] 参数错误`） | 检查 guild_id/guild_number 形式（短码 vs base64 vs 数字） |
| 10006 | 缺 Cookie | 带假 `p_uin=144115359999999999` |
| 4001 | not authorized（qzone-public 路由无登录态） | 免登录下放弃该路由 |
| 4003 | p_skey 无效（auth 评论接口） | 免登录不可用 |

## 10. 空友爱看登录态 API（免登录不可行，备查）

- Root：`https://h5.qzone.qq.com/http2rpc/gotrpc/v1/{service}/{method}?g_tk={gtk}`
- 凭据：Cookie `uin=o{uin}; p_uin=o{uin}; skey=...; p_skey=...`
- `g_tk = bkn(p_skey || skey)`：`hash=5381; for c in key: hash += (hash<<5) + c.code; gtk = hash and 0x7fffffff`
- 头：`Origin: https://h5.qzone.qq.com`、`Referer: https://h5.qzone.qq.com/pc-qzone/index.html`、`x-web-qua: V1_HT5_QZ_9.9.32_001_IDC_B`、`x-oidb: {"uint32_command":"0xXXXX","uint32_service_type":"Y"}`
- 主要路由（oidb = command_serviceType）：
  - feeds：`trpc.qzone.feeds_reader.FeedsReader/GetPublicRecomFeeds`（0x9a38_0）
  - detail：`FeedsReader/GetFeedDetail`（0x97b1_1）；comments：`GetComment`（0x9bfd_1）；replies：`GetReplies`（0x9bfe_1）
  - 互动写：DoLike 0x9699_1 / UnLike 0x969c_1 / Upvote 0x9d18_1 / Downvote 0x9d19_1 / Follow 0x9d1a_1 / AddComment 0x9676_1 / AddReply 0x9677_1 / ForwardFeed 0x969a_1 / BatchEntranceWhitelist 0x9741_0
- feeds body：`{refresh_id:"{uin}_{timestamp}", attach_info?:<游标>, last_client_feed_union_id?}`；响应 `data.{feeds[], has_more, attach_info}`；feed 条目取 `.feed`，其 `cell_common.union_id`（uf_key/ugc_id/feed_id/ext_ids）为不透明对象，详情/评论/互动须原样回传
- 响应包络：`retcode !== 0` 即失败；细节见 NapCat `napcat-core/data/qzone-public.ts`

## 11. Kotlin 实现选型

- 免登录：OkHttp + kotlinx.serialization（纯 HTTP，无挑战/签名；与服务端 Workers 共用协议）
- 将来允许登录：`org.ntqqrev:acidify-core`（LagrangeDev/acidify，Kotlin Multiplatform，NTQQ 协议 + QzoneApi.kt + FeedsReader proto + QR 登录）
- 参考实现：RSSHub `lib/routes/qq/pd/guild.ts`、qchancrawler（PyPI）、qq_parser.py（SSR/devalue）

## 12. 已知坑

- 假 p_uin Cookie 必带（10006）；翻页必须回传 feedAttchInfo 游标（pageNum 拼错全重复）
- GetChannelTimelineFeeds 只认 URL 短码 guild_number，不认 base64
- /hs/ 页面无 guild_id → 不能走 RPC
- qzone 图片 ~1h 过期 + 必须 Referer
- 未验证：Workers 出口 IP 风控（本机实测全通）