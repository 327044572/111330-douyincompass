> **📥 工具箱下载地址（Windows / macOS / Android）**：[https://111330.com](https://111330.com)  
> **🌐 官方网站 / 官网地址**：[https://111330.com](https://111330.com)

# 抖音罗盘助手

巨量百应 / 抖音罗盘榜单助手（`com.111330.douyincompass`，保持器**网页插件**）。

移植自 111330.com 的「抖音罗盘工具」（原 Chrome 扩展 / Electron 程序）：把插件勾给
「巨量百应」账号之后，用保持器的账号浏览器打开罗盘榜单页，插件会自动注入页面——
页面右侧出现红色圆钮，点开是页内的「视频复制列表」弹窗：全选、加载全部、复制选中。
点榜单里的封面，用系统浏览器打开对应的抖音视频。

插件**没有自己的窗口和登录**，用的是账号浏览器里已有的罗盘登录态。

## 功能

- **页面内接管榜单接口**：content 脚本注入页面主世界，复制页面自己发出的
  `XMLHttpRequest` / `fetch` 响应。不主动请求榜单、不改写响应、不绕过任何登录或权限限制。
- **多个榜单**：支持原程序的六个接口和八个榜单页地址，另外加上直播榜详情页的
  「短视频引流数据」表格：
  - 短视频带货榜 `compass.jinritemai.com/shop/chance/video-talent-rank`
  - 视频榜 `compass.jinritemai.com/shop/chance/video-rank`
  - 商品短视频榜 `compass.jinritemai.com/shop/chance/product-rank`
  - 达人视频榜 `compass.jinritemai.com/talent/video-rank`
  - 直播榜详情 `compass.jinritemai.com/shop/chance/rank-live/detail`
    （拦截 `compete_room/drainage_video_list`，即页面上的「短视频引流数据」）

  当前已经拦截到的榜单都列在弹窗顶部的下拉框里，切换时各自保留数据。
- **加载全部**：点弹窗里的「加载全部」，插件只点页面自己的「下一页」按钮，
  等页面发出新的榜单请求再合并，直到没有下一页。不自己拼 `page_no`（接口参数带签名）。
- **视频复制列表**：页内弹窗，默认全选，顶部显示「已加载 N 条 / 共 M 条」；
  「复制选中」按排名排序、按 `video_id` 去重，一行一条 `https://www.douyin.com/video/<id>`。
  接口只返回 `video_ref` 时，用页面自己的登录态调用 `entity_by_ref` 换取 `video_id`；
  解析成功和当天被额度拦下的 ref 都记在本机，避免重复消耗额度。
- **按店铺分类**：行业视频榜这类页面一个榜单里混着不同店铺（账号）的视频，
  弹窗里会把它们按店铺/商品/作者聚在一起，每组插一条分类标题并显示条数，
  顶部「分类」下拉可以只看某一个店铺（如「甲店（2）」）。
  「全部分类」时按组内最好排名排组、组内按排名，复制出来的链接也是这个顺序。
  接口里没有店铺字段时退回用作者名，商品榜退回用商品名。
- **点封面跳抖音视频**：弹窗里点封面，或直接点罗盘页面榜单里的封面，命中已拦截的记录时
  用系统浏览器打开抖音视频页（只放行 `https://www.douyin.com/video/<数字>`）。
- **圆钮位置**：默认在页面右侧中间（距右边 20px、距顶部 35%）。页面自己的侧栏、客服浮层
  或横幅把它盖住、或把它挤出屏幕时，插件会自动换到右下角 / 右上方 / 左侧；
  关键样式写在进行内，即使页面的 CSP 拦了样式注入，圆钮也还是红色圆形、点得到。
- **字段**：排名、封面、标题、作者 / 抖音号、播放、点赞、转化、日期、视频链接状态。
  接口没有返回的字段显示 `-`；排名缺失时按返回顺序补。
- **时间范围**：全部时间 / 今天 / 近 7 天 / 近 30 天。按记录里的 `stat_date`、`publish_time`
  等日期字段过滤；接口不返回日期的记录在任何范围下都保留（界面上会提示有多少条没有日期字段）。
  这是原程序没有的额外功能，默认「全部时间」。

## 使用

1. 在保持器「插件中心」安装本插件后，把它勾给要做罗盘的「巨量百应」账号
   （网页插件只对绑定了它的账号注入）。
2. 用这个账号的浏览器打开罗盘榜单页（例如
   `https://compass.jinritemai.com/shop/chance/video-talent-rank`），在页面里正常登录。
3. 页面右侧出现红色圆钮，点开「视频复制列表」。
4. 需要整份榜单时先点「加载全部」，等状态变成「已加载 N 条 / 共 M 条」。
5. 勾选需要导出的条目（默认全选），点「复制选中」，链接就在剪贴板里了。

## 目录

```
manifest.json        插件声明（网页插件：matches / content / styles / main）
content.js           页面隔离世界：红色圆钮、复制列表弹窗、加载全部、封面点击、DOM 兜底
styles.css           页内样式（.dc-*，全部 fixed 浮层，不碰页面布局）
main.js              账号进程：榜单解析与合并、时间筛选、剪贴板、打开抖音、video_ref 缓存
lib/endpoints.js     六个榜单接口的识别、榜单名、页码提取
lib/parse.js         六种返回结构的解析与字段兜底
lib/links.js         抖音链接拼装、按排名排序、去重
lib/range.js         时间范围过滤
```

## 实现与限制（如实说明）

- content 脚本跑在**隔离世界**，碰不到页面自己的 `XMLHttpRequest`，所以用一段内嵌的
  `pageHook` 通过 `<script>` 注入到页面主世界，再用 `postMessage` 把响应转回来。
- content 在 DOMContentLoaded 才注入，**首次进入榜单页的那一次请求可能已经发出**。
  点一次「下一页」或切换榜单 / 筛选后，之后的请求都能抓到。
  （实测：真实罗盘页的榜单请求由页面自己的 defer 脚本在 DOMContentLoaded 之前发出，
  所以进页面后第一次往往是「没抓到」；要彻底解决需要让宿主在 document-start 就注入 content。）
- 页面若使用严格 CSP 拦住内联脚本，主世界钩子注入会失败，此时自动退回**读页面 DOM**
  （`aurora-table` 行）。DOM 模式下拿不到 `video_ref`，所以**复制链接不可用**，
  弹窗会明确提示，不会假装成功。
- 如果页面在 Web Worker 里请求接口，主世界的包装接不到。
- `entity_by_ref` 有每日预览额度；额度用完时当天无法解析的 `video_ref` 会跳过，
  第二天自动重试。
- 榜单数据只保存在内存里，关掉页面就没了；`video_ref → video_id` 缓存保存在
  `<userData>/plugin-data/com.111330.douyincompass/video-id-cache.json`。

## 开发与测试

```bash
# 单元测试（纯 Node）
node tests/plugin_douyincompass_unit.js

# 端到端（Electron，真实 webview 注入 + 本机模拟罗盘页）
npx electron tests/plugin_douyincompass_e2e.js

# 打包
node scripts/pack-plugin.js plugins/com.111330.douyincompass
```

端到端测试使用临时 userData 和隔离的插件市场，装真实 `.zpk`、建测试账号并绑定插件，
再打开真实 webview 加载本机模拟罗盘页（页面自己发 XHR），不会访问真实抖音 / 巨量百应。

## 说明

- 只读取页面自己已经拿到的榜单数据，不主动请求榜单接口、不解密、不做签名计算。
- 榜单内容和视频版权归原作者和平台所有，请仅用于个人分析，不要用于违规抓取或传播。
