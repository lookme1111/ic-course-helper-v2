'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');

const target = process.argv[2];
if (!target) { console.error('usage: node test.js <content.js>'); process.exit(2); }
const code = fs.readFileSync(target, 'utf8');

const ORIGIN = 'http://192.168.1.252:8081';
const dom = new JSDOM(`<!doctype html><html><head></head><body>
  <input type="radio" name="singleSelectList[0].studentAnswer" value="A">
  <input type="radio" name="singleSelectList[0].studentAnswer" value="B">
  <input type="checkbox" name="multipleSelectList[0].studentAnswer" value="A">
  <input type="checkbox" name="multipleSelectList[0].studentAnswer" value="B">
  <input type="radio" name="judgeList[0].studentAnswer" value="true">
  <input type="radio" name="judgeList[0].studentAnswer" value="false">
</body></html>`, {
  url: ORIGIN + '/course/all/course?catalogId=CAT-1',
  runScripts: 'outside-only',
  pretendToBeVisual: true
});

const win = dom.window;
const calls = [];

function reply(obj, status = 200) {
  const text = JSON.stringify(obj);
  return { ok: status < 400, status, url: '', text: async () => text, clone: () => ({ text: async () => text }) };
}

const routes = {
  '/course/all/getCourseTree': () => reply({ state: 200, data: [{
    name: '根', id: 'ROOT', courseCatalogDtos: [
      { name: '1.2 ESD', id: 'CAT-1', courseCatalogDtos: [] },
      { name: '2.1 硅提纯', id: 'CAT-2', courseCatalogDtos: [] }
    ]
  }]}),
  '/course/all/getCatalogAllInfo': () => reply({ state: 200, data: { pictureList: [{ videoList: [{ id: 'V1' }, { id: 'V2' }] }] } }),
  '/study/student/studyProgress': () => reply({ state: 200 }),
  '/study/student/getProgress': () => reply({ state: 200, data: [{
    courseName: 'IC 基础', courseRate: 50,
    catalogProgressDtoList: [
      { catalogName: '1.2 ESD', catalogRate: 100 },
      { catalogName: '2.1 硅提纯', catalogRate: 0 }
    ]
  }]}),
  '/exam/all/getTestQuestion': () => reply({ state: 200, data: {
    singleSelectList: [{ question: 'q1', trueAnswer: 'B' }],
    multipleSelectList: [{ question: 'q2', trueAnswer: 'A,B' }],
    judgeList: [{ question: 'q3', trueAnswer: 'true' }]
  }}),
  '/exam/all/getAllTestList': () => reply({ state: 200, data: { list: [{ examName: '练习1', courseCatalogName: '1.2 ESD', correct: 5, examFinish: 1 }] } }),
  '/studentInteractionExam/student/getExamList': () => reply({ state: 200, data: [] }),
  '/interaction/all/getByCatalogId': () => reply({ state: 200, data: { ok: 1 } })
};

win.fetch = async (url, init) => {
  const u = String(url);
  const p = new URL(u).pathname;
  calls.push({
    url: u,
    path: p,
    search: new URL(u).search,
    method: (init && init.method) || 'GET',
    headers: (init && init.headers) || {},
    body: init && init.body
  });
  const fn = routes[p];
  return fn ? fn() : reply({ state: 404 }, 404);
};

const failures = [];
function ok(cond, label, extra) {
  if (cond) console.log('  PASS ' + label);
  else { failures.push(label + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + label + (extra ? ' :: ' + extra : '')); }
}

(async function () {
  win.eval(code);
  // jsdom 在 eval 时 readyState 仍为 loading，等 DOMContentLoaded 触发 boot
  await new Promise(r => setTimeout(r, 50));
  const H = win.__IC_HELPER__;
  ok(!!H, 'window.__IC_HELPER__ 暴露');
  ok(!!win.document.getElementById('ich-panel'), '面板已注入');
  ok(!!win.document.getElementById('ich-log'), '日志区存在');

  // 1. 本章上报：必须 form-urlencoded
  calls.length = 0;
  await H.run('report-one');
  const posts = calls.filter(c => c.path === '/study/student/studyProgress');
  ok(posts.length === 2, '本章上报 2 个视频', '实际 ' + posts.length);
  const ct = posts[0] && posts[0].headers['Content-Type'];
  ok(/application\/x-www-form-urlencoded/.test(ct || ''), 'Content-Type 为 form-urlencoded', ct);
  ok(posts[0].body === 'catalogId=CAT-1&videoId=V1&time=9999', '表单体字段与探针一致', posts[0].body);
  ok(posts[1].body === 'catalogId=CAT-1&videoId=V2&time=9999', '第二个视频表单体正确', posts[1].body);

  // 2. 全章上报：只跑叶子，且不请求 ROOT
  calls.length = 0;
  await H.run('report-all');
  const infoCalls = calls.filter(c => c.path === '/course/all/getCatalogAllInfo');
  ok(infoCalls.length === 2, '只对 2 个叶子拉 catalogInfo', '实际 ' + infoCalls.length);
  ok(!infoCalls.some(c => /catalogId=ROOT/.test(c.url)), '未对父节点 ROOT 发请求');
  const postAll = calls.filter(c => c.path === '/study/student/studyProgress');
  ok(postAll.length === 4, '共 4 条上报（2 章 × 2 视频）', '实际 ' + postAll.length);
  ok(postAll.every(c => /catalogId=CAT-[12]/.test(c.body)), '上报均指向叶子章节');

  // 3. 进度回查
  await H.run('progress');
  const out = win.document.getElementById('ich-result').innerHTML;
  ok(out.includes('IC 基础'), '结果区渲染课程名');
  ok(out.includes('100%') && out.includes('50%'), '渲染章节与总进度百分比');
  ok(out.includes('ich-ok') && out.includes('ich-zero'), '进度分级样式生效');

  // 4. 练习答案 + 自动勾选
  await H.run('quiz-fill');
  const pick = (sel) => [...win.document.querySelectorAll(sel)].map(e => e.value + ':' + e.checked).join(',');
  ok(/B:true/.test(pick('input[name="singleSelectList[0].studentAnswer"]')), '单选按 trueAnswer 勾选 B', pick('input[name="singleSelectList[0].studentAnswer"]'));
  ok(/A:true,B:true/.test(pick('input[name="multipleSelectList[0].studentAnswer"]')), '多选按 A,B 双勾', pick('input[name="multipleSelectList[0].studentAnswer"]'));
  ok(/true:true/.test(pick('input[name="judgeList[0].studentAnswer"]')), '判断题勾选 true', pick('input[name="judgeList[0].studentAnswer"]'));
  ok(!!win.document.getElementById('ich-answer-panel'), '答案浮层已渲染');

  // 5. 记录器
  const recs = H.records();
  ok(recs.length > 0, '记录器抓到请求', String(recs.length));
  ok(recs.some(r => r.url.includes('/study/student/studyProgress')), '记录里含 studyProgress');
  ok(recs.every(r => r.res && r.res.length > 0), '每条记录带响应体');

  // 6. 考试列表渲染
  await H.run('test-list');
  const tl = win.document.getElementById('ich-result').innerHTML;
  ok(tl.includes('练习1'), '考试列表渲染名称');
  const tlCall = calls.filter(c => c.path === '/exam/all/getAllTestList').pop();
  ok(tlCall && tlCall.body instanceof win.FormData, 'getAllTestList 用 multipart FormData');
  ok(String(tlCall.body.get('search')) === 'null', 'search 传字面 null（与探针一致）');

  // 7. interaction
  await H.run('interaction');
  const interCalls = calls.filter(c => c.path === '/interaction/all/getByCatalogId');
  ok(interCalls.some(c => /isBase=1/.test(c.search)) && interCalls.some(c => /isBase=0/.test(c.search)), 'interaction 同时拉 isBase=1 与 0');

  // 8. 停止开关
  calls.length = 0;
  H.config.intervalMs = 1;
  const allRun = H.run('report-all');
  await H.run('stop');
  await allRun;
  ok(true, 'stop 不抛异常');

  console.log('');
  if (failures.length) {
    console.log('FAILED ' + failures.length + ' 项：');
    failures.forEach(f => console.log('  - ' + f));
    process.exitCode = 1;
  } else {
    console.log('ALL PASS');
  }
  win.close();
})().catch(e => { console.error('HARNESS ERROR:', e); process.exit(3); });
