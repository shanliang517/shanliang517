/**
 * 周任务页面逻辑
 * ============================================================
 * 和提醒页一样只用原生 JavaScript，大致顺序：
 *
 *   1. 通用小工具与状态定义
 *   2. 存储：IndexedDB（reminder-box-tasks）优先，localStorage 兜底
 *   3. 与本地服务同步（POST /api/tasks 全量替换）
 *   4. 旧数据迁移（旧 IndexedDB logs 表 / 旧 localStorage 工作记录）
 *   5. 时间与周范围
 *   6. 渲染：进行中、本周/上周、统计
 *   7. 新增任务与图片压缩
 *   8. 状态机操作与反馈弹层
 *   9. 周总结复制、备份无、启动
 *
 * 数据流：任务保存在内存 tasks 数组 → commit() 重绘 + 存本机 + 延迟 500ms 同步给本地服务。
 */
(() => {
  'use strict';

  /* ============================================================
     1. 通用小工具与状态定义（工具函数来自 common.js）
     ============================================================ */

  const {
    $, pad, escapeHtml, uid, createStore, shrinkImage, openZoom, toast,
    toInputValue, fromInputValue
  } = window.RB;

  // 状态字符串与后台、企微文案保持一致
  const STATUS = {
    todo: '待完成',
    pending_test: '待开发测试',
    tested: '已提测',
    feedback: '反馈解决中',
    archived: '已归档'
  };

  // 有 own property 才算合法状态，避免把 __proto__ 之类当成状态
  const isStatus = (s) => Object.prototype.hasOwnProperty.call(STATUS, s);

  // 周任务区按这三种状态分组显示（todo / pending_test 没有 testedAt，固定在进行中）
  const WEEK_GROUPS = [
    { key: 'tested', title: '已提测' },
    { key: 'feedback', title: '反馈解决中' },
    { key: 'archived', title: '已归档' }
  ];

  /* ============================================================
     2. 存储
     ------------------------------------------------------------
     - IndexedDB：数据库 reminder-box-tasks，表 tasks，容量大，首选；
     - localStorage：键 reminder-box:tasks，隐私模式等场景兜底。
     任务数量不大，每次变更都整体写一遍，逻辑比逐条增删更简单可靠。
     具体实现由 common.js 的 createStore 统一处理。
     ============================================================ */

  let backend = null;   // 实际使用的存储
  let tasks = [];       // 内存中的全部任务
  let weekOffset = 0;   // 0 本周，-1 上周
  let filterModule = ''; // 功能模块筛选，空串表示全部

  async function persistAll() {
    try {
      await backend.saveAll(tasks);
    } catch {
      toast('任务保存失败');
    }
  }

  /* ============================================================
     3. 与本地服务同步
     ------------------------------------------------------------
     本地服务需要任务数据来推送每日提醒和周二周汇总。
     每次变更后延迟 500ms 发送一次全量列表，连续操作只发最后一版。
     ============================================================ */

  const HAS_BRIDGE = location.protocol === 'http:' || location.protocol === 'https:';
  let syncTimer = null;

  function syncUp() {
    if (!HAS_BRIDGE) return;
    fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tasks })
    }).catch(() => {}); // 服务没开时静默失败，页面照常使用
  }

  function commit() {
    render();
    persistAll();
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncUp, 500);
  }

  /** 启动时若本地为空，尝试从本地服务恢复；失败返回 null。 */
  async function loadRemoteTasks() {
    if (!HAS_BRIDGE) return null;
    try {
      const res = await fetch('/api/tasks');
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || !Array.isArray(data.tasks)) return null;
      return data.tasks.map(normalizeTask).filter(Boolean);
    } catch {
      return null;
    }
  }

  /* ============================================================
     4. 旧数据迁移
     ------------------------------------------------------------
     旧「完成记录」有两处来源：
     1) IndexedDB reminder-box 的 logs 表（v0.1 早期版本）；
     2) localStorage 键 reminder-box:worklogs（更早的纯文字版本）。
     仅当新任务表为空时迁移一次，映射为 status=tested、testedAt=doneAt 的任务；
     旧数据本身不删除，避免用户误以为记录丢失。
     ============================================================ */

  const LEGACY_DB_NAME = 'reminder-box';
  const LEGACY_STORE = 'logs';
  const LEGACY_LS_KEY = 'reminder-box:worklogs';

  function openLegacyDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('no idb'));
        return;
      }
      let settled = false;
      const fail = (e) => {
        if (!settled) {
          settled = true;
          reject(e || new Error('idb'));
        }
      };
      let req;
      try {
        // 与提醒页使用同一个版本 2；升级时补建缺失的表，避免后续提醒页读不到 items。
        req = indexedDB.open(LEGACY_DB_NAME, 2);
      } catch (e) {
        return fail(e);
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) {
          db.createObjectStore('items', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(LEGACY_STORE)) {
          db.createObjectStore(LEGACY_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        if (settled) return;
        settled = true;
        resolve(req.result);
      };
      req.onerror = () => fail(req.error);
      req.onblocked = () => fail(new Error('blocked'));
      setTimeout(() => fail(new Error('timeout')), 1500);
    });
  }

  async function readLegacyLogs() {
    const rows = [];
    try {
      const db = await openLegacyDB();
      if (db.objectStoreNames.contains(LEGACY_STORE)) {
        await new Promise((resolve) => {
          const t = db.transaction(LEGACY_STORE, 'readonly');
          const r = t.objectStore(LEGACY_STORE).getAll();
          t.oncomplete = () => {
            if (Array.isArray(r.result)) rows.push(...r.result);
            resolve();
          };
          t.onerror = () => resolve();
          t.onabort = () => resolve();
        });
      }
      db.close();
    } catch {
      // 打不开旧数据库时只尝试 localStorage，不影响页面启动
    }

    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_LS_KEY) || '[]');
      if (Array.isArray(legacy)) rows.push(...legacy);
    } catch {
      // 旧数据格式异常时忽略
    }
    return rows;
  }

  async function migrateLegacy() {
    const logs = await readLegacyLogs();
    const seen = new Set();
    const result = [];
    for (const log of logs) {
      if (!log || !log.id || seen.has(String(log.id))) continue;
      const doneAt = num(log.doneAt);
      if (!doneAt) continue;
      seen.add(String(log.id));
      result.push({
        id: String(log.id),
        text: typeof log.text === 'string' ? log.text : '',
        note: typeof log.doneNote === 'string' ? log.doneNote : '',
        images: Array.isArray(log.images) ? log.images.filter((x) => typeof x === 'string') : [],
        status: 'tested',
        createdAt: doneAt,
        updatedAt: Date.now(),
        testedAt: doneAt,
        archivedAt: null,
        feedbacks: [],
        linkedTaskIds: [],
        // 旧记录没有积分信息，先留空，用户提测后可再补填
        pointsTotal: null,
        pointsAllocated: null
      });
    }
    return result;
  }

  /* ============================================================
     5. 数据规范化、时间与周范围
     ============================================================ */

  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

  /** 积分统一保留两位小数。 */
  const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

  /** 解析积分输入：空 → null；非法或负数 → NaN，由调用方提示。 */
  const parsePoints = (v) => {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    const n = Number(s);
    return isFinite(n) && n >= 0 ? round2(n) : NaN;
  };

  const fmtPoints = (v) => (typeof v === 'number' && isFinite(v) ? String(round2(v)) : '—');

  /** 总积分、已分配积分与未分配积分（未分配 = 总 − 已分配，实时计算）。 */
  function pointsOf(task) {
    const total = num(task.pointsTotal);
    const allocated = num(task.pointsAllocated);
    if (total === null) {
      return { total: null, allocated, unallocated: null };
    }
    const used = allocated === null ? 0 : round2(allocated);
    return { total: round2(total), allocated: used, unallocated: round2(total - used) };
  }

  /** 汇总一组任务的积分，只统计已填写总积分的任务。 */
  function pointsSum(list) {
    const result = { count: 0, total: 0, allocated: 0, unallocated: 0 };
    list.forEach((task) => {
      const p = pointsOf(task);
      if (p.total === null) return;
      result.count++;
      result.total += p.total;
      result.allocated += p.allocated || 0;
      result.unallocated += p.unallocated || 0;
    });
    result.total = round2(result.total);
    result.allocated = round2(result.allocated);
    result.unallocated = round2(result.unallocated);
    return result;
  }

  function normalizeFeedback(raw) {
    return {
      id: raw && raw.id ? String(raw.id) : uid(),
      text: raw && typeof raw.text === 'string' ? raw.text : '',
      images: raw && Array.isArray(raw.images)
        ? raw.images.filter((x) => typeof x === 'string')
        : [],
      createdAt: num(raw && raw.createdAt) || Date.now()
    };
  }

  /** 任务点：任务下面可勾选的子项。 */
  function normalizeStep(raw) {
    return {
      id: raw && raw.id ? String(raw.id) : uid(),
      text: raw && typeof raw.text === 'string' ? raw.text : '',
      done: !!(raw && raw.done)
    };
  }

  /** 把本地或服务端读到的数据补全为页面可用结构，明显无效的条目返回 null。 */
  function normalizeTask(raw) {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    const status = isStatus(raw.status) ? raw.status : 'todo';
    return {
      id: String(raw.id),
      text: typeof raw.text === 'string' ? raw.text : '',
      note: typeof raw.note === 'string' ? raw.note : '',
      module: typeof raw.module === 'string' ? raw.module : '',
      images: Array.isArray(raw.images) ? raw.images.filter((x) => typeof x === 'string') : [],
      status,
      createdAt: num(raw.createdAt) || Date.now(),
      updatedAt: num(raw.updatedAt) || num(raw.createdAt) || Date.now(),
      testedAt: num(raw.testedAt),
      archivedAt: num(raw.archivedAt),
      feedbacks: Array.isArray(raw.feedbacks) ? raw.feedbacks.map(normalizeFeedback) : [],
      linkedTaskIds: Array.isArray(raw.linkedTaskIds)
        ? raw.linkedTaskIds.filter((x) => typeof x === 'string')
        : [],
      steps: Array.isArray(raw.steps) ? raw.steps.map(normalizeStep) : [],
      // 总积分 / 已分配积分，未分配由前两者算出，不单独存储
      pointsTotal: num(raw.pointsTotal),
      pointsAllocated: num(raw.pointsAllocated)
    };
  }

  /** 取出 date 所在周的周一 00:00。 */
  function mondayOf(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (d.getDay() + 6) % 7);
    return d;
  }

  /** 返回某周的时间范围 [开始, 结束)：0 本周，-1 上周。 */
  function weekRange(offset) {
    const start = mondayOf(new Date());
    start.setDate(start.getDate() + offset * 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return [start.getTime(), end.getTime()];
  }

  const dayLabel = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} 周${'日一二三四五六'[d.getDay()]}`;
  };

  const fullTime = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  /* ============================================================
     6. 渲染
     ============================================================ */

  const shortText = (text) => {
    const t = (text || '').trim().replace(/\s+/g, ' ');
    return t.length > 40 ? t.slice(0, 40) + '…' : t;
  };

  /** 关联任务的标题，找不到时跳过。 */
  function linkedTitles(task) {
    const names = task.linkedTaskIds
      .map((id) => tasks.find((t) => t.id === id))
      .filter(Boolean)
      .map((t) => shortText(t.text) || '（无内容）');
    return names.length ? `关联：${names.join('、')}` : '';
  }

  const moduleOf = (task) => (task.module || '').trim();

  /** 所有任务里出现过的功能模块，去重后按中文排序。 */
  function moduleNames() {
    return [...new Set(tasks.map(moduleOf).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'zh'));
  }

  /** 新增与编辑里的模块输入共用同一个候选列表。 */
  function renderModuleOptions() {
    $('#moduleList').innerHTML = moduleNames()
      .map((m) => `<option value="${escapeHtml(m)}"></option>`)
      .join('');
  }

  /** 模块筛选条：任务为主体，模块只用来过滤。 */
  function renderModuleFilter() {
    const mods = moduleNames();
    if (filterModule && mods.indexOf(filterModule) < 0) filterModule = '';
    const box = $('#moduleFilter');
    box.hidden = mods.length === 0;
    if (!mods.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = [
      `<button class="chip${filterModule ? '' : ' on'}" data-mod="">全部</button>`,
      ...mods.map((m) => `<button class="chip${filterModule === m ? ' on' : ''}" data-mod="${escapeHtml(m)}">${escapeHtml(m)}</button>`)
    ].join('');
  }

  function thumbsHtml(images, feedbackIndex) {
    if (!images || !images.length) return '';
    const fbAttr = feedbackIndex === undefined ? '' : ` data-fb="${feedbackIndex}"`;
    return `<div class="thumbs">${images
      .map((src, i) => `<img class="thumb" data-act="zoom"${fbAttr} data-i="${i}" src="${escapeHtml(src)}" alt="任务图片">`)
      .join('')}</div>`;
  }

  /** 任务点：卡片上直接勾选，标题处显示完成进度。 */
  function stepsHtml(task) {
    if (!task.steps || !task.steps.length) return '';
    const done = task.steps.filter((s) => s.done).length;
    return `<div class="steps">
      <div class="steps-head">任务点 <b>${done}</b>/${task.steps.length}</div>
      ${task.steps.map((s, i) => `<label class="step${s.done ? ' done' : ''}">
        <input type="checkbox" data-step="${i}"${s.done ? ' checked' : ''}>
        <span>${escapeHtml(s.text)}</span>
      </label>`).join('')}
    </div>`;
  }

  function feedbacksHtml(task) {
    if (!task.feedbacks.length) return '';
    return `<div class="feedbacks">${task.feedbacks
      .map((fb, fi) => `<div class="fb">
        <p>${escapeHtml(fb.text || '（图片反馈）')}</p>
        ${thumbsHtml(fb.images, fi)}
        <span class="fb-time">${fullTime(fb.createdAt)}</span>
      </div>`)
      .join('')}</div>`;
  }

  /** 积分区：提测后（已提测 / 反馈解决中）可填写，归档后只读。 */
  function pointsHtml(task) {
    const points = pointsOf(task);
    if (task.status === 'archived') {
      if (points.total === null && points.allocated === null) return '';
      return `<div class="points ro">积分：总 ${fmtPoints(points.total)} · 已分配 ${fmtPoints(points.allocated)} · 未分配 ${fmtPoints(points.unallocated)}</div>`;
    }
    if (task.status !== 'tested' && task.status !== 'feedback') return '';
    return `<div class="points" data-points>
      <div class="points-row">
        <label>总积分<input type="number" min="0" step="0.01" inputmode="decimal" data-points-total
          value="${points.total === null ? '' : fmtPoints(points.total)}" placeholder="0"></label>
        <label>已分配<input type="number" min="0" step="0.01" inputmode="decimal" data-points-allocated
          value="${points.allocated === null ? '' : fmtPoints(points.allocated)}" placeholder="0"></label>
        <span class="points-left">未分配 <b data-points-left>${fmtPoints(points.unallocated)}</b></span>
        <button class="btn mini" data-act="savePoints" title="保存总积分与已分配积分">保存积分</button>
      </div>
    </div>`;
  }

  /** 按状态机决定卡片上显示哪些按钮。 */
  function actionsHtml(task) {
    // 编辑备注/图片和删除都在状态机之外，任何状态都保留
    const edit = '<button class="btn mini" data-act="edit" title="修改备注和图片">编辑</button>';
    const del = '<button class="btn mini danger" data-act="del" title="删除任务">删除</button>';
    if (task.status === 'todo') {
      return '<button class="btn mini primary" data-act="complete">完成</button>' + edit + del;
    }
    if (task.status === 'pending_test') {
      return '<button class="btn mini primary" data-act="submitTest">提测</button>' + edit + del;
    }
    if (task.status === 'tested') {
      return '<button class="btn mini" data-act="feedback">反馈</button>'
        + '<button class="btn mini primary" data-act="archive" title="积分分配完才能归档">完成</button>'
        + edit + del;
    }
    if (task.status === 'feedback') {
      return '<button class="btn mini" data-act="feedback">追加反馈</button>'
        + '<button class="btn mini primary" data-act="retest">反馈提测</button>'
        + '<button class="btn mini" data-act="archive" title="积分分配完才能归档">完成</button>'
        + edit + del;
    }
    return '<span class="archived-hint">已归档</span>' + edit + del;
  }

  function taskHtml(task) {
    const status = isStatus(task.status) ? task.status : 'todo';
    const meta = [];
    if (task.testedAt) meta.push(`<span>提测 ${fullTime(task.testedAt)}</span>`);
    else meta.push(`<span>创建 ${fullTime(task.createdAt)}</span>`);
    if (task.archivedAt) meta.push(`<span>归档 ${fullTime(task.archivedAt)}</span>`);

    return `<article class="task st-${status}" data-id="${escapeHtml(task.id)}">
      <div class="task-main">
        <div class="task-head">
          <span class="st-badge st-${status}">${STATUS[status] || status}</span>
          ${moduleOf(task) ? `<span class="mod-tag">${escapeHtml(moduleOf(task))}</span>` : ''}
          <p class="task-text">${task.text ? escapeHtml(task.text) : '<span class="ph">图片任务</span>'}</p>
        </div>
        ${task.note ? `<p class="note">备注：${escapeHtml(task.note)}</p>` : ''}
        ${thumbsHtml(task.images)}
        ${stepsHtml(task)}
        ${linkedTitles(task) ? `<div class="links">${escapeHtml(linkedTitles(task))}</div>` : ''}
        <div class="task-meta">${meta.join('')}</div>
        ${pointsHtml(task)}
        ${feedbacksHtml(task)}
      </div>
      <div class="task-acts">${actionsHtml(task)}</div>
    </article>`;
  }

  function render() {
    renderModuleFilter();
    renderModuleOptions();

    const [start, end] = weekRange(weekOffset);

    // 模块筛选只影响展示与统计，不改变任务本身
    const visible = filterModule ? tasks.filter((t) => moduleOf(t) === filterModule) : tasks;

    // 进行中：所有未归档、且不属于所选周的任务（无提测时间，或提测时间早于该周）。
    // 这样跨周还没归档的任务不会因为切换周而消失。
    const active = visible
      .filter((t) => t.status !== 'archived' && (!t.testedAt || t.testedAt < start))
      .sort((a, b) => (b.testedAt || b.createdAt) - (a.testedAt || a.createdAt));

    // 本周/上周：按最后一次提测时间归属
    const weekTasks = visible
      .filter((t) => t.testedAt && t.testedAt >= start && t.testedAt < end)
      .sort((a, b) => b.testedAt - a.testedAt);

    $('#activeCount').textContent = String(active.length);
    $('#weekCount').textContent = String(weekTasks.length);
    $('#weekTitle').textContent = weekOffset === 0 ? '本周任务' : '上周任务';
    $('#weekRange').textContent =
      `${dayLabel(start).slice(0, 5)} ~ ${dayLabel(end - 86400000).slice(0, 5)}`;

    $('#weekChips').querySelectorAll('.chip').forEach((chip) => {
      chip.classList.toggle('on', Number(chip.dataset.week) === weekOffset);
    });

    // 统计全部按所选周：新增看 createdAt；待完成/待开发测试看创建周；
    // 已提测/反馈/归档按最后一次 testedAt 归周。
    const createdInWeek = visible.filter((t) => t.createdAt >= start && t.createdAt < end).length;
    const stats = [
      { label: weekOffset === 0 ? '本周新增' : '上周新增', value: createdInWeek },
      { label: '待完成', value: visible.filter((t) => t.status === 'todo' && t.createdAt >= start && t.createdAt < end).length },
      { label: '待开发测试', value: visible.filter((t) => t.status === 'pending_test' && t.createdAt >= start && t.createdAt < end).length },
      { label: '已提测', value: weekTasks.filter((t) => t.status === 'tested').length },
      { label: '反馈解决中', value: weekTasks.filter((t) => t.status === 'feedback').length },
      { label: '归档', value: weekTasks.filter((t) => t.status === 'archived').length }
    ];
    $('#stats').innerHTML = stats
      .map((s) => `<div class="stat"><b>${s.value}</b><span>${s.label}</span></div>`)
      .join('');

    $('#statLine').textContent = tasks.length
      ? (filterModule
        ? `模块「${filterModule}」· ${visible.length} 项任务 · 进行中 ${active.length} 项`
        : `共 ${tasks.length} 项任务 · 进行中 ${active.length} 项`)
      : '按最后一次提测时间归周，记录测试与反馈。';

    $('#activeList').innerHTML = active.length
      ? active.map(taskHtml).join('')
      : '<p class="hint">没有进行中的任务，先在上面添加一条。</p>';

    // 所选周积分合计：只统计已填写总积分的任务
    const weekPoints = pointsSum(weekTasks);
    const weekPointsEl = $('#weekPoints');
    weekPointsEl.hidden = weekPoints.count === 0;
    weekPointsEl.textContent = weekPoints.count
      ? `${weekOffset === 0 ? '本周' : '上周'}积分：总 ${fmtPoints(weekPoints.total)} · 已分配 ${fmtPoints(weekPoints.allocated)} · 未分配 ${fmtPoints(weekPoints.unallocated)}（${weekPoints.count} 项）`
      : '';

    if (!weekTasks.length) {
      $('#weekList').innerHTML = `<div class="empty">
        <div class="empty-ico">📋</div>
        <p>这一周还没有已提测的任务。<br>新增时勾选「已提测」，或把任务推进到提测即可。</p>
      </div>`;
      return;
    }

    const groups = WEEK_GROUPS
      .map((g) => ({ title: g.title, list: weekTasks.filter((t) => t.status === g.key) }))
      .filter((g) => g.list.length);

    // 数据异常（例如 testedAt 有值但状态不是上面三种）时兜底显示，避免任务凭空消失
    const other = weekTasks.filter((t) => !WEEK_GROUPS.some((g) => g.key === t.status));
    if (other.length) groups.push({ title: '其他', list: other });

    $('#weekList').innerHTML = groups
      .map((g) => `<div class="group">
        <h3 class="group-title">${g.title}<span class="count">${g.list.length}</span></h3>
        <div class="cards">${g.list.map(taskHtml).join('')}</div>
      </div>`)
      .join('');
  }

  /* ============================================================
     7. 新增任务
     ============================================================ */

  let pending = []; // 新增表单里还没保存的图片（dataURL）

  function renderPending() {
    const box = $('#pending');
    box.hidden = !pending.length;
    box.innerHTML = pending
      .map((src, i) => `<div class="p-img"><img src="${src}" alt=""><button data-rm="${i}" title="移除">✕</button></div>`)
      .join('');
  }

  async function addFiles(files) {
    const images = [...files].filter((f) => f.type && f.type.startsWith('image/'));
    if (!images.length) return;
    for (const file of images) {
      try {
        pending.push(await shrinkImage(file));
      } catch {
        toast('这张图片读不出来');
      }
    }
    renderPending();
  }

  /** 新增表单的临时状态：任务点与已选关联任务。 */
  let ptDraft = [];          // 新增表单里的任务点
  let linkDraft = new Set(); // 新增表单里已选的关联任务

  function renderPtDraft() {
    const box = $('#ptList');
    box.hidden = !ptDraft.length;
    box.innerHTML = ptDraft
      .map((s, i) => `<span class="tp-item">${escapeHtml(s.text)}<button type="button" data-pt-rm="${i}" title="移除">✕</button></span>`)
      .join('');
  }

  function addPtDraft() {
    const input = $('#ptInput');
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    ptDraft.push({ id: uid(), text, done: false });
    input.value = '';
    input.focus();
    renderPtDraft();
  }

  function linkHintText() {
    const ids = [...linkDraft].filter((id) => tasks.some((t) => t.id === id));
    if (!ids.length) return '未选择';
    if (ids.length === 1) {
      const t = tasks.find((x) => x.id === ids[0]);
      return `已选：${shortText(t.text) || '（无内容）'}`;
    }
    return `已选 ${ids.length} 项`;
  }

  function updateLinkHint() {
    $('#linkHint').textContent = linkHintText();
  }

  /** 关联任务弹层：搜索 / 按模块筛选 / 勾选。 */
  function renderLinkList() {
    const q = $('#linkSearch').value.trim().toLowerCase();
    const mod = $('#linkModule').value;
    const list = tasks
      .slice()
      .sort((a, b) => (b.testedAt || b.createdAt) - (a.testedAt || a.createdAt))
      .filter((t) => {
        if (mod && moduleOf(t) !== mod) return false;
        if (!q) return true;
        return (t.text || '').toLowerCase().indexOf(q) >= 0
          || (t.note || '').toLowerCase().indexOf(q) >= 0;
      });

    const box = $('#linkList');
    if (!list.length) {
      box.innerHTML = '<p class="hint">没有可关联的任务</p>';
      return;
    }
    box.innerHTML = list.map((t) => {
      const meta = [
        moduleOf(t) ? `模块：${moduleOf(t)}` : '',
        STATUS[t.status] || t.status,
        fullTime(t.testedAt || t.createdAt)
      ].filter(Boolean).join(' · ');
      return `<label class="link-row">
        <input type="checkbox" value="${escapeHtml(t.id)}"${linkDraft.has(t.id) ? ' checked' : ''}>
        <span class="link-main">
          <span class="link-text">${escapeHtml(shortText(t.text) || '（无内容）')}</span>
          <span class="link-meta">${escapeHtml(meta)}</span>
        </span>
      </label>`;
    }).join('');
  }

  function openLinkPicker() {
    // 已选任务被删掉时同步清理，避免保存出不存在的关联
    linkDraft = new Set([...linkDraft].filter((id) => tasks.some((t) => t.id === id)));
    const mods = moduleNames();
    $('#linkModule').innerHTML = '<option value="">全部模块</option>'
      + mods.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    $('#linkModule').value = '';
    $('#linkSearch').value = '';
    renderLinkList();
    $('#linkOv').hidden = false;
    $('#linkSearch').focus();
  }

  function closeLinkPicker() {
    $('#linkOv').hidden = true;
  }

  function saveTask() {
    const text = $('#text').value.trim();
    const note = $('#note').value.trim();
    const modName = $('#module').value.trim();
    const tested = $('#tested').checked;
    const taskTime = fromInputValue($('#taskTime').value) || Date.now();
    const linkedTaskIds = [...linkDraft].filter((id) => tasks.some((t) => t.id === id));

    if (!text && !pending.length) {
      $('#text').focus();
      toast('写点什么，或者贴一张图');
      return;
    }

    const now = Date.now();
    tasks.unshift({
      id: uid(),
      text,
      note,
      module: modName,
      images: pending.slice(),
      status: tested ? 'tested' : 'todo',
      createdAt: taskTime,
      updatedAt: now,
      // 勾选「已提测」时，任务日期同时作为提测时间，从而立即归入对应周
      testedAt: tested ? taskTime : null,
      archivedAt: null,
      feedbacks: [],
      linkedTaskIds,
      steps: ptDraft.map((s) => ({ id: s.id, text: s.text, done: s.done })),
      // 积分在提测后才填写，新增时先留空
      pointsTotal: null,
      pointsAllocated: null
    });

    // 清空表单，日期恢复为现在；功能模块保留，方便连续录入同一模块
    pending = [];
    ptDraft = [];
    linkDraft = new Set();
    $('#text').value = '';
    $('#note').value = '';
    $('#tested').checked = false;
    $('#taskTime').value = toInputValue(Date.now());
    renderPending();
    renderPtDraft();
    updateLinkHint();

    commit();
    toast(tested ? '已添加，状态为「已提测」' : '已添加到进行中');
  }

  /* ============================================================
     8. 状态机操作与反馈弹层
     ============================================================ */

  /**
   * 状态机：
   * todo --完成--> pending_test --提测--> tested --反馈--> feedback
   * tested/feedback --完成--> archived
   * feedback --反馈提测--> tested（testedAt 更新，任务移动到新周）
   */
  function handleAction(task, act) {
    const now = Date.now();
    if (act === 'complete' && task.status === 'todo') {
      task.status = 'pending_test';
    } else if (act === 'submitTest' && task.status === 'pending_test') {
      task.status = 'tested';
      task.testedAt = now;
    } else if (act === 'retest' && task.status === 'feedback') {
      task.status = 'tested';
      task.testedAt = now;
    } else if (act === 'archive' && (task.status === 'tested' || task.status === 'feedback')) {
      // 提测后代表开发完成，可以分次拿积分；积分全部分配完才正式归档
      const points = pointsOf(task);
      if (points.total === null) {
        toast('先填写并保存总积分，积分分配完才能归档');
        return;
      }
      if (Math.abs(points.unallocated) > 1e-9) {
        toast(`还有 ${fmtPoints(points.unallocated)} 积分未分配，分配完再归档`);
        return;
      }
      task.status = 'archived';
      task.archivedAt = now;
    } else {
      return;
    }
    task.updatedAt = now;
    commit();
    toast('已更新为「' + STATUS[task.status] + '」');
  }

  /** 保存卡片上填写的总积分与已分配积分。 */
  function savePoints(task, box) {
    if (!box) return;
    const totalInput = box.querySelector('[data-points-total]');
    const allocatedInput = box.querySelector('[data-points-allocated]');
    const total = parsePoints(totalInput.value);
    const allocatedRaw = parsePoints(allocatedInput.value);

    if (total === null) {
      toast('先填写总积分');
      totalInput.focus();
      return;
    }
    if (Number.isNaN(total) || Number.isNaN(allocatedRaw)) {
      toast('积分请填 0 或正数，最多两位小数');
      return;
    }
    const allocated = allocatedRaw === null ? 0 : allocatedRaw;
    if (allocated > total) {
      toast('已分配积分不能超过总积分');
      allocatedInput.focus();
      return;
    }

    task.pointsTotal = total;
    task.pointsAllocated = allocated;
    task.updatedAt = Date.now();
    commit();
    toast(allocated === total ? '积分已保存，已分配完毕，可以归档了' : '积分已保存');
  }

  let fbTask = null;   // 正在填写反馈的任务
  let fbPending = [];  // 反馈里还没保存的图片

  function renderFbPending() {
    const box = $('#fbPending');
    box.hidden = !fbPending.length;
    box.innerHTML = fbPending
      .map((src, i) => `<div class="p-img"><img src="${src}" alt=""><button data-fb-rm="${i}" title="移除">✕</button></div>`)
      .join('');
  }

  function openFeedback(task) {
    fbTask = task;
    fbPending = [];
    $('#fbTaskText').textContent = shortText(task.text) || '（图片任务）';
    $('#fbText').value = '';
    renderFbPending();
    $('#fbOv').hidden = false;
    $('#fbText').focus();
  }

  function closeFeedback() {
    $('#fbOv').hidden = true;
    fbTask = null;
    fbPending = [];
  }

  async function addFeedbackFiles(files) {
    const images = [...files].filter((f) => f.type && f.type.startsWith('image/'));
    if (!images.length) return;
    for (const file of images) {
      try {
        fbPending.push(await shrinkImage(file));
      } catch {
        toast('这张图片读不出来');
      }
    }
    renderFbPending();
  }

  function submitFeedback() {
    if (!fbTask) return;
    const text = $('#fbText').value.trim();
    if (!text && !fbPending.length) {
      $('#fbText').focus();
      toast('写点反馈内容，或者贴一张图');
      return;
    }

    const now = Date.now();
    fbTask.feedbacks.push({
      id: uid(),
      text,
      images: fbPending.slice(),
      createdAt: now
    });
    // tested 收到反馈后进入「反馈解决中」；feedback 追加反馈保持原状态
    if (fbTask.status === 'tested') fbTask.status = 'feedback';
    fbTask.updatedAt = now;

    closeFeedback();
    commit();
    toast('反馈已保存');
  }

  let edTask = null;    // 正在编辑备注/图片的任务
  let edImages = [];    // 编辑中的图片：原有图片 + 新加的图片
  let edSteps = [];     // 编辑中的任务点

  function renderEdImages() {
    const box = $('#edImages');
    box.hidden = !edImages.length;
    box.innerHTML = edImages
      .map((src, i) => `<div class="p-img"><img src="${src}" alt=""><button data-ed-rm="${i}" title="移除">✕</button></div>`)
      .join('');
  }

  function renderEdSteps() {
    const box = $('#edSteps');
    box.hidden = !edSteps.length;
    box.innerHTML = edSteps
      .map((s, i) => `<span class="tp-item${s.done ? ' done' : ''}">${escapeHtml(s.text)}<button type="button" data-ed-step-rm="${i}" title="移除">✕</button></span>`)
      .join('');
  }

  function addEdStep() {
    const input = $('#edStepInput');
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    edSteps.push({ id: uid(), text, done: false });
    input.value = '';
    input.focus();
    renderEdSteps();
  }

  function openEdit(task) {
    edTask = task;
    edImages = task.images.slice();
    edSteps = task.steps.map((s) => ({ id: s.id, text: s.text, done: s.done }));
    $('#edTaskText').textContent = shortText(task.text) || '（图片任务）';
    $('#edModule').value = task.module || '';
    $('#edNote').value = task.note || '';
    renderEdImages();
    renderEdSteps();
    $('#editOv').hidden = false;
    $('#edNote').focus();
  }

  function closeEdit() {
    $('#editOv').hidden = true;
    edTask = null;
    edImages = [];
    edSteps = [];
  }

  async function addEditFiles(files) {
    const images = [...files].filter((f) => f.type && f.type.startsWith('image/'));
    if (!images.length) return;
    for (const file of images) {
      try {
        edImages.push(await shrinkImage(file));
      } catch {
        toast('这张图片读不出来');
      }
    }
    renderEdImages();
  }

  function submitEdit() {
    if (!edTask) return;
    edTask.module = $('#edModule').value.trim();
    edTask.note = $('#edNote').value.trim();
    edTask.images = edImages.slice();
    edTask.steps = edSteps.map((s) => ({ id: s.id, text: s.text, done: s.done }));
    edTask.updatedAt = Date.now();
    closeEdit();
    commit();
    toast('修改已保存');
  }

  /* ============================================================
     9. 事件绑定、周总结复制与启动
     ============================================================ */

  // 任务卡片上的操作全部用事件委托，避免给每张卡片单独绑定
  document.querySelector('main').addEventListener('click', (e) => {
    const hit = e.target.closest('[data-act]');
    if (!hit) return;
    const host = hit.closest('.task');
    const task = host && tasks.find((t) => t.id === host.dataset.id);
    if (!task) return;

    const act = hit.dataset.act;
    if (act === 'zoom') {
      if (hit.dataset.fb !== undefined) {
        const fb = task.feedbacks[Number(hit.dataset.fb)];
        if (fb) openZoom(fb.images[Number(hit.dataset.i)]);
      } else {
        openZoom(task.images[Number(hit.dataset.i)]);
      }
      return;
    }
    if (act === 'savePoints') {
      savePoints(task, hit.closest('[data-points]'));
      return;
    }
    if (act === 'archive') {
      // 输入框里填了但没保存时，先提醒保存，避免误以为积分已生效
      const box = host.querySelector('[data-points]');
      if (box) {
        const typedTotal = parsePoints(box.querySelector('[data-points-total]').value);
        const typedAllocated = parsePoints(box.querySelector('[data-points-allocated]').value);
        const saved = pointsOf(task);
        const typedUsed = Number.isNaN(typedAllocated) ? NaN : (typedAllocated === null ? 0 : typedAllocated);
        const savedUsed = saved.allocated === null ? 0 : saved.allocated;
        if (Number.isNaN(typedTotal) || typedTotal !== saved.total
          || Number.isNaN(typedUsed) || typedUsed !== savedUsed) {
          toast('积分还没保存，先点「保存积分」');
          return;
        }
      }
    }
    if (act === 'edit') {
      openEdit(task);
      return;
    }
    if (act === 'feedback') {
      openFeedback(task);
      return;
    }
    if (act === 'del') {
      // 删除是不可撤销操作，先让用户确认
      if (!window.confirm(`确定删除「${shortText(task.text) || '图片任务'}」？`)) return;
      tasks = tasks.filter((t) => t.id !== task.id);
      // 其它任务对它的关联一并清理，避免显示已删除任务
      tasks.forEach((t) => {
        if (t.linkedTaskIds && t.linkedTaskIds.length) {
          t.linkedTaskIds = t.linkedTaskIds.filter((id) => id !== task.id);
        }
      });
      commit();
      toast('任务已删除');
      return;
    }
    handleAction(task, act);
  });

  // 积分输入时即时算出「未分配」，不用等保存
  document.querySelector('main').addEventListener('input', (e) => {
    const input = e.target.closest('[data-points-total], [data-points-allocated]');
    if (!input) return;
    const box = input.closest('[data-points]');
    const left = box && box.querySelector('[data-points-left]');
    if (!left) return;

    const total = parsePoints(box.querySelector('[data-points-total]').value);
    const allocated = parsePoints(box.querySelector('[data-points-allocated]').value);
    if (typeof total !== 'number' || Number.isNaN(total)) {
      left.textContent = '—';
      return;
    }
    const used = typeof allocated === 'number' && !Number.isNaN(allocated) ? allocated : 0;
    left.textContent = fmtPoints(total - used);
  });

  // 任务点勾选：直接在卡片上切换完成状态
  document.querySelector('main').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-step]');
    if (!cb) return;
    const host = cb.closest('.task');
    const task = host && tasks.find((t) => t.id === host.dataset.id);
    const index = Number(cb.dataset.step);
    if (!task || !task.steps[index]) return;
    task.steps[index].done = cb.checked;
    task.updatedAt = Date.now();
    commit();
  });

  // 功能模块筛选：任务不改动，只切换展示范围
  $('#moduleFilter').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-mod]');
    if (!chip) return;
    filterModule = chip.dataset.mod;
    render();
  });

  $('#weekChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-week]');
    if (!chip) return;
    weekOffset = Number(chip.dataset.week);
    render();
  });

  $('#save').addEventListener('click', saveTask);

  // 新增表单：任务点
  $('#ptAdd').addEventListener('click', addPtDraft);
  $('#ptInput').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addPtDraft();
  });
  $('#ptList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pt-rm]');
    if (!btn) return;
    ptDraft.splice(Number(btn.dataset.ptRm), 1);
    renderPtDraft();
  });

  // 关联任务弹层
  $('#linkBtn').addEventListener('click', openLinkPicker);
  $('#linkClose').addEventListener('click', closeLinkPicker);
  $('#linkCancel').addEventListener('click', closeLinkPicker);
  $('#linkOk').addEventListener('click', () => {
    closeLinkPicker();
    updateLinkHint();
  });
  $('#linkSearch').addEventListener('input', renderLinkList);
  $('#linkModule').addEventListener('change', renderLinkList);
  $('#linkList').addEventListener('change', (e) => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    if (cb.checked) linkDraft.add(cb.value);
    else linkDraft.delete(cb.value);
  });

  // 编辑弹层：任务点
  $('#edStepAdd').addEventListener('click', addEdStep);
  $('#edStepInput').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addEdStep();
  });
  $('#edSteps').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ed-step-rm]');
    if (!btn) return;
    edSteps.splice(Number(btn.dataset.edStepRm), 1);
    renderEdSteps();
  });

  $('#text').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      saveTask();
    }
  });

  // 输入框高度随内容自动变高，最多 200px
  $('#text').addEventListener('input', (e) => {
    const t = e.target;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 200) + 'px';
  });

  $('#file').addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = '';
  });

  $('#pending').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rm]');
    if (!btn) return;
    pending.splice(Number(btn.dataset.rm), 1);
    renderPending();
  });

  $('#fbClose').addEventListener('click', closeFeedback);
  $('#fbCancel').addEventListener('click', closeFeedback);
  $('#fbSubmit').addEventListener('click', submitFeedback);
  $('#fbFile').addEventListener('change', (e) => {
    addFeedbackFiles(e.target.files);
    e.target.value = '';
  });
  $('#fbPending').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fb-rm]');
    if (!btn) return;
    fbPending.splice(Number(btn.dataset.fbRm), 1);
    renderFbPending();
  });

  $('#edClose').addEventListener('click', closeEdit);
  $('#edCancel').addEventListener('click', closeEdit);
  $('#edSave').addEventListener('click', submitEdit);
  $('#edFile').addEventListener('change', (e) => {
    addEditFiles(e.target.files);
    e.target.value = '';
  });
  $('#edImages').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ed-rm]');
    if (!btn) return;
    edImages.splice(Number(btn.dataset.edRm), 1);
    renderEdImages();
  });

  // 粘贴截图：编辑弹层贴给编辑，反馈弹层贴给反馈，否则贴给新增表单
  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;

    if (!$('#editOv').hidden) {
      e.preventDefault();
      addEditFiles(files);
      return;
    }
    if (!$('#fbOv').hidden) {
      e.preventDefault();
      addFeedbackFiles(files);
      return;
    }
    if (!$('#zoomOv').hidden) return;

    e.preventDefault();
    addFiles(files);
  });

  // 拖拽图片到新增表单
  const composer = $('#composer');

  ['dragenter', 'dragover'].forEach((ev) => composer.addEventListener(ev, (e) => {
    e.preventDefault();
    composer.classList.add('drag');
  }));

  ['dragleave', 'drop'].forEach((ev) => composer.addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'dragleave' && composer.contains(e.relatedTarget)) return;
    composer.classList.remove('drag');
  }));

  composer.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  // Esc：先关大图，再关关联弹层，最后关编辑/反馈弹层
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#zoomOv').hidden) { $('#zoomOv').hidden = true; return; }
    if (!$('#linkOv').hidden) { closeLinkPicker(); return; }
    if (!$('#editOv').hidden) { closeEdit(); return; }
    if (!$('#fbOv').hidden) closeFeedback();
  });

  /** 当前周的纯文本总结，可直接粘贴进周报。 */
  function weekSummaryText() {
    const [start, end] = weekRange(weekOffset);
    const title = (weekOffset === 0 ? '本周任务：' : '上周任务：')
      + `${dayLabel(start).slice(0, 5)} ~ ${dayLabel(end - 86400000).slice(0, 5)}`;
    const list = tasks
      .filter((t) => t.testedAt && t.testedAt >= start && t.testedAt < end)
      .sort((a, b) => a.testedAt - b.testedAt);

    if (!list.length) return title + '\n（暂无任务）';

    const lines = [title];
    list.forEach((t) => {
      const images = t.images.length ? `（含 ${t.images.length} 张图）` : '';
      lines.push(`- ${dayLabel(t.testedAt)}：${t.text || '图片任务'}【${STATUS[t.status] || t.status}】${images}`);
      if (t.module) lines.push(`  模块：${t.module}`);
      if (t.note) lines.push(`  备注：${t.note}`);
      if (t.steps.length) {
        const done = t.steps.filter((s) => s.done).length;
        lines.push(`  任务点：${done}/${t.steps.length}`);
      }
      const points = pointsOf(t);
      if (points.total !== null) {
        lines.push(`  积分：总 ${fmtPoints(points.total)} · 已分配 ${fmtPoints(points.allocated)} · 未分配 ${fmtPoints(points.unallocated)}`);
      }
      if (t.feedbacks.length) lines.push(`  反馈 ${t.feedbacks.length} 条`);
    });

    // 明细之后追加合计，方便直接贴进周报
    const sum = pointsSum(list);
    if (sum.count) {
      lines.push(`合计积分：总 ${fmtPoints(sum.total)} · 已分配 ${fmtPoints(sum.allocated)} · 未分配 ${fmtPoints(sum.unallocated)}（${sum.count} 项已填写）`);
    }
    return lines.join('\n');
  }

  async function copySummary() {
    const text = weekSummaryText();
    try {
      await navigator.clipboard.writeText(text);
      toast('周总结已复制，直接粘贴到周报里');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? '周总结已复制' : '复制失败，请手动选择文本复制');
    }
  }

  $('#copyBtn').addEventListener('click', copySummary);

  /* ============================================================
     10. 启动（Toast 来自 common.js）
     ============================================================ */

  (async function boot() {
    // 存储：IndexedDB 优先，打不开时 common.js 自动退回 localStorage
    backend = await createStore({
      dbName: 'reminder-box-tasks',
      dbVersion: 1,
      storeName: 'tasks',
      localStorageKey: 'reminder-box:tasks'
    });

    try {
      tasks = ((await backend.all()) || []).map(normalizeTask).filter(Boolean);
    } catch {
      tasks = [];
    }

    // 本地为空时先问本地服务；服务端也没有数据才做旧记录迁移（仅一次）
    if (!tasks.length) {
      const remote = await loadRemoteTasks();
      if (remote && remote.length) tasks = remote;
    }
    if (!tasks.length) {
      // 迁移只执行一次：即使用户之后删光任务，也不会把旧记录重新迁回来
      let migratedBefore = false;
      try {
        migratedBefore = localStorage.getItem('reminder-box:tasks-migrated') === '1';
      } catch {
        migratedBefore = false;
      }
      if (!migratedBefore) {
        const migrated = await migrateLegacy();
        if (migrated.length) {
          tasks = migrated;
          toast(`已把 ${migrated.length} 条旧完成记录迁移为周任务`);
        }
        try {
          localStorage.setItem('reminder-box:tasks-migrated', '1');
        } catch {
          // 存储不可用时忽略，最多下次再尝试迁移
        }
      }
    }

    // 默认任务日期=现在
    $('#taskTime').value = toInputValue(Date.now());

    await persistAll();
    render();
    syncUp(); // 本地（或刚恢复的数据）为准整体推给本地服务
  })();
})();
