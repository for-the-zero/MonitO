# AGENT.md

这是一个Monorepo，含有多个模块，在服务端与客户端的通信中相互关联，代码上并无直接关联（不会跨模块调用）
注意要参考types.d.ts

## 代码上的模块

### /desktop和/web

仅占位，无代码

桌面端为Avalonia，Web端为Astro.js+Svelte（与前端不在同一域名同一服务）

### /server

Cloudflare Workers后端

### /mobile

Kotlin客户端，使用shizuku/无障碍+通知保活，通过通知显示日志与快速转发链接

### /neko

[Project N.E.K.O.](https://project-neko.online/zh-CN/plugins/)插件

## 功能上的模块

### syncurrent

将自己手机和电脑在活跃时所在的软件和状态定时同步至服务器并可通过api获取数据

### sharentry

在BlueSky、Telegram Channel上同步发送日记，但不一定是全都要发，是可选择性的

从手机客户端内部发送或是解析X链接发送，自动根据平台限制拆分为子帖

通过客户端转发一些东西到Telegram Channel中，需要对内容进行解析，解析失败则仅发送链接

### activityard

爬取并保留近期各个个人社交媒体平台的活跃情况并进行整合且可通过api获取数据

此处也包含来自sharentry的日记（仅发布到Telegram Channel的部分）（sharentry直接给activityard不用再去爬取）和转发（需要爬取，不直接给，仅计算每日个数，算入特殊项）

通过Telegram Bot进行全量转发

### 关于 Telegram

Bot加入三个Channel且均有管理员权限

- 只有日记
- 只有转发
- activityard中普通内容的转发（不转发sharentry）

### 支持平台

抓取+转发：
- Telegram (WebHook顺便能拿我主动发图片时的file_id)(bot)
- X(fxtwitter+api.sh)
- Bilibili(public+receive+api.sh)

仅转发：
- QQ频道/空间(空友爱看)
- 知乎(jina/exa/tavily)

仅抓取：
- 个人博客rss(fetch)
- Github(api)
- Linux.Do(api)
- Milkloud(oauth)
- vibecafe