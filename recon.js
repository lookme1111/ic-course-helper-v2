/*!
 * IC 平台侦察脚本 recon.js —— 从 1.txt 的探针日志整理成一次可跑完的版本
 * 用法：登录平台后 F12 Console 粘贴执行，结果自动下载 ic-recon-<时间>.json
 * 只做只读 GET/POST 查询，不上报进度、不提交任何成绩。
 */
(async function () {
  'use strict';
  var log = function () { console.log.apply(console, ['[recon]'].concat([].slice.call(arguments))); };
  var origin = location.origin;

  function unwrap(r) { return (r && typeof r === 'object' && r.data !== undefined) ? r.data : r; }

  async function j(url, opt) {
    var res = await fetch(url.indexOf('http') === 0 ? url : origin + url, Object.assign({ credentials: 'include' }, opt || {}));
    var txt = await res.text();
    try { return { status: res.status, json: JSON.parse(txt) }; }
    catch (e) { return { status: res.status, json: null, text: txt.slice(0, 500) }; }
  }

  function leaves(node, out) {
    out = out || [];
    var kids = (node && node.courseCatalogDtos) || [];
    if (kids.length) { kids.forEach(function (k) { leaves(k, out); }); return out; }
    var id = node && (node.id || node.catalogId);
    if (id) out.push({ id: id, name: node.name || node.catalogName || '' });
    return out;
  }

  var report = { at: new Date().toISOString(), origin: origin, path: location.pathname, chapters: [], questions: {}, interactions: {}, progress: null, testList: null, simExamList: null };

  // 1. 课程树
  var tree = await j('/course/all/getCourseTree');
  var data = unwrap(tree.json);
  var chs = [];
  if (Array.isArray(data)) data.forEach(function (n) { leaves(n, chs); });
  else leaves(data, chs);
  log('叶子小节', chs.length);

  // 2. 逐章：视频 / 题目 / interaction
  for (var i = 0; i < chs.length; i++) {
    var c = chs[i];
    var info = await j('/course/all/getCatalogAllInfo?catalogId=' + encodeURIComponent(c.id));
    var vids = [];
    var d = unwrap(info.json) || {};
    (d.pictureList || []).forEach(function (p) {
      (p.videoList || []).forEach(function (v) { vids.push(v.id || v.videoId); });
    });
    var q = await j('/exam/all/getTestQuestion?catalogId=' + encodeURIComponent(c.id));
    var qd = unwrap(q.json) || {};
    var qCount = (qd.singleSelectList || []).length + (qd.multipleSelectList || []).length + (qd.judgeList || []).length;
    var ib = await j('/interaction/all/getByCatalogId?catalogId=' + encodeURIComponent(c.id) + '&isBase=1');
    var ie = await j('/interaction/all/getByCatalogId?catalogId=' + encodeURIComponent(c.id) + '&isBase=0');
    report.chapters.push({ name: c.name, id: c.id, videos: vids.length, videoIds: vids, questions: qCount });
    report.questions[c.id] = q.json;
    report.interactions[c.id] = { base: ib.json, extra: ie.json };
    log((i + 1) + '/' + chs.length, c.name, '视频', vids.length, '题目', qCount);
    await new Promise(function (r) { setTimeout(r, 100); });
  }

  // 3. 学习进度
  var p = await j('/study/student/getProgress');
  report.progress = p.json;
  log('进度', JSON.stringify(p.json).length, '字节');

  // 4. 成绩/练习列表（分页表单）
  var fd = new FormData();
  fd.append('pageIndex', 1); fd.append('pageSize', 500); fd.append('search', null); fd.append('draw', 1);
  var tl = await j('/exam/all/getAllTestList', { method: 'POST', body: fd });
  report.testList = tl.json;
  log('考试列表', (unwrap(tl.json) && (unwrap(tl.json).length || (unwrap(tl.json).list || []).length)) || 0, '条');

  // 5. 仿真考核列表
  report.simExamList = (await j('/studentInteractionExam/student/getExamList')).json;
  log('仿真考核', JSON.stringify(report.simExamList).length, '字节');

  // 6. 页面内联脚本里的接口清单
  var eps = {};
  [].forEach.call(document.querySelectorAll('script'), function (s, idx) {
    var t = s.textContent || '';
    if (!t.trim()) return;
    var m = t.match(/["'`](\/[A-Za-z0-9_\-/]{3,})["'`]/g) || [];
    m.forEach(function (e) {
      var p2 = e.slice(1, -1);
      eps[p2] = true;
    });
  });
  report.endpoints = Object.keys(eps).sort();
  log('页面脚本里出现', report.endpoints.length, '个接口路径');

  // 7. 落盘
  var blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ic-recon-' + Date.now() + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  log('已下载 ic-recon-*.json');
  return report;
})();
