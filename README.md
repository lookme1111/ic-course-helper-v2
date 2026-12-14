# IC 课程辅助 v2.0.0

> 关于 IC 制造虚拟仿真平台的插件，因为偷懒，索性把平台的接口全抓了一遍，做成了这个扩展。

课程页要一节节点进去、视频挂着、文档翻完，进度条才动一格；章节练习的答案要去点「查看答案」才知道；实训那套三维场景的交互数据藏在 `interaction` 接口里。懒得一步步来，于是有了它：

**Chrome MV3 扩展 v2：课程视频/文档上报 · 学习文档回查 · 章节练习答案展示与勾选 · 实训交互数据 · 网络记录与改包重发**

接口全部来自实测探针，README 里每条都标了出处行号（`1.txt`）。

```
ic-course-helper-v2/
├── manifest.json   扩展清单（MV3）
├── content.js      全部逻辑，单文件自包含，可粘进 F12 Console 直接跑
├── popup.js        弹窗按钮 → content script 消息
├── popup.html      弹窗界面
├── recon.js        一次性侦察脚本（Console 粘贴，导出 ic-recon-*.json）
├── assets/         赞赏码
└── README.md       本文件
```

## 一、接口证据表

| 接口 | 方法 / 编码 | 证据 | v2 用途 |
|---|---|---|---|
| `/course/all/getCourseTree` | GET | `1.txt:269` | 取课程树，只取叶子小节 |
| `/course/all/getCatalogAllInfo?catalogId=` | GET | `1.txt:290` | `data.pictureList[].videoList[].id` 取视频/文档条目 id |
| `/study/student/studyProgress` | POST `application/x-www-form-urlencoded`，body `catalogId=V&videoId=V&time=9999` | `1.txt:296-299` | 上报视频/文档学习进度 |
| `/study/student/getProgress` | GET | `1.txt:419` | 回查 `courseName / courseRate / catalogProgressDtoList[].catalogRate` |
| `/exam/all/getTestQuestion?catalogId=` | GET | `1.txt:191` | 取 `singleSelectList / multipleSelectList / judgeList`，含 `trueAnswer`、`questionDetail` |
| `/exam/all/getAllTestList` | POST `multipart/form-data`，`pageIndex/pageSize/search=null/draw=1` | `1.txt:439-441` | 考试与练习完成情况 |
| `/interaction/all/getByCatalogId?catalogId=&isBase=1|0` | GET | `1.txt:4`、`1.txt:11` | 实训 interaction 基础/附加数据 |
| `/studentInteractionExam/student/getExamList` | GET | `1.txt:220` | 仿真考核列表 |
| `/studentInteractionExam/student/showExamPage?examId=` | GET | `1.txt:227` | 仿真考核答题页 |

三维场景资源另在 `http://192.168.0.110/u3d/<章>/<节>//index.html`（`1.txt:38`、`1.txt:92`），`Build/*.unityweb`（`1.txt:173`、`1.txt:182`）。扩展不碰这部分，只在「记录」页能看到它们发出的请求。

## 二、v1 缺陷 → v2 修复

| # | v1 的问题 | 后果 | v2 做法 |
|---|---|---|---|
| 1 | `studyProgress` 用 `Content-Type: application/json` + JSON body（v1 `content.js:33-38, 60-64`） | 服务端按表单参数取值，JSON 解不出来，上报等于没发 | 改 `x-www-form-urlencoded`，`URLSearchParams` 编码，与探针一致 |
| 2 | 课程树 `walk` 把每个 `id` 都当章节（v1 `content.js:73-77`） | 父节点也去拉 `getCatalogAllInfo`，报错、白耗请求 | 只取 `courseCatalogDtos` 为空的叶子节点 |
| 3 | 考试页整段自禁用（v1 `content.js:14, 30-32`） | 考试页连只读查询都用不了 | 保留全部功能；考试页额外提示并自动开启记录器 |
| 4 | 没有进度回查 | 上报后不知道成没成 | 新增「查进度」，按章节渲染百分比表格 |
| 5 | 答案面板不能复制 | 得肉眼抄 | 「复制」按钮，纯文本 `题目 → 答案` |
| 6 | `fillOne` 只猜一种 `name` 格式（v1 `content.js:94`） | 换页面就勾不上 | 5 种 `name` 候选 + 按选项序号兜底 |
| 7 | 无超时、无重试、无停止 | 一条卡死整轮 | `AbortController` 超时 + 指数退避重试 + 停止开关 |
| 8 | 课程树每次全量重拉 | 30 个小节要等 | `sessionStorage` 缓存 10 分钟，可强制刷新 |
| 9 | 没有原始数据出口 | 换机器/离线分析没素材 | 「整套导出」一次拉齐树+视频+题目+interaction+进度+成绩单，落 JSON |
| 10 | 看不到页面真实请求 | 仿真考核提交格式无从得知 | 记录器：monkey-patch `fetch`/`XMLHttpRequest`，记录 method/url/body/status/响应，支持改包重发 |

## 三、安装

1. `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选本目录。
2. 刷新平台页 `http://192.168.1.252:8081`，右下角出现面板。
3. 换 IP 的话改 `manifest.json` 里 `host_permissions` 与 `matches` 两处（同一组地址），或者不装扩展，直接把 `content.js` 全文粘进 F12 Console——它不依赖任何 `chrome.*` API。

## 四、功能

**视频 / 文档上报**
- 上报本章：读 URL 的 `catalogId`，拉该章 `videoList`，逐条 POST `time=9999`。
- 上报全部：课程树叶子逐个上报，单章失败不影响后续，结束打印 `成功/总数/失败`。
- 停止：置标志位，当前请求结束后退出。
- 说明：平台进度模型只认 `videoId` 这一条通道。PPT/PDF 型小节如果挂了自己的 `videoList` 条目就能一并上报；纯文档、无对应条目的章节不会出现在进度里——这是平台口径，不是扩展漏掉。

**章节练习**
- 看答案：右侧浮层列出单选/多选/判断的题干、`trueAnswer`、`questionDetail`。
- 看答案并勾选：按 `trueAnswer` 勾选页面 radio/checkbox，再点「查看答案」并确认弹窗（`.swal2-confirm` / Element 主按钮 / layui 按钮）。

**只读查询**
- 实训数据：`getByCatalogId` 的 `isBase=1` 与 `isBase=0` 两份原文，可复制。
- 考试列表：`getAllTestList` 渲染成表（名称 / 所属章节 / 正确数 / 状态）。
- 仿真考核：`getExamList` 原文。

**数据与记录**
- 整套导出：一次落盘 `ic-bundle-*.json`。
- 记录：页面发出的非静态资源请求（跳过 js/css/图片/字体/`.unityweb`/`.wasm` 等），显示 `method url → status (耗时)`，展开有请求体与响应片段；「重发」可编辑请求体原样再发一次。
- 导出记录：`ic-netlog-*.json`。

## 五、已验证 / 未验证

已验证（探针跑通过的事实）：
- 上面证据表里每个接口的路径、方法、编码、关键字段名；
- `getCatalogAllInfo` 的条目在 `data.pictureList[].videoList[]`，进度上报只收 `videoId`；
- 课程树叶子判定为 `courseCatalogDtos` 为空；
- 进度结构 `courseName / courseRate / catalogProgressDtoList[].catalogName|catalogRate`；
- 练习结构 `singleSelectList / multipleSelectList / judgeList` 三项，字段 `question / trueAnswer / questionDetail`；
- 课程树一章 30 个叶子小节（`1.txt:282-390` 列出的 1.1–7.9）。

未验证（代码里按候选多路兜底，不保证一次命中）：
- 文档型小节（PPT/PDF）是否也走同一条 `videoId` 通道——需要在文档小节操作一次，看「记录」里 `studyProgress` 的 `videoId` 取的是什么。有值即走同一通道，无请求则平台不计文档进度。
- 页面表单里选项输入的 `name` 究竟是 `singleSelectList[0].studentAnswer` 还是同组无下标；v2 依次尝试 5 种候选，再按同组输入顺序 + 选项序号兜底。勾不上就在 Console 里跑 `document.querySelectorAll('input[type=radio]')[0].name` 看真实格式。
- 多选答案分隔符：探针只证明字段存在，没证明分隔符；v2 按 `. , 、 ; | / 空格` 全拆，纯字母串再逐字符拆。
- 正式考试/仿真考核的**提交**接口与报文（`1.txt` 只到 `showExamPage`，没有抓到提交）。v1 README 提到「服务端 AES + digestData」，但没有任何请求样本，不臆造。需要时：进考试页 → 记录器会抓到提交请求 → 「重发」里改包。抓到一次后把 method/url/body 结构发给我即可固化成正式功能。

## 六、排错

| 现象 | 处理 |
|---|---|
| 面板不出现 | 确认在 `192.168.1.252:8081` 等已声明地址下；刷新；或 Console 粘 `content.js` |
| 上报后进度不变 | 「查进度」看 `catalogRate`；若某章 0%，说明该章 `videoList` 为空（纯 PPT/音频小节不计视频进度） |
| 上报全 401/403 | 没登录或会话过期，重新登录 |
| 勾选勾错位置 | 该页 `name` 格式不在候选内，用 Console 查真实 `name` 后改 `checkOne` 的候选数组 |
| 记录页空白 | 开关默认开；刷新页面后再操作，记录器只从注入那一刻开始抓 |

## 七、自测（node + jsdom，不需要浏览器）

```bash
npm i jsdom
node test/smoke.test.js ./content.js
```

`test/smoke.test.js` 用假 fetch 覆盖了 9 类断言：form 编码、叶子裁剪、进度渲染、单选/多选/判断勾选、记录器、multipart 字段、interaction 双 isBase、stop 不崩。当前 26 项全绿。改完 `content.js` 跑一遍即可回归。

## 八、回滚

删除扩展目录 → `chrome://extensions` 里点「移除」；页面无残留（脚本只挂自己创建的 DOM 节点与 localStorage 键 `ic-helper-v2:config`，清理：`localStorage.removeItem('ic-helper-v2:config')`）。

## 九、文件哈希

安装后可用 `certutil -hashfile content.js SHA256` 核对，与 Release 里给出的哈希一致即未被改动。

## 十、赞赏

要是它替你省了半个下午，扫码请我喝杯奶茶。

<p align="center">
  <img src="assets/reward-wechat.jpg" width="420" alt="微信赞赏码">
</p>

微信扫一扫即可，收款方「`十部邢(**虎)`」。
