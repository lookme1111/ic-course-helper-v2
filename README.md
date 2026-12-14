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



## 赞赏

如果对您有所帮助可以请我喝杯奶茶吗，谢谢!

<p align="center">
  <img src="assets/reward-wechat.jpg" width="420" alt="微信赞赏码">
</p>

微信扫一扫即可。
