/**
 * 提醒箱页面逻辑
 * ============================================================
 * 整个页面只用原生 JavaScript（没有 React/Vue 等框架），
 * 打开这个文件就能从头读到尾。大致顺序是：
 *
 *   1. 通用小工具（取元素、转义 HTML、生成 id）
 *   2. 存储：优先 IndexedDB，不可用时退回 localStorage
 *   3. 与本地服务同步（把到期提醒交给本地服务推送到企业微信）
 *   4. 时间格式化
 *   5. 渲染列表
 *   6. 输入区（文字、图片、快捷时间）
 *   7. 鼠标/键盘交互（完成、删除、编辑、粘贴、拖拽）
 *   8. 到点弹窗
 *   9. 编辑弹层 / 看大图
 *   9.5 工作记录 / 周总结（独立于提醒）
 *  10. 备份导入导出
 *  10. 启动
 *
 * 数据流：用户操作 → 修改 items 数组 → persist() 存本机 → commit() 重绘并同步给本地服务
 */
(() => {
  'use strict'; // 严格模式：一些容易写错的语法会直接报错，便于发现问题

  /* ============================================================
     1. 通用小工具
     ============================================================ */

  // $ 是 querySelector 的简写，$('#save') 等价于 document.querySelector('#save')
  const $ = (selector) => document.querySelector(selector);

  // 个位数补零：9 → "09"，用于时间显示
  const pad = (n) => String(n).padStart(2, '0');

  // 把用户输入的文字安全地放进 HTML。
  // 如果直接把用户输入拼进 innerHTML，输入里带 <script> 就会被当成代码执行（XSS）。
  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));

  // 生成一个尽量不重复的 id：当前时间(36 进制) + 随机串
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /* ============================================================
     2. 存储
     ------------------------------------------------------------
     浏览器里的数据存在两个地方：
     - IndexedDB：容量大，适合存截图（dataURL 字符串很长）——首选；
     - localStorage：几乎所有浏览器都有，但容量只有几 MB——兜底。

     外部只通过 backend.all() / backend.put() / backend.del() 调用，
     这样上层代码不用关心底层到底用的是哪一种存储。
     ============================================================ */

  const LS_KEY = 'reminder-box:items';      // localStorage 里提醒的键名
  const LOG_LS_KEY = 'reminder-box:worklogs'; // 旧版工作记录的键名（现在只用于迁移）
  let backend = null;                  // 实际使用的存储对象（打开数据库后赋值）
  let items = [];                      // 内存中的全部提醒，页面显示都以它为准
  let logs = [];                       // 工作记录：只用于周总结，不出现在提醒列表里

  /** 保存一条工作记录；图片也随记录进入 IndexedDB，不占 localStorage 配额。 */
  const persistLog = (log) => Promise.resolve(backend.putLog(log)).catch(() => toast('工作记录保存失败'));

  /**
   * 把回调风格的 IndexedDB 包装成 Promise，方便用 await 调用。
   * 返回的对象有三个方法：all() 查全部、put() 存一条、del() 删一条。
   */
  function openDB() {
    return new Promise((resolve, reject) => {
      let settled = false; // 防止 onsuccess 和超时同时触发
      const fail = (e) => {
        if (!settled) {
          settled = true;
          reject(e || new Error('idb'));
        }
      };

      let req;
      try {
        req = indexedDB.open('reminder-box', 2); // 数据库名、版本号；v2 新增 logs 表
      } catch (e) {
        return fail(e);
      }

      // 第一次打开（或版本升级）时建表：items 存提醒，logs 存独立工作记录
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) {
          db.createObjectStore('items', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('logs')) {
          db.createObjectStore('logs', { keyPath: 'id' });
        }
      };

      req.onsuccess = () => {
        if (settled) return;
        settled = true;
        const db = req.result;
        resolve({
          kind: 'idb',
          all: () => tx(db, 'readonly', (store) => store.getAll()),
          put: (it) => tx(db, 'readwrite', (store) => store.put(it)),
          del: (id) => tx(db, 'readwrite', (store) => store.delete(id)),
          allLogs: () => tx(db, 'readonly', (store) => store.getAll(), 'logs'),
          putLog: (log) => tx(db, 'readwrite', (store) => store.put(log), 'logs'),
          delLog: (id) => tx(db, 'readwrite', (store) => store.delete(id), 'logs')
        });
      };

      req.onerror = () => fail(req.error);
      req.onblocked = () => fail(new Error('blocked'));
      // 某些隐私模式会一直不给回调，1.5 秒后当作失败，退回 localStorage
      setTimeout(() => fail(new Error('timeout')), 1500);
    });
  }

  /** 执行一次 IndexedDB 事务，并等它完成。storeName 区分提醒表和工作记录表。 */
  function tx(db, mode, fn, storeName = 'items') {
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const r = fn(t.objectStore(storeName));
      t.oncomplete = () => resolve(r ? r.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  /** localStorage 版存储，接口和 openDB() 返回的对象完全一致。 */
  function localStore() {
    // 从 localStorage 读出数组；内容坏了就当空数组
    const read = () => {
      try {
        return JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      } catch {
        return [];
      }
    };

    // 写回 localStorage，空间不足时提示用户
    const write = (arr) => {
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(arr));
      } catch {
        toast('本机存储空间不够了，先删掉一些旧图片');
      }
    };

    // localStorage 兜底时，工作记录用另一个键，仍然和提醒隔离。
    // 注意：这种兜底模式容量较小，图片过多时 writeLogs 会提示保存失败。
    const readLogs = () => {
      try {
        const arr = JSON.parse(localStorage.getItem(LOG_LS_KEY) || '[]');
        return Array.isArray(arr) ? arr : [];
      } catch {
        return [];
      }
    };
    const writeLogs = (arr) => {
      try {
        localStorage.setItem(LOG_LS_KEY, JSON.stringify(arr));
      } catch {
        toast('工作记录保存失败：图片太多，先删掉一些旧记录');
      }
    };

    return {
      kind: 'local',
      all: async () => read(),
      put: async (it) => {
        const arr = read();
        const i = arr.findIndex((x) => x.id === it.id);
        if (i >= 0) arr[i] = it; // 已存在就覆盖
        else arr.push(it);       // 不存在就追加
        write(arr);
      },
      del: async (id) => write(read().filter((x) => x.id !== id)),
      allLogs: async () => readLogs(),
      putLog: async (log) => {
        const arr = readLogs();
        const i = arr.findIndex((x) => x.id === log.id);
        if (i >= 0) arr[i] = log;
        else arr.push(log);
        writeLogs(arr);
      },
      delLog: async (id) => writeLogs(readLogs().filter((x) => x.id !== id))
    };
  }

  /** 保存单条提醒到本机存储；失败时只弹提示，不打断页面操作。 */
  const persist = (it) => Promise.resolve(backend.put(it)).catch(() => toast('保存失败'));

  /* ============================================================
     3. 与本地服务同步
     ------------------------------------------------------------
     浏览器页面关掉后，到点弹窗就不会出现了。
     所以页面会把「未完成 + 设了时间」的条目 POST 给本地服务（start.py 启动的那个），
     由它在后台检查并推送到企业微信。

     直接双击打开 index.html 时协议是 file://，没有本地服务可连，
     此时 HAS_BRIDGE 为 false，所有同步逻辑自动跳过，页面仍可当纯本地清单使用。
     ============================================================ */

  const HAS_BRIDGE = location.protocol === 'http:' || location.protocol === 'https:';
  let syncTimer = null;

  /** 把当前未完成、有时限的条目发给本地服务。 */
  function syncUp() {
    if (!HAS_BRIDGE) return;

    const payload = items
      .filter((i) => !i.done && i.dueAt)
      .map((i) => ({
        id: i.id,
        text: i.text,
        dueAt: i.dueAt,
        done: false,
        images: i.images || []
      }));

    // 工作记录独立同步：服务端周二推送「上周完成总结」时要用。
    // 它来自「完成记录」面板里手动记的内容，和上面的提醒列表没有关系。
    const records = logs.map((i) => ({
      id: i.id,
      text: i.text,
      doneAt: i.doneAt,
      doneNote: i.doneNote || '',
      tested: !!i.tested,
      images: i.images || [] // 工作记录也可以带截图
    }));

    fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: payload, records })
    }).catch(() => {}); // 服务没开时静默失败，不影响页面本身
  }

  /**
   * 任何会改变提醒的操作都走这里：
   * 先重绘页面，再延迟 0.5 秒同步。
   * 延迟是为了让连续操作（比如连续勾选几条）只发一次请求。
   */
  function commit() {
    render();
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncUp, 500);
  }

  /** 询问本地服务状态，更新页脚文案。 */
  async function checkBridge() {
    if (!HAS_BRIDGE) return;
    try {
      const res = await fetch('/api/health');
      if (!res.ok) throw new Error('no bridge');
      const data = await res.json();
      $('#footText').textContent = data.webhook
        ? '已连接本地服务 · 到点推送到企业微信'
        : '已连接本地服务 · 还没填企微 webhook';
    } catch {
      $('#footText').textContent = '未连接本地服务，只在页面内提醒';
    }
  }

  /* ============================================================
     4. 时间格式化
     ============================================================ */

  /** 判断两个 Date 是不是同一天（只比较年月日）。 */
  function isSameDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  const isToday = (ms) => isSameDay(new Date(ms), new Date());

  /** 把时间戳显示成「今天 18:00」「明天 09:00」「12月20日 14:30」这种易读形式。 */
  function absTime(ms) {
    const d = new Date(ms);
    const now = new Date();
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());

    if (isToday(ms)) return '今天 ' + hm;

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (isSameDay(d, tomorrow)) return '明天 ' + hm;

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (isSameDay(d, yesterday)) return '昨天 ' + hm;

    // 不是今年的话，前面补上年份
    const year = d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '年';
    return year + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  }

  /** 显示「还有 2 小时」「逾期 5 分钟」这样的相对时间。 */
  function relTime(ms) {
    const diff = ms - Date.now(); // 正数表示还没到，负数表示已逾期
    const min = Math.round(Math.abs(diff) / 60000);
    let text;

    if (min < 1) text = '不到 1 分钟';
    else if (min < 60) text = min + ' 分钟';
    else if (min < 1440) {
      const h = Math.floor(min / 60);
      const m = min % 60;
      text = h + ' 小时' + (m ? ' ' + m + ' 分' : '');
    } else {
      const d = Math.floor(min / 1440);
      const h = Math.round((min % 1440) / 60);
      text = d + ' 天' + (h && d < 7 ? ' ' + h + ' 小时' : '');
    }

    return (diff < 0 ? '逾期 ' : '还有 ') + text;
  }

  /**
   * 时间戳 → <input type="datetime-local"> 需要的字符串（如 "2026-12-17T18:00"）。
   * datetime-local 使用的是「本地时间」，而 toISOString() 是 UTC，
   * 所以要减去时区偏移，显示出来才是用户选的本地时间。
   */
  const toInputValue = (ms) => {
    const d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };

  /** <input type="datetime-local"> 的值 → 时间戳；空值返回 null。 */
  const fromInputValue = (v) => (v ? new Date(v).getTime() : null);

  /* ============================================================
     5. 渲染列表
     ============================================================ */

  let doneOpen = false; // 「已完成」分组是否展开

  /** 生成一条提醒卡片的 HTML。 */
  function cardHtml(it, now) {
    const late = !it.done && it.dueAt && it.dueAt <= now; // 是否已逾期

    // 时间信息：有 dueAt 就显示相对时间 + 绝对时间，否则显示「没有提醒时间」
    const meta = it.dueAt
      ? `<span class="badge${late ? ' danger' : ''}">${relTime(it.dueAt)}</span><span>${absTime(it.dueAt)}</span>`
      : '<span>没有提醒时间</span>';

    // 已完成条目只显示完成时间；周总结内容在独立的「完成记录」里维护
    const doneMeta = it.done && it.doneAt
      ? `<span>完成于 ${absTime(it.doneAt)}</span>`
      : '';

    // 图片缩略图；data-i 记录是第几张，点击看大图时用
    const thumbs = it.images && it.images.length
      ? `<div class="thumbs">${it.images
          .map((src, i) => `<img class="thumb" data-act="zoom" data-i="${i}" src="${src}" alt="图片">`)
          .join('')}</div>`
      : '';

    return `<article class="item${late ? ' late' : ''}${it.done ? ' done' : ''}" data-id="${it.id}">
      <input class="cb" type="checkbox" data-act="toggle" ${it.done ? 'checked' : ''} aria-label="标记完成">
      <div class="main">
        <p class="text">${it.text ? escapeHtml(it.text) : '<span class="ph">图片提醒</span>'}</p>
        <div class="meta">${meta}${doneMeta}</div>
        ${thumbs}
      </div>
      <div class="acts">
        <button class="ico" data-act="edit" title="编辑">✎</button>
        <button class="ico del" data-act="del" title="删除">✕</button>
      </div>
    </article>`;
  }

  /** 生成一个分组（标题 + 若干卡片）。 */
  function sectionHtml(title, list, cls, now) {
    return `<section class="sec ${cls || ''}">
      <h2>${title}<span class="count">${list.length}</span></h2>
      <div class="cards">${list.map((it) => cardHtml(it, now)).join('')}</div>
    </section>`;
  }

  /** 根据 items 重新绘制整个列表。任何数据变化后调用它即可。 */
  function render() {
    const now = Date.now();
    const active = items.filter((i) => !i.done); // 未完成
    const overdue = active
      .filter((i) => i.dueAt && i.dueAt <= now)
      .sort((a, b) => a.dueAt - b.dueAt); // 逾期越久越靠前
    const upcoming = active
      .filter((i) => i.dueAt && i.dueAt > now)
      .sort((a, b) => a.dueAt - b.dueAt); // 越快到点越靠前
    const today = upcoming.filter((i) => isToday(i.dueAt));
    const later = upcoming.filter((i) => !isToday(i.dueAt));
    const unscheduled = active
      .filter((i) => !i.dueAt)
      .sort((a, b) => b.createdAt - a.createdAt); // 新加的排前面
    const done = items
      .filter((i) => i.done)
      .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)); // 最近完成的排前面

    // 按「逾期 → 今天 → 之后 → 没设时间 → 已完成」的顺序拼 HTML
    const parts = [];
    if (overdue.length) parts.push(sectionHtml('已逾期', overdue, 'danger', now));
    if (today.length) parts.push(sectionHtml('今天', today, '', now));
    if (later.length) parts.push(sectionHtml('之后', later, '', now));
    if (unscheduled.length) parts.push(sectionHtml('没设时间', unscheduled, '', now));

    if (done.length) {
      parts.push(`<section class="sec">
        <button class="sec-toggle" data-act="toggleDone">已完成 ${done.length}<span class="chev${doneOpen ? ' up' : ''}">▾</span></button>
        ${doneOpen ? `<div class="cards done-wrap">${done.map((it) => cardHtml(it, now)).join('')}</div>` : ''}
      </section>`);
    }

    // 一条都没有时显示引导文案
    $('#list').innerHTML = parts.length
      ? parts.join('')
      : `<div class="empty">
          <div class="empty-ico">🗒️</div>
          <p>还没有内容。把要做的事、要关的 bug 写进上面，<br>顺手贴一张截图，设个时间就行。</p>
        </div>`;

    // 顶部副标题与浏览器标签标题
    const lateCount = overdue.length;
    $('#statLine').textContent = !active.length
      ? '先把要记的事丢进来，到点叫你。'
      : `${active.length} 项待办${lateCount ? ` · ${lateCount} 项已逾期` : ''}`;
    document.title = lateCount ? `(${lateCount}) 提醒箱` : '提醒箱 · 别忘了';
  }

  /* ============================================================
     6. 输入区
     ============================================================ */

  let pending = []; // 还没保存的图片（dataURL 数组）

  // 用户是否主动点了「不提醒」。
  // 没选时间默认是今天 16:40，只有这个标记为 true 时才真的不设提醒。
  let explicitNoDue = false;

  /** 绘制「待保存图片」缩略图。 */
  function renderPending() {
    const box = $('#pending');
    box.hidden = !pending.length;
    box.innerHTML = pending
      .map((src, i) => `<div class="p-img"><img src="${src}" alt=""><button data-rm="${i}" title="移除">✕</button></div>`)
      .join('');
  }

  /**
   * 压缩图片后再保存。
   * 手机截图动辄几 MB，直接塞进浏览器存储很快就会满；
   * 这里把最长边缩到 1400px 并转成 JPEG，通常能压到几百 KB。
   */
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file); // 给本地文件造一个临时地址供 <img> 读取
      const img = new Image();

      img.onload = () => {
        const MAX = 1400;
        const scale = Math.min(1, MAX / Math.max(img.width, img.height)); // 小图不放大
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;

        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; // 透明 PNG 转 JPEG 会变黑，先铺一层白底
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url); // 用完释放临时地址

        try {
          resolve(canvas.toDataURL('image/jpeg', 0.82)); // 0.82 是画质，兼顾清晰度和体积
        } catch (e) {
          reject(e);
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('图片读取失败'));
      };

      img.src = url;
    });
  }

  /** 把用户选择/粘贴/拖入的文件里挑出图片，压缩后放进 pending。 */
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

  /** 把时间戳写进时间输入框；传 null 表示清空。 */
  function setDue(ms) {
    $('#due').value = ms ? toInputValue(ms) : '';
  }

  /** 没选时间时的默认提醒时间：今天 16:40；如果今天已经过了，就顺延到明天 16:40。 */
  function defaultDueAt() {
    const d = new Date();
    d.setHours(16, 40, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  /** 处理快捷时间按钮。 */
  function applyPreset(kind) {
    // 除了「不提醒」，其它按钮都算明确选了时间，取消「不提醒」标记
    explicitNoDue = kind === 'clear';

    if (kind === 'm60') {
      setDue(Date.now() + 3600e3); // 1 小时后
    } else if (kind === 'today18') {
      const d = new Date();
      d.setHours(18, 0, 0, 0);
      if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); // 今天 18 点已过，就改成明天
      setDue(d.getTime());
    } else if (kind === 'tom9') {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      setDue(d.getTime());
    } else if (kind === 'clear') {
      setDue(null);
    }
  }

  /** 点「保存」：把输入区内容变成一条提醒。 */
  async function saveItem() {
    const text = $('#text').value.trim();
    const picked = fromInputValue($('#due').value);
    // 没选时间时默认今天 16:40；只有主动点过「不提醒」才保持无时间
    const dueAt = picked || (explicitNoDue ? null : defaultDueAt());

    if (!text && !pending.length) {
      $('#text').focus();
      toast('写点什么，或者贴一张图');
      return;
    }

    const it = {
      id: uid(),
      text,
      images: pending.slice(), // 复制一份，避免之后用户继续添加图片影响这条提醒
      dueAt,
      createdAt: Date.now(),
      done: false,
      doneAt: null,
      notifiedAt: null // 已经弹过窗的到期时间，避免重复弹
    };

    items.unshift(it); // 新提醒放最前面

    // 清空输入区
    pending = [];
    explicitNoDue = false;
    $('#text').value = '';
    $('#due').value = '';
    $('#text').style.height = '';
    renderPending();

    commit();
    await persist(it);

    // 第一次使用且还没授权系统通知时，给个提示（不影响页内弹窗）
    if (dueAt && 'Notification' in window && Notification.permission === 'default') {
      toast('保持这个页面开着就会提醒；点右上角可开启系统通知');
    }
    tick(); // 万一设置的是马上到点，立刻检查一次
  }

  /* ============================================================
     7. 交互：完成 / 删除 / 编辑 / 粘贴 / 拖拽
     ============================================================ */

  /** 勾选或取消勾选「完成」。 */
  function setDone(it, done) {
    it.done = done;
    it.doneAt = done ? Date.now() : null;
    persist(it);
    commit();
  }

  /** 删除一条提醒，并给 6 秒撤销机会。 */
  function removeItem(it) {
    const index = items.findIndex((x) => x.id === it.id);
    if (index < 0) return;

    items.splice(index, 1);
    backend.del(it.id); // 不 await：删除本地存储失败也不该卡住界面
    commit();

    toast('已删除', {
      label: '撤销',
      run: () => {
        items.splice(Math.min(index, items.length), 0, it); // 放回原来的位置
        persist(it);
        commit();
      }
    });
  }

  // 列表上的点击用「事件委托」：只在 #list 上监听一次，
  // 通过 data-act 判断点的是复选框/编辑/删除/图片，不必给每张卡片单独绑定。
  $('#list').addEventListener('click', (e) => {
    const hit = e.target.closest('[data-act]');
    if (!hit) return;

    const act = hit.dataset.act;

    // 「已完成」折叠按钮不属于某一条提醒，先单独处理
    if (act === 'toggleDone') {
      doneOpen = !doneOpen;
      render();
      return;
    }

    const host = hit.closest('.item');
    const it = host && items.find((x) => x.id === host.dataset.id);
    if (!it) return;

    if (act === 'zoom') {
      openZoom(it.images[Number(hit.dataset.i)]);
      return;
    }
    if (act === 'toggle') return; // 复选框交给下面的 change 事件处理
    if (act === 'edit') {
      openEdit(it);
      return;
    }
    if (act === 'del') removeItem(it);
  });

  // 复选框的勾选变化用 change 事件（click 里读不到最新的 checked 状态）
  $('#list').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'toggle') return;
    const host = e.target.closest('.item');
    const it = host && items.find((x) => x.id === host.dataset.id);
    if (it) setDone(it, e.target.checked);
  });

  // 快捷时间按钮
  $('#chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (btn) applyPreset(btn.dataset.preset);
  });

  // 移除待保存的图片
  $('#pending').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rm]');
    if (!btn) return;
    pending.splice(Number(btn.dataset.rm), 1);
    renderPending();
  });

  $('#save').addEventListener('click', saveItem);

  // 手动改过时间就取消「不提醒」标记，避免之后保存仍然被当成不提醒
  $('#due').addEventListener('input', () => {
    explicitNoDue = false;
  });

  // Ctrl+Enter（Mac 上是 Cmd+Enter）快速保存
  $('#text').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      saveItem();
    }
  });

  // 输入框高度随内容自动变高，最多 220px
  $('#text').addEventListener('input', (e) => {
    const t = e.target;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 220) + 'px';
  });

  // 选择图片文件
  $('#file').addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = ''; // 清空，方便再次选择同一个文件
  });

  // 粘贴截图：完成记录打开时贴给「记一笔」，否则贴给新建提醒
  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;

    if (!$('#logOv').hidden) {
      e.preventDefault();
      addLogFiles(files);
      return;
    }
    if (!$('#alertOv').hidden || !$('#editOv').hidden || !$('#zoomOv').hidden) return;

    e.preventDefault();
    addFiles(files);
  });

  // 拖拽图片到输入区
  const composer = $('#composer');

  ['dragenter', 'dragover'].forEach((ev) => composer.addEventListener(ev, (e) => {
    e.preventDefault();
    composer.classList.add('drag');
  }));

  ['dragleave', 'drop'].forEach((ev) => composer.addEventListener(ev, (e) => {
    e.preventDefault();
    // 拖过子元素时也会触发 dragleave，这里判断一下，避免高亮闪来闪去
    if (ev === 'dragleave' && composer.contains(e.relatedTarget)) return;
    composer.classList.remove('drag');
  }));

  composer.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  /* ============================================================
     8. 到点弹窗
     ------------------------------------------------------------
     每到一条提醒的时间，就把它放进 queue，逐条弹窗。
     notifiedAt 记录「这次到期时间已经弹过了」，防止 10 秒一次的检查重复弹。
     用户点「稍后提醒」会改 dueAt 并清空 notifiedAt，于是新时间到点会再弹一次。
     ============================================================ */

  let queue = [];          // 等待弹出的提醒
  let currentAlert = null; // 当前正在弹的那一条
  let alertOpen = false;   // 是否已有弹窗打开

  /** 检查有没有刚到点的提醒（定时器每 10 秒调用一次）。 */
  function tick() {
    const now = Date.now();
    const due = items.filter(
      (i) => !i.done && i.dueAt && i.dueAt <= now && !(i.notifiedAt && i.notifiedAt >= i.dueAt)
    );
    if (!due.length) return;

    due.forEach((i) => {
      i.notifiedAt = now;
      persist(i);
    });
    queue.push(...due);

    if (!alertOpen) nextAlert(); // 没有弹窗就立刻弹
    else render();               // 已有弹窗就只更新列表，等当前这条关掉再继续
  }

  /** 显示队列里的下一条；队列空了就关闭弹层。 */
  function nextAlert() {
    if (!queue.length) {
      alertOpen = false;
      currentAlert = null;
      $('#alertOv').hidden = true;
      render();
      return;
    }

    const it = queue.shift();
    currentAlert = it;
    alertOpen = true;

    $('#alertText').textContent = it.text || '（图片提醒）';
    $('#alertTime').textContent = it.dueAt ? absTime(it.dueAt) : '';
    $('#alertImgs').innerHTML = (it.images || []).map((src) => `<img src="${src}" alt="">`).join('');
    $('#alertOv').hidden = false;

    notifySystem(it); // 如果用户授权过，顺便发一条系统通知
    render();
  }

  // 弹窗里的「稍后提醒 / 知道了」按钮
  $('#alertOv').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-snooze]');
    if (!btn) return;

    const mins = Number(btn.dataset.snooze);
    const it = currentAlert;

    if (it && mins > 0) {
      it.dueAt = Date.now() + mins * 60000; // 推迟到 N 分钟后
      it.notifiedAt = null;                 // 新时间可以再次提醒
      persist(it);
      syncUp(); // 同步给本地服务，页面关了也能推企微
    }

    nextAlert();
  });

  /** 发送浏览器系统通知（需要用户授权）。失败不影响页内弹窗。 */
  function notifySystem(it) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification('⏰ ' + (it.text ? it.text.slice(0, 40) : '图片提醒'), {
        body: (it.dueAt ? absTime(it.dueAt) + ' · ' : '') + '提醒箱',
        tag: it.id // 同一条提醒只保留一个系统通知
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // 部分浏览器（如手机浏览器）不允许直接 new Notification，忽略即可
    }
  }

  /** 根据当前授权状态更新右上角按钮文字。 */
  function updateNotifyBtn() {
    const btn = $('#notifyBtn');
    if (!('Notification' in window)) {
      btn.hidden = true; // 浏览器完全不支持时干脆不显示
      return;
    }
    if (Notification.permission === 'granted') {
      btn.textContent = '🔔 通知已开启';
      btn.classList.add('on');
    } else {
      btn.textContent = '🔔 开启通知';
      btn.classList.remove('on');
    }
  }

  $('#notifyBtn').addEventListener('click', async () => {
    if (!('Notification' in window)) {
      toast('这个浏览器不支持系统通知，页面内仍会弹窗');
      return;
    }
    if (Notification.permission === 'granted') {
      toast('系统通知已开启');
      return;
    }

    const permission = await Notification.requestPermission();
    updateNotifyBtn();
    toast(
      permission === 'granted'
        ? '已开启：切到别的标签页也会提醒'
        : '未开启系统通知，页面内仍会弹窗提醒'
    );
  });

  /* ============================================================
     9. 编辑弹层 / 看大图
     ============================================================ */

  let editTarget = null; // 正在编辑的那条提醒（直接改这个对象）
  let editDraft = null;  // 编辑中的临时副本：文字、时间、图片

  function openEdit(it) {
    editTarget = it;
    editDraft = {
      text: it.text || '',
      dueAt: it.dueAt,
      images: [...(it.images || [])] // 复制数组，取消编辑时原数据不受影响
    };

    $('#editText').value = editDraft.text;
    $('#editDue').value = it.dueAt ? toInputValue(it.dueAt) : '';
    renderEditImgs();
    $('#editOv').hidden = false;

    // 光标放到文字末尾，方便直接修改
    $('#editText').focus();
    $('#editText').setSelectionRange(editDraft.text.length, editDraft.text.length);
  }

  /** 绘制编辑弹层里的图片缩略图。 */
  function renderEditImgs() {
    const images = editDraft?.images || [];
    const box = $('#editImgs');
    box.hidden = !images.length;
    box.innerHTML = images
      .map((src, i) => `<div class="ed-img"><img src="${src}" alt=""><button data-rm="${i}" title="移除">✕</button></div>`)
      .join('');
  }

  // 编辑弹层里移除图片
  $('#editImgs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rm]');
    if (!btn || !editDraft) return;
    editDraft.images.splice(Number(btn.dataset.rm), 1);
    renderEditImgs();
  });

  // 保存编辑
  $('#editSave').addEventListener('click', async () => {
    if (!editTarget) return;

    const text = $('#editText').value.trim();
    if (!text && !editDraft.images.length) {
      toast('内容不能为空');
      return;
    }

    editTarget.text = text;
    editTarget.images = editDraft.images;
    editTarget.dueAt = fromInputValue($('#editDue').value);

    // 时间改了，就允许在新时间重新提醒
    if (editTarget.dueAt !== editDraft.dueAt) editTarget.notifiedAt = null;

    await persist(editTarget);

    $('#editOv').hidden = true;
    editTarget = null;
    editDraft = null;
    commit();
  });

  $('#editCancel').addEventListener('click', () => {
    $('#editOv').hidden = true;
    editTarget = null;
    editDraft = null;
  });

  /** 打开看大图。 */
  function openZoom(src) {
    if (!src) return;
    $('#zoomImg').src = src;
    $('#zoomOv').hidden = false;
  }

  $('#zoomOv').addEventListener('click', () => {
    $('#zoomOv').hidden = true;
  });

  // Esc 键：优先关大图 → 关编辑 → 关提醒弹窗
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#zoomOv').hidden) { $('#zoomOv').hidden = true; return; }
    if (!$('#logOv').hidden) { $('#logOv').hidden = true; return; }
    if (!$('#editOv').hidden) { $('#editCancel').click(); return; }
    if (!$('#alertOv').hidden) nextAlert();
  });

  /* ============================================================
     9.5 工作记录 / 周总结（和提醒完全分开）
     ------------------------------------------------------------
     提醒 = 每天的工作杂事；工作记录 = 每周完成总结，两套数据互不混用。
     - 点右上角「完成记录」→「记一笔」，手动记录完成的事项；
     - 每条记录含内容、完成时间（默认现在，可改）、备注、是否提测、截图；
     - 按周查看，支持一键复制成周总结文本；
     - 记录存 IndexedDB 的 logs 表（localStorage 兜底），与提醒分表保存，
       并随 /api/sync 的 records 字段同步给本地服务，用于周二企微推送。
     ============================================================ */

  let logPending = []; // 记一笔时还没保存的截图（dataURL 数组）

  function renderLogPending() {
    const box = $('#logPending');
    box.hidden = !logPending.length;
    box.innerHTML = logPending
      .map((src, i) => `<div class="p-img"><img src="${src}" alt=""><button data-log-rm="${i}" title="移除">✕</button></div>`)
      .join('');
  }

  /** 复用提醒的图片压缩逻辑，把选择/粘贴的截图放进「记一笔」表单。 */
  async function addLogFiles(files) {
    const images = [...files].filter((f) => f.type && f.type.startsWith('image/'));
    for (const file of images) {
      try {
        logPending.push(await shrinkImage(file));
      } catch {
        toast('这张图片读不出来');
      }
    }
    renderLogPending();
  }

  /**
   * 「记一笔」：添加一条独立的工作记录。
   * 字段：内容、完成时间、备注、是否提测、截图；完成时间默认现在，
   * 也可以手动改成前几天，方便补记。
   */
  async function addLog() {
    const text = $('#logText').value.trim();
    if (!text && !logPending.length) {
      toast('写一句完成了什么，或者贴一张图');
      $('#logText').focus();
      return;
    }

    const log = {
      id: uid(),
      text,
      doneNote: $('#logNote').value.trim(),
      doneAt: fromInputValue($('#logTime').value) || Date.now(),
      tested: $('#logTested').checked,
      images: logPending.slice()
    };
    logs.push(log);
    await persistLog(log);

    // 清空表单，时间恢复成默认的「现在」
    $('#logText').value = '';
    $('#logNote').value = '';
    $('#logTested').checked = false;
    $('#logTime').value = toInputValue(Date.now());
    logPending = [];
    renderLogPending();

    renderLog();
    syncUp(); // 同步给本地服务，周二企微推送才能拿到
    toast('已记入周总结');
  }

  /** 删除一条工作记录（只删周总结里的记录，不影响提醒列表）。 */
  function deleteLog(id) {
    logs = logs.filter((log) => log.id !== id);
    Promise.resolve(backend.delLog(id)).catch(() => toast('删除工作记录失败'));
    renderLog();
    syncUp();
  }

  // ---------- 周范围计算：一周从周一开始，周日结束 ----------

  /** 取出 date 所在周的周一 00:00。 */
  function mondayOf(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (d.getDay() + 6) % 7); // getDay() 周日是 0，换算成「周一为一周开头」
    return d;
  }

  /**
   * 返回某一周的时间范围 [开始, 结束)。
   * offset = 0 表示本周，-1 表示上周（周二总结默认看上周）。
   */
  function weekRange(offset) {
    const start = mondayOf(new Date());
    start.setDate(start.getDate() + offset * 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return [start.getTime(), end.getTime()];
  }

  /** 本周/上周内的工作记录，按完成时间倒序。 */
  function recordsOfWeek(offset) {
    const [start, end] = weekRange(offset);
    return logs
      .filter((i) => i.doneAt >= start && i.doneAt < end)
      .sort((a, b) => b.doneAt - a.doneAt);
  }

  const dayLabel = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} 周${'日一二三四五六'[d.getDay()]}`;
  };

  /** 生成可直接粘贴进周报的纯文本总结（按完成时间正序）。 */
  function summaryText(offset) {
    const list = recordsOfWeek(offset).slice().reverse();
    const title = offset === 0 ? '本周完成：' : '上周完成：';
    if (!list.length) return title + '\n（暂无记录）';

    const lines = [title];
    list.forEach((it) => {
      lines.push(`- ${dayLabel(it.doneAt)}：${it.text || '图片记录'}${it.tested ? '【已提测】' : ''}${it.images && it.images.length ? `（含 ${it.images.length} 张图）` : ''}`);
      if (it.doneNote) lines.push(`  备注：${it.doneNote}`);
    });
    return lines.join('\n');
  }

  // ---------- 完成记录弹层 ----------

  let logWeekOffset = 0; // 0 本周，-1 上周

  function renderLog() {
    const list = recordsOfWeek(logWeekOffset);
    const [start, end] = weekRange(logWeekOffset);
    $('#logRange').textContent = `${dayLabel(start).slice(0, 5)} ~ ${dayLabel(end - 86400000).slice(0, 5)}`;

    // 切换「本周 / 上周」按钮的高亮
    $('#logWeek').querySelectorAll('.chip').forEach((chip) => {
      chip.classList.toggle('on', Number(chip.dataset.week) === logWeekOffset);
    });

    if (!list.length) {
      $('#logBody').innerHTML = '<p class="hint">这一周还没有工作记录。做完一件事，就在上面「记一笔」。</p>';
      return;
    }

    // 按天分组：同一天的多条记录放在一个小节里
    const days = [];
    list.forEach((it) => {
      const key = dayLabel(it.doneAt);
      let day = days.find((d) => d.key === key);
      if (!day) {
        day = { key, entries: [] };
        days.push(day);
      }
      day.entries.push(it);
    });

    $('#logBody').innerHTML = days.map((day) => `<section class="log-day">
      <h4>${day.key}</h4>
      ${day.entries.map((it) => `<div class="log-entry">
        <p class="log-text">${escapeHtml(it.text || '图片记录')}${it.tested ? ' <span class="badge ok">已提测</span>' : ''}</p>
        ${it.doneNote ? `<p class="note">备注：${escapeHtml(it.doneNote)}</p>` : ''}
        ${it.images && it.images.length ? `<div class="thumbs">${it.images.map((src, i) => `<img class="thumb" data-log-img="${it.id}" data-i="${i}" src="${src}" alt="工作记录截图">`).join('')}</div>` : ''}
        <div class="log-entry-foot">
          <span class="hint">${dayLabel(it.doneAt)} ${pad(new Date(it.doneAt).getHours())}:${pad(new Date(it.doneAt).getMinutes())}</span>
          <button class="ico del" data-log-del="${it.id}" title="删除这条记录">✕</button>
        </div>
      </div>`).join('')}
    </section>`).join('');
  }

  $('#logBtn').addEventListener('click', () => {
    $('#logTime').value = toInputValue(Date.now()); // 默认完成时间=现在，可手动改
    renderLog();
    $('#logOv').hidden = false;
  });
  $('#logClose').addEventListener('click', () => { $('#logOv').hidden = true; });
  $('#logAdd').addEventListener('click', addLog);

  // 内容框里 Ctrl/Cmd + Enter 直接记一笔
  $('#logText').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      addLog();
    }
  });

  // 删除单条工作记录 / 查看记录里的截图（事件委托）
  $('#logBody').addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-log-del]');
    if (delBtn) {
      deleteLog(delBtn.dataset.logDel);
      return;
    }
    const img = e.target.closest('[data-log-img]');
    if (img) {
      const log = logs.find((x) => x.id === img.dataset.logImg);
      if (log) openZoom((log.images || [])[Number(img.dataset.i)]);
    }
  });

  // 记一笔：选择图片、移除待保存图片
  $('#logFile').addEventListener('change', (e) => {
    addLogFiles(e.target.files);
    e.target.value = '';
  });
  $('#logPending').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-log-rm]');
    if (!btn) return;
    logPending.splice(Number(btn.dataset.logRm), 1);
    renderLogPending();
  });

  // 「本周 / 上周」切换
  $('#logWeek').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-week]');
    if (!chip) return;
    logWeekOffset = Number(chip.dataset.week);
    renderLog();
  });

  /** 复制周总结到剪贴板；权限被拒时退回 execCommand 方案。 */
  async function copySummary() {
    const text = summaryText(logWeekOffset);
    try {
      await navigator.clipboard.writeText(text);
      toast('周总结已复制，直接粘贴到周报里');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy'); // 老浏览器兜底
      ta.remove();
      toast(ok ? '周总结已复制' : '复制失败，请手动选择文本复制');
    }
  }
  $('#logCopy').addEventListener('click', copySummary);

  /* ============================================================
     10. 备份：导出 / 导入
     ============================================================ */

  $('#exportBtn').addEventListener('click', () => {
    const payload = { v: 1, exportedAt: Date.now(), items, logs }; // logs 是独立的工作记录
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '提醒箱备份-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000); // 下载开始后释放临时地址
  });

  $('#importBtn').addEventListener('click', () => $('#importFile').click());

  $('#importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;

    try {
      const data = JSON.parse(await file.text());

      // 工作记录单独合并：按 id 去重，两边都有时保留完成时间较新的
      if (Array.isArray(data.logs)) {
        for (const raw of data.logs) {
          if (!raw || !raw.id || !raw.doneAt) continue;
          const existing = logs.find((x) => x.id === raw.id);
          if (existing) {
            if (raw.doneAt > existing.doneAt) Object.assign(existing, raw);
          } else {
            logs.push(raw);
          }
          await persistLog(logs.find((x) => x.id === raw.id));
        }
      }

      // 兼容两种格式：直接是数组，或者 { items: [...] }
      const list = Array.isArray(data) ? data : data.items;
      if (!Array.isArray(list)) throw new Error('格式不对');

      let added = 0;
      for (const raw of list) {
        if (!raw || !raw.id) continue;

        const existing = items.find((x) => x.id === raw.id);
        if (existing) {
          // 两边都有同一条：谁更新就用谁
          if ((raw.createdAt || 0) > (existing.createdAt || 0)) Object.assign(existing, raw);
        } else {
          items.push(raw);
          added++;
        }

        await persist(items.find((x) => x.id === raw.id));
      }

      commit();
      tick();
      toast(`导入完成，新增 ${added} 条`);
    } catch {
      toast('这个备份文件读不出来');
    }
  });

  /* ============================================================
     11. 底部提示条（Toast）
     ============================================================ */

  let toastTimer = null;

  /**
   * 显示一条底部提示。
   * @param {string} msg 提示文字
   * @param {{label: string, run: Function}} [action] 可选的操作按钮（如「撤销」）
   */
  function toast(msg, action) {
    const el = $('#toast');
    el.innerHTML =
      `<span>${escapeHtml(msg)}</span>` +
      (action ? `<button type="button">${escapeHtml(action.label)}</button>` : '');
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show')); // 下一帧再加类，触发淡入动画

    clearTimeout(toastTimer);

    const close = () => {
      el.classList.remove('show');
      toastTimer = setTimeout(() => { el.hidden = true; }, 220);
    };

    if (action) el.querySelector('button').onclick = () => { action.run(); close(); };

    // 带操作按钮的提示停留更久，给用户时间点「撤销」
    toastTimer = setTimeout(close, action ? 6000 : 3200);
  }

  /* ============================================================
     12. 启动
     ============================================================ */

  (async function boot() {
    // 打开存储：优先 IndexedDB，失败（隐私模式等）退回 localStorage
    try {
      backend = await openDB();
    } catch {
      backend = localStore();
    }

    // 读出历史数据
    try {
      items = (await backend.all()) || [];
    } catch {
      items = [];
    }

    // 工作记录和提醒分开加载；带图片的记录也放在 IndexedDB 的 logs 表里
    try {
      logs = (await backend.allLogs()) || [];
    } catch {
      logs = [];
    }

    // 兼容旧版本：纯文字工作记录最早存在 localStorage，首次打开时迁移到 IndexedDB。
    // localStorage 兜底模式下本来就用这个键，不能再迁移/清空。
    if (backend.kind === 'idb') {
      try {
        const legacy = JSON.parse(localStorage.getItem(LOG_LS_KEY) || '[]');
        if (Array.isArray(legacy) && legacy.length) {
          const known = new Set(logs.map((log) => log.id));
          for (const log of legacy) {
            if (log && log.id && !known.has(log.id)) {
              logs.push(log);
              await persistLog(log);
            }
          }
          localStorage.removeItem(LOG_LS_KEY);
        }
      } catch {
        // 旧数据格式异常时不影响页面启动
      }
    }

    updateNotifyBtn();
    render();
    tick();
    syncUp();
    checkBridge();

    // 定时任务：
    setInterval(tick, 10000);   // 每 10 秒检查一次有没有到点
    setInterval(syncUp, 300000); // 每 5 分钟补一次同步，防止某次请求失败
    setInterval(() => {
      // 没有弹层打开时，每 30 秒刷新一次相对时间（「还有 5 分钟」会变）
      if ($('#alertOv').hidden && $('#editOv').hidden) render();
    }, 30000);

    // 页面从后台切回前台时，立刻刷新并检查（手机浏览器常用）
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        render();
        tick();
      }
    });

    window.addEventListener('focus', tick);
  })();
})();
