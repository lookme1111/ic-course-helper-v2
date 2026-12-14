/*!
 * IC 课程辅助 v2.0.0
 * 依据两份材料重构：
 *   - ic-course-helper v1（content.js / manifest.json / popup.html / README.md）
 *   - 1.txt 实测探针日志（接口路径、请求编码、返回结构、课程树与章节 GUID）
 *
 * 与 v1 的关键差异（详见 README「v1 缺陷 → v2 修复」）：
 *   1. studyProgress 改为 application/x-www-form-urlencoded（v1 用 JSON，服务端不认）
 *   2. 课程树只取叶子节点（v1 把父节点 id 也当章节上报）
 *   3. 考试页不再自废，改为只读查询 + 网络记录 + 原样重放
 *   4. 新增：学习进度回查、实训 interaction 数据、考试成绩列表、整套数据导出
 *
 * 无 chrome.* 强依赖：可直接粘贴进 DevTools Console 运行。
 */
(function () {
  'use strict';

  if (window.__IC_HELPER__) {
    try { window.__IC_HELPER__.open(); } catch (e) {}
    return;
  }

  var VERSION = '2.0.0';
  var LS_KEY = 'ic-helper-v2:config';
  var TREE_KEY = 'ic-helper-v2:tree';
  var TREE_TTL = 10 * 60 * 1000;

  var DEFAULTS = {
    intervalMs: 120,      // 每条上报之间的间隔
    retries: 2,           // 失败重试次数
    timeoutMs: 8000,      // 单请求超时
    progressTime: 9999,   // 探针实证的上报 time 值
    recordNetwork: true,  // 抓包记录开关
    recordLimit: 300,     // 记录条数上限
    recordMaxBody: 4000,  // 单条响应正文截断
    autoReveal: true      // 自动勾选后点「查看答案」
  };

  var CONFIG = (function () {
    var c = {};
    Object.keys(DEFAULTS).forEach(function (k) { c[k] = DEFAULTS[k]; });
    try {
      var saved = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
      Object.keys(saved).forEach(function (k) { if (k in c) c[k] = saved[k]; });
    } catch (e) {}
    return c;
  })();

  function saveConfig() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(CONFIG)); } catch (e) {}
  }

  var STATE = { stop: false, busy: false, leaves: null, records: [] };

  /* ============================ 工具 ============================ */

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clamp(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function errText(e) {
    if (!e) return '未知错误';
    var head = e.status ? ('HTTP ' + e.status + ' ') : '';
    return head + (e.message || String(e));
  }

  function catalogId() {
    try { return new URL(location.href).searchParams.get('catalogId'); } catch (e) { return null; }
  }

  function examId() {
    try { return new URL(location.href).searchParams.get('examId'); } catch (e) { return null; }
  }

  /* ============================ 接口表 ============================ */
  /* verified 指向 1.txt 中证实该接口可用的行号，便于后续核对 */

  var EP = {
    courseTree:    { path: '/course/all/getCourseTree',                   method: 'GET',  verified: '1.txt:269' },
    catalogInfo:   { path: '/course/all/getCatalogAllInfo',               method: 'GET',  verified: '1.txt:290' },
    studyProgress: { path: '/study/student/studyProgress',                method: 'POST', encoding: 'form', verified: '1.txt:296' },
    progressQuery: { path: '/study/student/getProgress',                  method: 'GET',  verified: '1.txt:419' },
    testQuestion:  { path: '/exam/all/getTestQuestion',                   method: 'GET',  verified: '1.txt:191' },
    testList:      { path: '/exam/all/getAllTestList',                    method: 'POST', encoding: 'multipart', verified: '1.txt:439' },
    interaction:   { path: '/interaction/all/getByCatalogId',             method: 'GET',  verified: '1.txt:4' },
    simExamList:   { path: '/studentInteractionExam/student/getExamList', method: 'GET',  verified: '1.txt:220' },
    simExamPage:   { path: '/studentInteractionExam/student/showExamPage', method: 'GET', verified: '1.txt:227' }
  };

  function absUrl(p) {
    if (/^https?:\/\//i.test(p)) return p;
    return location.origin + p;
  }

  /* ============================ HTTP 层 ============================ */

  function HttpError(status, url, snippet) {
    var e = new Error('HTTP ' + status + ' · ' + String(url).replace(location.origin, '') + ' · ' + String(snippet || '').replace(/\s+/g, ' ').slice(0, 120));
    e.status = status;
    e.url = url;
    e.snippet = snippet;
    return e;
  }

  function retryable(e) {
    if (!e) return false;
    if (e.status) return e.status >= 500 || e.status === 429 || e.status === 408;
    return true;
  }

  function encodeForm(obj) {
    var sp = new URLSearchParams();
    Object.keys(obj).forEach(function (k) {
      var v = obj[k];
      if (v === undefined) return;
      sp.append(k, v === null ? 'null' : String(v));
    });
    return sp.toString();
  }

  function toFormData(obj) {
    var fd = new FormData();
    Object.keys(obj).forEach(function (k) {
      var v = obj[k];
      if (v === undefined) return;
      fd.append(k, v === null ? 'null' : String(v));
    });
    return fd;
  }

  async function http(method, url, opts) {
    opts = opts || {};
    var encoding = opts.encoding || 'json';
    var body = opts.body;
    var retries = opts.retries == null ? CONFIG.retries : opts.retries;
    var timeout = opts.timeout || CONFIG.timeoutMs;
    var lastErr = null;

    for (var attempt = 0; attempt <= retries; attempt++) {
      var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeout) : 0;
      try {
        var init = { method: method, credentials: 'include', headers: {} };
        if (ctrl) init.signal = ctrl.signal;
        if (body !== undefined && body !== null) {
          if (encoding === 'form') {
            init.headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
            init.body = encodeForm(body);
          } else if (encoding === 'multipart') {
            init.body = toFormData(body); // 交给浏览器写 boundary
          } else {
            init.headers['Content-Type'] = 'application/json; charset=UTF-8';
            init.body = JSON.stringify(body);
          }
        }
        var res = await fetch(absUrl(url), init);
        var text = await res.text();
        if (!res.ok) throw HttpError(res.status, url, text.slice(0, 300));
        if (opts.raw) return text;
        try { return JSON.parse(text); } catch (e2) { return { __raw: text }; }
      } catch (err) {
        lastErr = err;
        if (attempt >= retries || !retryable(err)) break;
        await sleep(250 * (attempt + 1));
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw lastErr || new Error('请求失败：' + url);
  }

  /* ============================ API ============================ */

  var API = {
    courseTree: function () {
      return http('GET', EP.courseTree.path);
    },
    catalogInfo: function (catId) {
      return http('GET', EP.catalogInfo.path + '?catalogId=' + encodeURIComponent(catId));
    },
    studyProgress: function (catId, videoId, time) {
      return http('POST', EP.studyProgress.path, {
        encoding: 'form',
        body: { catalogId: catId, videoId: videoId, time: time == null ? CONFIG.progressTime : time }
      });
    },
    progressQuery: function () {
      return http('GET', EP.progressQuery.path);
    },
    testQuestion: function (catId) {
      return http('GET', EP.testQuestion.path + '?catalogId=' + encodeURIComponent(catId));
    },
    testList: function (pageIndex, pageSize) {
      return http('POST', EP.testList.path, {
        encoding: 'multipart',
        body: { pageIndex: pageIndex || 1, pageSize: pageSize || 100, search: null, draw: 1 }
      });
    },
    interaction: function (catId, isBase) {
      return http('GET', EP.interaction.path +
        '?catalogId=' + encodeURIComponent(catId) + '&isBase=' + (isBase ? 1 : 0));
    },
    simExamList: function () {
      return http('GET', EP.simExamList.path);
    },
    simExamPage: function (id) {
      return http('GET', EP.simExamPage.path + '?examId=' + encodeURIComponent(id));
    }
  };

  /* ============================ 数据整形 ============================ */

  function unwrap(res) {
    if (res && typeof res === 'object' && res.data !== undefined) return res.data;
    return res;
  }

  function leavesFromTree(node, out) {
    out = out || [];
    if (!node) return out;
    var kids = node.courseCatalogDtos || node.children || [];
    if (kids && kids.length) {
      for (var i = 0; i < kids.length; i++) leavesFromTree(kids[i], out);
      return out;
    }
    var id = node.id || node.catalogId;
    if (id) out.push({ id: id, name: node.name || node.catalogName || '' });
    return out;
  }

  async function getLeaves(force) {
    if (!force && STATE.leaves && STATE.leaves.length) return STATE.leaves;
    if (!force) {
      try {
        var cached = JSON.parse(sessionStorage.getItem(TREE_KEY) || 'null');
        if (cached && cached.at && Date.now() - cached.at < TREE_TTL && cached.leaves && cached.leaves.length) {
          STATE.leaves = cached.leaves;
          return STATE.leaves;
        }
      } catch (e) {}
    }
    var data = unwrap(await API.courseTree());
    var leaves = [];
    if (Array.isArray(data)) {
      data.forEach(function (n) { leavesFromTree(n, leaves); });
    } else {
      leavesFromTree(data, leaves);
    }
    STATE.leaves = leaves;
    try { sessionStorage.setItem(TREE_KEY, JSON.stringify({ at: Date.now(), leaves: leaves })); } catch (e) {}
    return leaves;
  }

  function videosFromCatalogInfo(res) {
    var data = unwrap(res);
    var vids = [];
    var pics = (data && data.pictureList) || [];
    pics.forEach(function (p) {
      (p.videoList || []).forEach(function (v) {
        var id = v.id || v.videoId || v.videoID;
        if (!id) return;
        vids.push({
          id: id,
          name: v.name || v.videoName || v.title || '',
          duration: v.duration || v.time || v.videoTime || null
        });
      });
    });
    return vids;
  }

  /* ============================ 功能：视频/文档进度 ============================ */

  async function reportChapter(catId, silent) {
    var vids = videosFromCatalogInfo(await API.catalogInfo(catId));
    var ok = 0;
    var fail = [];
    for (var i = 0; i < vids.length; i++) {
      if (STATE.stop) break;
      try {
        await API.studyProgress(catId, vids[i].id);
        ok++;
      } catch (e) {
        fail.push(vids[i].id + ' → ' + errText(e));
      }
      if (!silent) UI.log('条目 ' + (i + 1) + '/' + vids.length + ' ' + (vids[i].name || vids[i].id));
      if (i + 1 < vids.length) await sleep(CONFIG.intervalMs);
    }
    return { total: vids.length, ok: ok, fail: fail };
  }

  async function reportCurrentChapter() {
    var cat = catalogId();
    if (!cat) {
      UI.log('当前 URL 没有 catalogId。请先打开课程小节页（/course/all/course?catalogId=…）。');
      return null;
    }
    STATE.stop = false;
    var r = await reportChapter(cat, false);
    UI.log('本章完成：' + r.ok + '/' + r.total + ' 个条目上报成功' + (r.fail.length ? '，失败 ' + r.fail.length : ''));
    if (r.fail.length) UI.result('<pre>' + esc(r.fail.join('\n')) + '</pre>');
    return r;
  }

  async function reportAll() {
    if (STATE.busy) { UI.log('已有任务在跑，先点「停止」。'); return null; }
    STATE.busy = true;
    STATE.stop = false;
    try {
      var leaves = await getLeaves(true);
      UI.log('课程树解析出 ' + leaves.length + ' 个叶子小节，开始逐章上报…');
      var sum = { chapters: leaves.length, videos: 0, ok: 0, fail: 0, detail: [] };
      for (var i = 0; i < leaves.length; i++) {
        if (STATE.stop) { UI.log('已手动停止。'); break; }
        try {
          var r = await reportChapter(leaves[i].id, true);
          sum.videos += r.total;
          sum.ok += r.ok;
          sum.fail += r.fail.length;
          var line = '[' + (i + 1) + '/' + leaves.length + '] ' + leaves[i].name + ' → ' + r.ok + '/' + r.total +
                     (r.fail.length ? '（失败 ' + r.fail.length + '）' : '');
          UI.log(line);
          sum.detail.push({ name: leaves[i].name, id: leaves[i].id, total: r.total, ok: r.ok, fail: r.fail });
        } catch (e) {
          sum.fail++;
          UI.log('[' + (i + 1) + '/' + leaves.length + '] ' + leaves[i].name + ' 出错：' + errText(e));
          sum.detail.push({ name: leaves[i].name, id: leaves[i].id, error: errText(e) });
        }
        await sleep(CONFIG.intervalMs);
      }
      UI.log('全部完成：小节 ' + sum.chapters + '，视频 ' + sum.ok + '/' + sum.videos + '，逐条失败 ' + sum.fail);
      return sum;
    } finally {
      STATE.busy = false;
    }
  }

  /* ============================ 功能：进度回查 ============================ */

  async function showProgress() {
    var res = await API.progressQuery();
    var data = unwrap(res);
    var groups = [];
    if (Array.isArray(data)) {
      data.forEach(function (d) { if (d) groups.push(d); });
    } else if (data) {
      groups.push(data);
    }
    if (!groups.length) {
      UI.log('进度接口返回结构不可识别：' + clamp(JSON.stringify(res), 200));
      UI.result('<pre>' + esc(clamp(JSON.stringify(res, null, 2), 3000)) + '</pre>');
      return groups;
    }
    var html = '<table class="ich-tb"><thead><tr><th>课程</th><th>小节</th><th>进度</th></tr></thead><tbody>';
    groups.forEach(function (g) {
      var items = g.catalogProgressDtoList || [];
      html += '<tr><td colspan="3" class="ich-course">' + esc(g.courseName || '(未命名)') +
              ' · 总进度 ' + esc(g.courseRate) + '%</td></tr>';
      items.forEach(function (c) {
        var rate = parseFloat(c.catalogRate);
        var cls = rate >= 100 ? 'ich-ok' : (rate > 0 ? 'ich-part' : 'ich-zero');
        html += '<tr><td></td><td>' + esc(c.catalogName) + '</td><td class="' + cls + '">' + esc(c.catalogRate) + '%</td></tr>';
      });
    });
    html += '</tbody></table>';
    UI.result(html);
    UI.log('已拉取 ' + groups.length + ' 门课程的进度。');
    return groups;
  }

  /* ============================ 功能：章节练习 ============================ */

  function tokenizeAnswer(raw, kind) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return [];
    var parts = s.split(/[.．,，、;；|/\s]+/).filter(Boolean);
    if (parts.length > 1) return parts;
    if (kind === 'multiple' && s.length > 1 && /^[A-Za-z]+$/.test(s)) return s.split('');
    return [s];
  }

  function letterToIndex(t) {
    if (/^[A-Za-z]$/.test(t)) return t.toUpperCase().charCodeAt(0) - 65;
    if (/^\d+$/.test(t)) return parseInt(t, 10) - 1;
    return null;
  }

  function setChecked(el, on) {
    if (on) {
      if ((el.type === 'radio' || el.type === 'checkbox') && !el.checked) el.click();
      else el.checked = true;
    } else {
      el.checked = false;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function checkOne(group, index, token) {
    var nameCandidates = [
      group + '[' + index + '].studentAnswer',
      group + '[' + index + ']',
      group + index + '.studentAnswer',
      group + '_' + index,
      group + '-' + index
    ];
    for (var n = 0; n < nameCandidates.length; n++) {
      var nodes = document.querySelectorAll('input[name="' + nameCandidates[n] + '"]');
      if (!nodes.length) continue;
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].value === token || nodes[i].getAttribute('data-value') === token) {
          setChecked(nodes[i], true);
          return true;
        }
      }
    }
    // 兜底：按同组内输入顺序 + 选项序号
    var idx = letterToIndex(token);
    if (idx == null) return false;
    var list = document.querySelectorAll('input[name^="' + group + '[' + index + ']"]');
    if (list[idx]) { setChecked(list[idx], true); return true; }
    return false;
  }

  function autofillQuiz(data) {
    var groups = [['singleSelectList', 'single'], ['multipleSelectList', 'multiple'], ['judgeList', 'judge']];
    var stat = { checked: 0, missed: 0, questions: 0 };
    groups.forEach(function (g) {
      (data[g[0]] || []).forEach(function (q, i) {
        stat.questions++;
        var tokens = tokenizeAnswer(q.trueAnswer, g[1]);
        if (!tokens.length) { stat.missed++; return; }
        var hit = false;
        tokens.forEach(function (t) { if (checkOne(g[0], i, t)) { hit = true; stat.checked++; } });
        if (!hit) stat.missed++;
      });
    });
    return stat;
  }

  function revealAnswers() {
    var pool = [].slice.call(document.querySelectorAll('button, a, .el-button'));
    var hit = pool.filter(function (b) {
      return /查看答案|显示答案|查看解析/.test(b.textContent || '') && b.offsetParent !== null;
    })[0];
    if (!hit) { UI.log('页面上没找到「查看答案」按钮，跳过揭示。'); return false; }
    hit.click();
    setTimeout(function () {
      var c = document.querySelector('.swal2-confirm, .el-message-box__btns .el-button--primary, .layui-layer-btn0');
      if (c) c.click();
    }, 300);
    return true;
  }

  function quizText(data) {
    var out = [];
    [['singleSelectList', '单选题'], ['multipleSelectList', '多选题'], ['judgeList', '判断题']].forEach(function (g) {
      var arr = data[g[0]] || [];
      if (!arr.length) return;
      out.push('【' + g[1] + '】');
      arr.forEach(function (q, i) {
        out.push((i + 1) + '. ' + (q.question || '') + '  → ' + (q.trueAnswer || ''));
      });
      out.push('');
    });
    return out.join('\n');
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { UI.log('已复制到剪贴板。'); }, function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); UI.log('已复制到剪贴板。'); } catch (e) { UI.log('复制失败，请手动选择文本。'); }
    ta.remove();
  }

  var QUIZ_BOX = null;

  function renderQuizPanel(data) {
    if (QUIZ_BOX) QUIZ_BOX.remove();
    var box = document.createElement('div');
    box.id = 'ich-answer-panel';
    var head = document.createElement('div');
    head.className = 'ich-ah';
    head.innerHTML = '<strong>章节练习答案</strong>';
    var tools = document.createElement('span');
    var bCopy = document.createElement('button');
    bCopy.textContent = '复制';
    bCopy.onclick = function () { copyText(quizText(data)); };
    var bClose = document.createElement('button');
    bClose.textContent = '关闭';
    bClose.onclick = function () { box.remove(); QUIZ_BOX = null; };
    tools.appendChild(bCopy);
    tools.appendChild(bClose);
    head.appendChild(tools);
    box.appendChild(head);

    [['singleSelectList', '单选'], ['multipleSelectList', '多选'], ['judgeList', '判断']].forEach(function (g) {
      var arr = data[g[0]] || [];
      if (!arr.length) return;
      var h = document.createElement('div');
      h.className = 'ich-ag';
      h.textContent = g[1] + '（' + arr.length + '）';
      box.appendChild(h);
      arr.forEach(function (q, i) {
        var item = document.createElement('div');
        item.className = 'ich-ai';
        var qt = document.createElement('div');
        qt.textContent = (i + 1) + '. ' + (q.question || '');
        var ans = document.createElement('div');
        ans.className = 'ich-aa';
        ans.textContent = '答案：' + (q.trueAnswer || '—');
        item.appendChild(qt);
        item.appendChild(ans);
        if (q.questionDetail) {
          var det = document.createElement('div');
          det.className = 'ich-ad';
          det.textContent = '详解：' + q.questionDetail;
          item.appendChild(det);
        }
        box.appendChild(item);
      });
    });
    document.body.appendChild(box);
    QUIZ_BOX = box;
  }

  async function loadQuiz(autoFill) {
    var cat = catalogId();
    if (!cat) { UI.log('当前 URL 没有 catalogId，请在章节页面调用。'); return null; }
    var res = await API.testQuestion(cat);
    var data = unwrap(res);
    if (!data || (!data.singleSelectList && !data.multipleSelectList && !data.judgeList)) {
      UI.log('答案接口返回结构异常：' + clamp(JSON.stringify(res), 300));
      UI.result('<pre>' + esc(clamp(JSON.stringify(res, null, 2), 3000)) + '</pre>');
      return null;
    }
    renderQuizPanel(data);
    if (autoFill) {
      var st = autofillQuiz(data);
      UI.log('自动勾选：命中 ' + st.checked + ' 项 / ' + st.questions + ' 题，未定位 ' + st.missed + ' 题。');
      if (CONFIG.autoReveal) setTimeout(revealAnswers, 400);
    } else {
      UI.log('已展示答案，未自动勾选。');
    }
    return data;
  }

  /* ============================ 功能：实训 interaction ============================ */

  async function showInteraction() {
    var cat = catalogId();
    if (!cat) { UI.log('当前 URL 没有 catalogId，无法拉取 interaction 数据。'); return null; }
    var base = await API.interaction(cat, 1);
    var extra = await API.interaction(cat, 0);
    var payload = { catalogId: cat, base: base, extra: extra };
    UI.result('<pre class="ich-pre">' + esc(clamp(JSON.stringify(payload, null, 2), 12000)) + '</pre>' +
      '<button class="ich-btn" id="ich-copy-inter">复制完整 JSON</button>');
    var cp = document.getElementById('ich-copy-inter');
    if (cp) cp.onclick = function () { copyText(JSON.stringify(payload, null, 2)); };
    UI.log('interaction：base ' + JSON.stringify(base).length + ' 字节，extra ' + JSON.stringify(extra).length + ' 字节。');
    return payload;
  }

  /* ============================ 功能：考试列表 ============================ */

  function listFromTestList(res) {
    var d = unwrap(res);
    if (Array.isArray(d)) return d;
    if (d && Array.isArray(d.list)) return d.list;
    if (d && Array.isArray(d.records)) return d.records;
    return [];
  }

  async function showTestList() {
    var res = await API.testList(1, 200);
    var rows = listFromTestList(res);
    if (!rows.length) {
      UI.log('考试列表为空或结构不可识别。');
      UI.result('<pre>' + esc(clamp(JSON.stringify(res, null, 2), 4000)) + '</pre>');
      return rows;
    }
    var html = '<table class="ich-tb"><thead><tr><th>名称</th><th>所属章节</th><th>正确数</th><th>状态</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr><td>' + esc(r.examName || r.name || '') +
              '</td><td>' + esc(r.courseCatalogName || r.catalogName || '') +
              '</td><td>' + esc(r.correct == null ? '-' : r.correct) +
              '</td><td>' + esc(r.examFinish == null ? '-' : r.examFinish) + '</td></tr>';
    });
    html += '</tbody></table>';
    UI.result(html);
    UI.log('共 ' + rows.length + ' 条考试/练习记录。');
    return rows;
  }

  async function showSimExamList() {
    var res = await API.simExamList();
    UI.result('<pre class="ich-pre">' + esc(clamp(JSON.stringify(res, null, 2), 8000)) + '</pre>');
    UI.log('仿真考核列表已拉取。');
    return res;
  }

  /* ============================ 功能：整包导出 ============================ */

  function stamp() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 1000);
  }

  async function exportBundle() {
    if (STATE.busy) { UI.log('已有任务在跑。'); return null; }
    STATE.busy = true;
    STATE.stop = false;
    try {
      var bundle = {
        generatedAt: new Date().toISOString(),
        origin: location.origin,
        helper: VERSION,
        courseTree: null,
        chapters: [],
        questions: {},
        interactions: {},
        progress: null,
        testList: null,
        simExamList: null
      };
      try { bundle.courseTree = unwrap(await API.courseTree()); } catch (e) { UI.log('课程树失败：' + errText(e)); }
      var leaves = await getLeaves(true);
      for (var i = 0; i < leaves.length; i++) {
        if (STATE.stop) { UI.log('导出已停止。'); break; }
        var rec = { name: leaves[i].name, id: leaves[i].id, videos: [] };
        try {
          var vids = videosFromCatalogInfo(await API.catalogInfo(leaves[i].id));
          rec.videos = vids;
        } catch (e) { rec.error = errText(e); }
        try { bundle.questions[leaves[i].id] = unwrap(await API.testQuestion(leaves[i].id)); } catch (e) {}
        try {
          bundle.interactions[leaves[i].id] = {
            base: await API.interaction(leaves[i].id, 1),
            extra: await API.interaction(leaves[i].id, 0)
          };
        } catch (e) {}
        bundle.chapters.push(rec);
        UI.log('导出 ' + (i + 1) + '/' + leaves.length + ' ' + leaves[i].name + '（视频 ' + rec.videos.length + '）');
        await sleep(CONFIG.intervalMs);
      }
      try { bundle.progress = unwrap(await API.progressQuery()); } catch (e) {}
      try { bundle.testList = await API.testList(1, 500); } catch (e) {}
      try { bundle.simExamList = await API.simExamList(); } catch (e) {}
      download('ic-bundle-' + stamp() + '.json', JSON.stringify(bundle, null, 2));
      UI.log('导出完成：' + bundle.chapters.length + ' 个章节。');
      return bundle;
    } finally {
      STATE.busy = false;
    }
  }

  /* ============================ 抓包记录器 ============================ */

  var SKIP_RE = /\.(js|mjs|css|png|jpe?g|gif|svg|ico|woff2?|ttf|eot|mp4|webm|mp3|unityweb|wasm|data|mem|bundle)(\?|#|$)/i;

  function recordable(url) {
    if (!url) return false;
    if (/^(data|blob):/i.test(url)) return false;
    if (SKIP_RE.test(url)) return false;
    return true;
  }

  function pushRecord(method, url, reqBody, status, resBody, ms) {
    if (!CONFIG.recordNetwork) return;
    if (!recordable(url)) return;
    if (reqBody instanceof FormData) {
      var flat = [];
      reqBody.forEach(function (v, k) { flat.push(k + '=' + v); });
      reqBody = flat.join('&');
    }
    if (reqBody && typeof reqBody !== 'string') {
      try { reqBody = typeof reqBody === 'object' ? JSON.stringify(reqBody) : String(reqBody); } catch (e) { reqBody = '[unserializable]'; }
    }
    var rec = {
      id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6),
      at: new Date().toLocaleTimeString(),
      method: (method || 'GET').toUpperCase(),
      url: url,
      status: status,
      ms: ms,
      body: clamp(reqBody || '', CONFIG.recordMaxBody),
      res: clamp(resBody || '', CONFIG.recordMaxBody)
    };
    STATE.records.push(rec);
    if (STATE.records.length > CONFIG.recordLimit) STATE.records.shift();
    if (UI.recEl) renderRecords();
  }

  function safeResp(xhr) {
    try { return xhr.responseText; } catch (e) { return '[' + (xhr.responseType || 'binary') + ']'; }
  }

  function installRecorder() {
    if (window.__ICH_REC__) return;
    window.__ICH_REC__ = true;

    var origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = (init && init.method) || (input && input.method) || 'GET';
        var reqBody = init && init.body;
        var t0 = Date.now();
        return origFetch.apply(this, arguments).then(function (res) {
          try {
            res.clone().text().then(function (txt) {
              pushRecord(method, res.url || url, reqBody, res.status, txt, Date.now() - t0);
            }).catch(function () {});
          } catch (e) {}
          return res;
        });
      };
    }

    var XO = XMLHttpRequest.prototype.open;
    var XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) {
      this.__ich = { method: m, url: String(u), t0: Date.now() };
      return XO.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (b) {
      var self = this;
      if (self.__ich) {
        self.__ich.body = b;
        self.addEventListener('loadend', function () {
          pushRecord(self.__ich.method, self.__ich.url, self.__ich.body, self.status, safeResp(self), Date.now() - self.__ich.t0);
        });
      }
      return XS.apply(this, arguments);
    };
  }

  async function replay(rec) {
    var body = rec.body;
    var edited = prompt('编辑请求体后重发（留空则原样重发）\n' + rec.method + ' ' + rec.url, body || '');
    if (edited === null) return null;
    body = edited;
    var init = { method: rec.method, credentials: 'include', headers: {} };
    var ct = /^\{|^\[/.test(body) ? 'application/json' : 'application/x-www-form-urlencoded';
    if (body) {
      init.headers['Content-Type'] = ct + ';charset=UTF-8';
      init.body = body;
    }
    var res = await fetch(absUrl(rec.url), init);
    var txt = await res.text();
    UI.result('<div>重发结果 HTTP ' + res.status + '</div><pre class="ich-pre">' + esc(clamp(txt, 8000)) + '</pre>');
    UI.log('重发 ' + rec.method + ' ' + rec.url + ' → ' + res.status);
    return txt;
  }

  function exportRecords() {
    download('ic-netlog-' + stamp() + '.json', JSON.stringify(STATE.records, null, 2));
    UI.log('已导出 ' + STATE.records.length + ' 条记录。');
  }

  /* ============================ UI ============================ */

  var STYLE_ID = 'ich-style';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '#ich-panel{position:fixed;right:12px;bottom:12px;width:360px;background:#fff;border:1px solid #dcdfe6;border-radius:10px;',
      'box-shadow:0 8px 28px rgba(0,0,0,.18);z-index:2147483000;font:13px/1.5 -apple-system,"Microsoft YaHei",sans-serif;color:#303133;overflow:hidden}',
      '#ich-panel.ich-min .ich-body{display:none}',
      '.ich-hd{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:#1a73e8;color:#fff;cursor:move;user-select:none}',
      '.ich-hd .ich-title{font-weight:700}.ich-hd em{font-style:normal;font-weight:400;opacity:.8;font-size:11px}',
      '.ich-hd button{background:transparent;border:0;color:#fff;font-size:14px;cursor:pointer;padding:0 4px}',
      '.ich-body{padding:8px 10px 10px;max-height:70vh;overflow:auto}',
      '.ich-group{margin-bottom:8px}.ich-gl{font-weight:700;color:#1a73e8;margin:6px 0 4px;font-size:12px}',
      '.ich-btn{display:inline-block;margin:0 6px 6px 0;padding:6px 10px;border:0;border-radius:6px;background:#1a73e8;color:#fff;cursor:pointer;font-size:12px}',
      '.ich-btn:hover{filter:brightness(1.08)}.ich-ghost{background:#f0f2f5;color:#303133}',
      '.ich-tabs{display:flex;gap:4px;margin:6px 0}.ich-tab{padding:4px 10px;border-radius:6px 6px 0 0;background:#f0f2f5;cursor:pointer;font-size:12px}',
      '.ich-tab.on{background:#1a73e8;color:#fff}',
      '.ich-pane{display:none;border:1px solid #ebeef5;border-radius:0 6px 6px 6px;padding:6px;max-height:200px;overflow:auto;background:#fafbfc}',
      '.ich-pane.on{display:block}',
      '#ich-log{font-size:12px;white-space:pre-wrap;word-break:break-all}',
      '#ich-result{font-size:12px}#ich-result table{border-collapse:collapse;width:100%}',
      '.ich-tb th,.ich-tb td{border:1px solid #ebeef5;padding:3px 6px;text-align:left;font-size:12px}',
      '.ich-tb th{background:#f5f7fa}.ich-course{background:#f5f7fa;font-weight:700}',
      '.ich-ok{color:#1a7f37;font-weight:700}.ich-part{color:#b26a00}.ich-zero{color:#c62828}',
      '.ich-pre{white-space:pre-wrap;word-break:break-all;font-size:11px;margin:0}',
      '#ich-net{font-size:11px}#ich-net .ich-nr{padding:4px;border-bottom:1px solid #f0f2f5}',
      '#ich-net .ich-nu{word-break:break-all;color:#1a73e8}',
      '#ich-answer-panel{position:fixed;right:380px;bottom:12px;width:420px;max-height:70vh;overflow:auto;background:#fff;',
      'border:1px solid #dcdfe6;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);z-index:2147483000;padding:10px;font:13px/1.55 -apple-system,"Microsoft YaHei",sans-serif}',
      '.ich-ah{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eee;padding-bottom:6px;margin-bottom:6px}',
      '.ich-ah button{margin-left:6px;padding:3px 8px;border:1px solid #dcdfe6;background:#fff;border-radius:5px;cursor:pointer;font-size:12px}',
      '.ich-ag{margin:8px 0 4px;font-weight:700;color:#1a73e8}.ich-ai{border-top:1px dashed #eee;padding:6px 0}',
      '.ich-aa{color:#d93025;font-weight:700;margin-top:2px}.ich-ad{color:#606266;margin-top:2px;white-space:pre-wrap}'
    ].join('');
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }

  var UI = {
    root: null,
    logEl: null,
    resultEl: null,
    recEl: null,
    tab: 'log',

    log: function (msg) {
      if (!this.logEl) return;
      var line = document.createElement('div');
      line.textContent = '[' + new Date().toLocaleTimeString() + '] ' + msg;
      this.logEl.appendChild(line);
      this.logEl.scrollTop = this.logEl.scrollHeight;
      this.logEl.parentNode.scrollTop = this.logEl.parentNode.scrollHeight;
      console.log('[IC Helper]', msg);
    },

    result: function (html) {
      if (!this.resultEl) return;
      this.resultEl.innerHTML = html;
      this.switchTab('result');
    },

    switchTab: function (name) {
      this.tab = name;
      var root = this.root;
      if (!root) return;
      [].forEach.call(root.querySelectorAll('.ich-tab'), function (t) {
        t.classList.toggle('on', t.getAttribute('data-tab') === name);
      });
      [].forEach.call(root.querySelectorAll('.ich-pane'), function (p) {
        p.classList.toggle('on', p.getAttribute('data-pane') === name);
      });
      if (name === 'net') renderRecords();
    },

    open: function () {
      if (this.root) {
        this.root.classList.remove('ich-min');
        this.root.style.display = 'block';
      }
    }
  };

  function renderRecords() {
    if (!UI.recEl) return;
    var rows = STATE.records.slice().reverse();
    UI.recEl.innerHTML = rows.map(function (r) {
      return '<div class="ich-nr"><div><b>' + esc(r.method) + '</b> ' + esc(clamp(r.url, 90)) +
        ' → ' + esc(r.status) + ' (' + esc(r.ms) + 'ms) ' + esc(r.at) + '</div>' +
        '<div class="ich-nu"><a href="#" data-replay="' + esc(r.id) + '">重发</a></div>' +
        (r.body ? '<div>req: ' + esc(clamp(r.body, 300)) + '</div>' : '') +
        (r.res ? '<div>res: ' + esc(clamp(r.res, 300)) + '</div>' : '') + '</div>';
    }).join('');
  }

  function actionHandler(action) {
    var map = {
      'report-one': reportCurrentChapter,
      'report-all': reportAll,
      'progress': showProgress,
      'quiz-show': function () { return loadQuiz(false); },
      'quiz-fill': function () { return loadQuiz(true); },
      'interaction': showInteraction,
      'test-list': showTestList,
      'sim-exam': showSimExamList,
      'bundle': exportBundle,
      'export-log': function () { exportRecords(); return Promise.resolve(); },
      'open': function () {
        UI.open();
        UI.switchTab('log');
        return Promise.resolve();
      },
      'clear-log': function () {
        STATE.records = [];
        if (UI.logEl) UI.logEl.innerHTML = '';
        if (UI.resultEl) UI.resultEl.innerHTML = '';
        renderRecords();
        return Promise.resolve();
      }
    };
    if (action === 'stop') {
      STATE.stop = true;
      UI.log('已请求停止，等待当前请求结束。');
      return Promise.resolve();
    }
    var fn = map[action];
    if (!fn) return Promise.resolve();
    return Promise.resolve()
      .then(fn)
      .catch(function (e) { UI.log('出错：' + errText(e)); });
  }

  function buildPanel() {
    if (UI.root && document.body.contains(UI.root)) return;
    injectStyle();
    var root = document.createElement('div');
    root.id = 'ich-panel';
    root.innerHTML = [
      '<div class="ich-hd"><span class="ich-title">IC 课程辅助 <em>v', VERSION, '</em></span>',
      '<span><button data-act="min">－</button><button data-act="hide">×</button></span></div>',
      '<div class="ich-body">',
      '<div class="ich-group"><div class="ich-gl">视频/文档进度</div>',
      '<button class="ich-btn" data-act="report-one">上报本章</button>',
      '<button class="ich-btn" data-act="report-all">上报全部</button>',
      '<button class="ich-btn" data-act="progress">查进度</button>',
      '<button class="ich-btn ich-ghost" data-act="stop">停止</button></div>',
      '<div class="ich-group"><div class="ich-gl">章节练习</div>',
      '<button class="ich-btn" data-act="quiz-show">看答案</button>',
      '<button class="ich-btn" data-act="quiz-fill">看答案并勾选</button></div>',
      '<div class="ich-group"><div class="ich-gl">只读查询</div>',
      '<button class="ich-btn ich-ghost" data-act="interaction">实训数据</button>',
      '<button class="ich-btn ich-ghost" data-act="test-list">考试列表</button>',
      '<button class="ich-btn ich-ghost" data-act="sim-exam">仿真考核</button></div>',
      '<div class="ich-group"><div class="ich-gl">数据与记录</div>',
      '<button class="ich-btn ich-ghost" data-act="bundle">整套导出</button>',
      '<button class="ich-btn ich-ghost" data-act="export-log">导出记录</button>',
      '<button class="ich-btn ich-ghost" data-act="clear-log">清空</button></div>',
      '<div class="ich-tabs">',
      '<div class="ich-tab on" data-tab="log">日志</div>',
      '<div class="ich-tab" data-tab="result">输出</div>',
      '<div class="ich-tab" data-tab="net">记录 <span class="ich-cnt">0</span></div>',
      '</div>',
      '<div class="ich-pane on" data-pane="log"><div id="ich-log"></div></div>',
      '<div class="ich-pane" data-pane="result"><div id="ich-result"></div></div>',
      '<div class="ich-pane" data-pane="net"><div id="ich-net"></div></div>',
      '</div>'
    ].join('');
    document.body.appendChild(root);
    UI.root = root;
    UI.logEl = root.querySelector('#ich-log');
    UI.resultEl = root.querySelector('#ich-result');
    UI.recEl = root.querySelector('#ich-net');

    root.addEventListener('click', function (e) {
      var t = e.target;
      if (t.matches('[data-act="min"]')) { root.classList.toggle('ich-min'); return; }
      if (t.matches('[data-act="hide"]')) { root.style.display = 'none'; return; }
      if (t.matches('.ich-tab')) { UI.switchTab(t.getAttribute('data-tab')); return; }
      var rp = t.getAttribute && t.getAttribute('data-replay');
      if (rp) {
        e.preventDefault();
        var rec = STATE.records.filter(function (r) { return r.id === rp; })[0];
        if (rec) replay(rec).catch(function (err) { UI.log('重发出错：' + errText(err)); });
        return;
      }
      var act = t.getAttribute && t.getAttribute('data-act');
      if (act) actionHandler(act);
    });

    makeDraggable(root);
    UI.log('已就绪。当前页面：' + location.pathname + (catalogId() ? '（catalogId=' + catalogId() + '）' : ''));
    if (location.pathname.indexOf('studentInteractionExam') !== -1) {
      UI.log('这是仿真考核/正式考试页：已开启记录器，实操产生的提交请求会出现在「记录」页，可点「重发」核对或修改。');
    }
  }

  function makeDraggable(el) {
    var hd = el.querySelector('.ich-hd');
    var dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    hd.addEventListener('mousedown', function (e) {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      var r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      el.style.right = 'auto'; el.style.bottom = 'auto';
      el.style.left = ox + 'px'; el.style.top = oy + 'px';
      e.preventDefault();
    });
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var nx = ox + (e.clientX - sx);
      var ny = oy + (e.clientY - sy);
      nx = Math.max(0, Math.min(window.innerWidth - 80, nx));
      ny = Math.max(0, Math.min(window.innerHeight - 40, ny));
      el.style.left = nx + 'px';
      el.style.top = ny + 'px';
    });
    document.addEventListener('mouseup', function () { dragging = false; });
  }

  /* ============================ 消息（popup 调用） ============================ */

  var MESSAGE_ACTIONS = ['open', 'report-one', 'report-all', 'progress', 'quiz-show', 'quiz-fill',
                         'interaction', 'test-list', 'sim-exam', 'bundle', 'stop'];

  function bindMessages() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;
    chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
      if (!msg || msg.type !== 'ich-run') return;
      if (MESSAGE_ACTIONS.indexOf(msg.action) === -1) {
        reply({ ok: false, error: '未知动作：' + msg.action });
        return;
      }
      UI.open();
      Promise.resolve(actionHandler(msg.action)).then(function (r) {
        reply({ ok: true, action: msg.action, result: r && r.detail ? r.detail.length + ' chapters' : (r ? true : null) });
      }).catch(function (e) {
        reply({ ok: false, error: errText(e) });
      });
      return true;
    });
  }

  /* ============================ 启动 ============================ */

  function boot() {
    injectStyle();
    buildPanel();
    installRecorder();
    bindMessages();
    setInterval(function () {
      if (UI.recEl) {
        var cnt = UI.root && UI.root.querySelector('.ich-cnt');
        if (cnt) cnt.textContent = String(STATE.records.length);
      }
    }, 1000);
  }

  window.__IC_HELPER__ = {
    version: VERSION,
    open: function () { UI.open(); },
    run: actionHandler,
    api: API,
    config: CONFIG,
    setConfig: function (patch) {
      Object.keys(patch || {}).forEach(function (k) { if (k in CONFIG) CONFIG[k] = patch[k]; });
      saveConfig();
      return CONFIG;
    },
    leaves: function () { return getLeaves(true); },
    records: function () { return STATE.records; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
