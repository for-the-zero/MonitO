- server
- - sharentry
- - - /sharentry/diary
- - - - 解析X
- - - - 同步
- - - /sharentry/forward
- - - - spiders
- - - - - linux.do
- - - - - qq
- - - - - tg
- - - - - bili
- - - - - zh
- - - - 同步
- - activityard
- - - spiders
- - - - - rss
- - - - - github
- - - - - milkloud
- - - - - vibecafe
- - - 爬取调度
- - - api
- - ai
- - - short
- - - long
- admin(temp)(vibe)
- desktop
- mobile(vibe)
- neko(vibe)
- web(later)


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