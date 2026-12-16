# 搜索引擎收录

站点地图位于 `/sitemap.xml`，`/robots.txt` 会声明它。只提交站点地图里的公开页面，不要提交私密材质、账户页、API 或带搜索筛选条件的地址。

- **Google**：在已验证站点的 Search Console「站点地图」里提交 `sitemap.xml`。首页或新版手册等少量关键页可用「网址检查」请求编入索引。
- **百度**：在已验证站点的百度搜索资源平台「普通收录」提交站点地图；若平台只接受普通 URL 集合而站点地图是索引，提交其中的 XML 分片。
- **Bing、Yandex 等**：Bing Webmaster Tools 可接收站点地图。对新增或实质变更的公开页面，也可用 [IndexNow](https://www.indexnow.org/zh_cn/documentation) 通知参与的引擎。无需把同一批地址分别提交给每家。

启用 Bing 自动提交后，超级管理员可在「管理面板 → 后台任务 → 搜索引擎提交」点击「加入 Bing 提交队列」。这只为尚无 Bing 记录的公开材质创建任务，不会重新提交已成功的记录，也不会创建 Google 或百度任务。「重试 Bing」只重新排队失败的公开材质；没有失败任务时不会创建新任务。入队后由后台执行，搜索引擎接收不等于已收录。

## 部署 IndexNow

设置公开变量 `INDEXNOW_KEY`（不是账号密码）。部署后确认 `https://站点域名/indexnow-key.txt` 返回 200，正文与配置值相同，再向 `https://api.indexnow.org/indexnow` 提交 JSON：`host` 使用站点域名，`key` 是配置值，`keyLocation` 是该验证文件的完整地址，`urlList` 是本次真实变更的公开 URL。响应 200 表示已接收，202 表示已接收、待验证；两者均不代表已经收录。

AI 搜索优先使用可直接读取的公开手册与材质详情。确认 CDN 没有误拦要覆盖的搜索爬虫；搜索与训练许可分开管理。
