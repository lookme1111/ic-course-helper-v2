'use strict';

(function () {
  var statusEl = document.getElementById('status');

  function say(msg, cls) {
    statusEl.textContent = msg;
    statusEl.className = cls || '';
  }

  function activeTab() {
    return new Promise(function (resolve, reject) {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
        var tab = tabs && tabs[0];
        if (!tab || tab.id == null) { reject(new Error('找不到当前标签页')); return; }
        resolve(tab);
      });
    });
  }

  function send(tabId, action) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, { type: 'ich-run', action: action }, function (resp) {
        if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
        resolve(resp);
      });
    });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');

    say('执行中：' + action + ' …');

    activeTab().then(function (tab) {
      return send(tab.id, action).then(function (resp) {
        if (resp && resp.ok === false) { say('失败：' + (resp.error || '未知'), 'err'); return; }
        say(action === 'open' ? '面板已展开，见页面右下角' : '已执行：' + action + '（详情见页面面板日志）', 'ok');
      });
    }).catch(function (err) {
      say('未注入或页面不匹配：' + err.message + ' → 刷新页面或改用 Console 粘贴 content.js', 'err');
    });
  });
})();
