// ==UserScript==
// @name         通用选课助手
// @namespace    local.course.helper
// @version      2.0.0
// @updateURL    none
// @downloadURL  none
// @description  在兼容的教务系统中选择教学班，可定时查询余量，有余量时尝试选课一次。
// @match        https://*/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html*
// @sandbox      DOM
// @grant        GM_info
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  if (location.pathname !== '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html') return;
  if (document.getElementById('course-helper')) return;
  const pollSeconds = 1;
  const inspectMs = 100;
  const pageText = () => {
    const body = document.body.innerText;
    const own = panel.innerText;
    const index = body.lastIndexOf(own);
    return index < 0 ? body : body.slice(0, index) + body.slice(index + own.length);
  };
  const limited = () => /过于频繁|操作频繁|请求频繁|访问频繁|查询频繁|访问次数超限|请求次数超限|Too Many Requests/i.test(pageText());
  const reloadKey = 'course-helper.resume';
  const clean = value => (value || '').replace(/[\s\u200B-\u200F\uFEFF]+/g, '');
  const text = node => clean(node?.innerText ?? node?.textContent);
  const visible = node => {
    if (node?.nodeType !== 1 || !node.isConnected) return false;
    const style = getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none' &&
      (node.offsetWidth > 0 || node.getClientRects().length > 0);
  };
  const enabled = node => visible(node) && !node.matches(':disabled,.disabled,[aria-disabled=true]') &&
    !node.closest('[inert],.disabled,[aria-disabled=true]') && getComputedStyle(node).pointerEvents !== 'none';
  const list = (root, selector) => [...root.querySelectorAll(selector)];
  // 教务页修改了数组筛选方法的回调参数。按原生 DOM 顺序显式遍历。
  function matchingItems(items, predicate) {
    const matches = [];
    for (const item of items) {
      if (predicate(item)) matches.push(item);
    }
    return matches;
  }
  const round = () => {
    const body = clean(pageText());
    const term = body.match(/\d{4}[-–—]\d{4}学年.{0,10}?学期(?:第[一二三四五六七八九十\d]+轮)?/);
    const period = body.match(/选课时间[:：]?[\d年月日时分秒:：.至~～—–-]+/);
    return [term?.[0], period?.[0]].join('|');
  };
  const now = () => new Date().toLocaleTimeString('zh-CN', {hour12:false});
  let active = null;
  let timer;
  let attempts = 0;
  const panel = document.createElement('aside');
  panel.id = 'course-helper';
  panel.style.cssText = 'position:fixed;right:55px;bottom:15px;max-width:min(385px,82vw);z-index:1040;background:#fff;color:#18374b;border:1px solid #b9d5e3;border-radius:10px;box-shadow:0 3px 16px #16375323;padding:12px 16px;font:14px/1.6 "Microsoft YaHei",sans-serif;';
  const title = document.createElement('strong');
  title.textContent = '选课助手';
  const startInput = makeDateField('开始');
  const endInput = makeDateField('结束');
  const hint = document.createElement('div');
  hint.textContent = '按本机时间。开始留空立即查询，结束留空则不设截止时间。';
  hint.style.cssText = 'font-size:12px;color:#486578;margin:4px 0';
  const status = document.createElement('div');
  status.setAttribute('role','status');
  const stopButton = makeButton('停止', () => stop('已停止。'));
  stopButton.style.float = 'right';
  stopButton.hidden = true;
  panel.append(stopButton, title, startInput.parentElement, endInput.parentElement, hint, status);
  document.body.append(panel);

  function makeDateField(label) {
    const field = document.createElement('label');
    field.style.cssText = 'display:flex;align-items:center;gap:12px;margin:5px 0;font:inherit';
    const input = document.createElement('input');
    input.type = 'datetime-local';
    input.step = '1';
    input.style.cssText = 'font:inherit;min-width:0;flex:1;color:inherit;background:white;border:1px solid #b9d5e3;border-radius:4px;padding:3px 6px';
    field.append(label, input);
    return input;
  }

  function makeButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'font:13px/1.7 "Microsoft YaHei",sans-serif;border:0;border-radius:4px;padding:2px 8px;background:#116899;color:white;cursor:pointer;margin:3px;';
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (event.isTrusted) action();
    });
    return button;
  }

  function setTask(task) {
    active = task;
    attempts = 0;
    stopButton.hidden = !task;
    startInput.disabled = !!task;
    endInput.disabled = !!task;
  }

  function stop(message) {
    clearTimeout(timer);
    setTask(null);
    status.textContent = message;
  }

  function courseHeader(table) {
    // 只认与表格同一课程区块的标题，排除右侧已选列表。
    for (let box = table.parentElement; box && box !== document.body; box = box.parentElement) {
      const codes = new Set();
      let selected = false;
      for (const h of list(box,'h1,h2,h3,h4,h5,h6,[role=heading],.panel-heading')) {
        if (h.closest('table') || !/教学班个数|教学班数|教学班数量/.test(text(h))) continue;
        const code = text(h).match(/^[（(]([A-Za-z0-9._-]+)[)）]/)?.[1];
        if (code) codes.add(code);
        if (/状态[:：]已选/.test(text(h))) selected = true;
      }
      if (codes.size > 1) return null;
      if (codes.size === 1) return {code:[...codes][0], selected};
    }
    return null;
  }

  function readRows() {
    const rows = [];
    for (const table of list(document,'table')) {
      if (!visible(table)) continue;
      const header = matchingItems(table.rows, row => /已选(?:人数)?[／/]容量/.test(text(row)))[0];
      const course = courseHeader(table);
      if (!course || !header) continue;
      const columns = [];
      for (const cell of matchingItems(header.cells, visible)) {
        const label = text(cell).replace('／', '/').replace('已选人数/', '已选/');
        columns.push(label);
      }
      if (columns.indexOf('操作') !== columns.lastIndexOf('操作')) continue;
      for (const tr of table.querySelectorAll('tr[id^="tr_"]')) {
        if (!visible(tr) || tr.closest('table') !== table) continue;
        const cells = matchingItems(tr.cells, visible);
        if (columns.length !== cells.length) continue;
        const cell = name => cells[columns.indexOf(name)];
        const action = cell('操作');
        const name = text(cell('教学班'));
        const teacher = text(cell('上课教师'));
        const campus = text(cell('校区'));
        const time = text(cell('上课时间'));
        if (!action || !name || !teacher || !campus || !time) continue;
        const identity = {code:course.code, id:tr.id, name, teacher, campus, time};
        rows.push({tr, identity, action, selected:course.selected, seats:text(cell('已选/容量'))});
      }
    }
    return rows;
  }

  function describe(target) {
    return target.code + ' · ' + target.name + ' · ' + target.teacher + ' · ' + target.campus;
  }

  function readSchedule() {
    if (!startInput.validity.valid || !endInput.validity.valid) return null;
    const start = startInput.value ? Date.parse(startInput.value) : 0;
    const end = endInput.value ? Date.parse(endInput.value) : Infinity;
    if (!(end > Math.max(start, Date.now()))) return null;
    return {start, end};
  }

  function arm(row) {
    if (active) {
      status.textContent = '正在监测 ' + describe(active.target) + '。更换教学班前请先停止。';
      return;
    }
    const times = readSchedule();
    if (!times) {
      status.textContent = '请检查时间格式，结束时间须晚于开始时间和当前时间。';
      return;
    }
    const fresh = matchingItems(readRows(), item => item.tr === row.tr)[0];
    if (!fresh || fresh.selected || JSON.stringify(fresh.identity) !== JSON.stringify(row.identity)) {
      status.textContent = '教学班信息已变化，请重新选择。';
      return;
    }
    const target = fresh.identity;
    const detail = describe(target) + '\n' + target.time;
    const currentRound = round();
    const when = times.start > Date.now() ? startInput.value.replace('T', ' ') + ' 开始' : '立即开始';
    const until = times.end === Infinity ? '不设截止时间' : endInput.value.replace('T', ' ') + ' 截止';
    if (!confirm(detail + '\n\n' + when + '，' + until + '。最快每 ' + pollSeconds + ' 秒查询一次。有余量时自动点击一次“选课”并停止。请保持页面打开，留意教务系统的确认提示。确定启用？')) return;
    setTask({target, ...times, round:currentRound, refreshed:false});
    schedule();
  }

  function decorate() {
    try {
      renderTargets();
    } catch (error) {
      status.textContent = '识别异常 · ' + String(error.message).slice(0, 100);
    }
  }

  const bindings = new WeakMap();

  function renderTargets() {
    const current = readRows();
    if (!active && status.textContent.startsWith('待命')) {
      const count = matchingItems(list(document,'tr[id^="tr_"]'), visible).length;
      const report = count ? '已识别 ' + current.length + ' / ' + count + ' 个教学班。' : '请查询并展开课程。';
      const message = '待命 · ' + report + (current.length ? '点击“盯此班”启用监测。' : '');
      if (status.textContent !== message) status.textContent = message;
    }
    for (const row of current) {
      const existing = row.action.querySelector('.course-helper-watch');
      if (existing && !row.selected && bindings.get(existing) === JSON.stringify(row.identity)) continue;
      existing?.remove();
      if (row.selected) continue;
      const button = makeButton('盯此班', () => arm(row));
      button.className = 'course-helper-watch';
      bindings.set(button, JSON.stringify(row.identity));
      row.action.append(button);
    }
  }

  function waitFor(callback, delay) {
    const remaining = active.end - Date.now();
    timer = setTimeout(remaining <= delay ? () => stop('已到截止时间。') : callback, Math.min(delay, remaining));
  }

  function schedule() {
    if (!active) return;
    if (Date.now() >= active.end) return stop('已到截止时间。');
    if (round() !== active.round) return stop('选课轮次或时间已变化，请重新核对。');
    if (Date.now() < active.start) {
      status.textContent = describe(active.target) + ' · 等待 ' + startInput.value.replace('T', ' ') + ' 开始。';
      waitFor(schedule, Math.min(active.start - Date.now(), 60000));
      return;
    }
    query();
  }

  function retry(reason) {
    attempts++;
    if (attempts >= 3) return stop(reason + '。请核对登录、筛选条件和教学班后重新启用。');
    status.textContent = reason + '。稍后重查（' + attempts + '/3）。';
    waitFor(schedule, attempts * 60000);
  }

  function query() {
    if (limited()) return stop('页面提示访问频繁，已停止查询。');
    const task = active;
    const inputs = matchingItems(list(document,'input'), el => visible(el) &&
      /课程号.*教学班/.test(el.placeholder || el.title || el.getAttribute('aria-label')));
    const buttons = matchingItems(list(document,'button,a,input[type=button]'), el =>
      enabled(el) && (text(el) || clean(el.value)) === '查询');
    if (inputs.length !== 1 || buttons.length !== 1) return retry('无法唯一定位查询控件');
    const input = inputs[0];
    const {target} = task;
    const previous = new Set();
    for (const row of readRows()) previous.add(row.tr);
    input.value = target.code;
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    status.textContent = describe(target) + ' · 查询中 ' + now();
    const queryStarted = Date.now();
    const deadline = queryStarted + 20000;
    buttons[0].click();

    function inspect() {
      if (active !== task) return;
      if (limited()) return stop('页面提示访问频繁，已停止查询。');
      if (Date.now() >= task.end) return stop('本轮监测已截止。');
      if (round() !== task.round || !input.isConnected || input.value.trim() !== target.code) return stop('页面或查询条件已变化，请核对后重新启用。');
      const matching = matchingItems(readRows(), row => row.identity.id === target.id);
      if (matching.length > 1) return stop('出现多个重复班号，请手动核对。');
      const row = matching[0];
      if (!row || previous.has(row.tr)) {
        if (Date.now() >= deadline) return retry('未能确认新的教学班数据');
        waitFor(inspect, inspectMs);
        return;
      }
      if (JSON.stringify(row.identity) !== JSON.stringify(target)) return stop('教师、校区或排课信息有变，请重新选择。');
      if (row.selected || /已选中|已选上|退选|退课/.test(text(row.action))) return stop('页面显示该课程已选，请核对已选班级。');
      if (text(row.action).includes('当前时段不能选课') && !task.refreshed) {
        const resume = {
          target, round:task.round, path:location.pathname,
          start:startInput.value, end:endInput.value, expires:Date.now() + 60000
        };
        try {
          sessionStorage.setItem(reloadKey, JSON.stringify(resume));
        } catch {
          return stop('浏览器禁止临时存储，请刷新页面后重新选择。');
        }
        status.textContent = '页面仍显示非选课时段，刷新后重新检查。';
        location.reload();
        return;
      }
      const counts = row.seats.match(/^[【[]?(\d+)\/(\d+)[】\]]?$/);
      const full = row.seats === '已满' || (counts && Number(counts[1]) >= Number(counts[2]));
      if (full) {
        attempts = 0;
        status.textContent = describe(target) + ' · 已满，上次查询 ' + now();
        // 按发起查询的时间计间隔，慢响应期间不叠加请求。
        const elapsed = Date.now() - queryStarted;
        const interval = pollSeconds * 1000;
        waitFor(schedule, elapsed < interval ? interval - elapsed : interval);
        return;
      }
      if (!counts) return retry('余量格式无法识别');
      const actions = matchingItems(list(row.action,'button,a,input[type=button]'), el =>
        enabled(el) && (text(el) || clean(el.value)) === '选课');
      if (actions.length !== 1 || /不能选课|不可选|不允许|冲突|已满/.test(text(row.action))) {
        return retry('有余量，页面未提供可用的选课按钮');
      }
      if (matchingItems(list(document,'[role=dialog],.modal,.layui-layer'),visible).length) return stop('页面有弹窗，请先核对。');
      if (Date.now() < task.start || Date.now() >= task.end || active !== task) return stop('已超出选课时间。');
      // 先解除任务。即使发生网络超时、页面重载或未知响应，也不重复提交。
      stop(describe(target) + ' · 已尝试点击选课，请查看校方提示并核对已选结果。');
      actions[0].click();
    }
    waitFor(inspect, inspectMs);
  }

  let pending = false;
  new MutationObserver(changes => {
    if (pending || !matchingItems(changes,change => !panel.contains(change.target)).length) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      decorate();
    }, 250);
  }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','hidden']});

  // 列表在异步展开完成时才有布局尺寸，补查仍未挂载按钮的行。
  setInterval(() => {
    if (!active && document.querySelector('tr[id^="tr_"]') && !document.querySelector('.course-helper-watch')) decorate();
  }, 2500);

  function resumeAfterRefresh() {
    try {
      const saved = sessionStorage.getItem(reloadKey);
      if (!saved) return;
      sessionStorage.removeItem(reloadKey);
      const {target, round:previousRound, path, start, end, expires} = JSON.parse(saved);
      if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return;
      if (path !== location.pathname || !(expires > Date.now())) return;
      if (!/^tr_[a-z0-9_-]+$/i.test(target.id) || !/^[A-Za-z0-9._-]+$/.test(target.code) ||
          !target.name || !target.teacher || !target.campus || !target.time) return;
      startInput.value = start;
      endInput.value = end;
      const times = readSchedule();
      if (!times || start !== startInput.value || end !== endInput.value) return;
      setTask({target, ...times, round:previousRound, refreshed:true});
      status.textContent = '刷新完成，正在核对选课页面。';
      waitFor(schedule, 1500);
    } catch {
      stop('无法恢复监测，请重新选择教学班。');
    }
  }

  status.textContent = '待命';
  decorate();
  resumeAfterRefresh();
})();
