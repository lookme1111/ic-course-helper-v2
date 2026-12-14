

# IC 课程辅助 v2.0.0

> 关于 IC 制造虚拟仿真平台的插件，因为偷懒，索性把平台的接口全抓了一遍，做成了这个扩展。

**Chrome MV3 扩展 v2：课程视频/文档上报 · 学习文档回查 · 章节练习答案展示与勾选 · 实训交互数据 · 网络记录与改包重发**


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

## 安装

1. `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选本目录。
2. 刷新平台页 `http://192.168.1.252:8081`，右下角出现面板。
3. 换 IP 的话改 `manifest.json` 里 `host_permissions` 与 `matches` 两处（同一组地址），或者不装扩展，直接把 `content.js` 全文粘进 F12 Console——它不依赖任何 `chrome.*` API。

## 赞赏

如果对您有所帮助,可以请我喝杯奶茶吗，谢谢!

<p align="center">
  <img src="ic-course-helper-v2/assets/reward-wechat.jpg" width="420" alt="微信赞赏码">
</p>

微信扫一扫即可。










