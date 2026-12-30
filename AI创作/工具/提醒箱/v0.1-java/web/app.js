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
 *  10. 备份导入导出
 *  11. 底部提示条
 *  12. 启动
 *
 * 数据流：用户操作 → 修改 items 数组 → persist() 存本机 → commit() 重绘并同步给本地服务
 */
(() => {
  'use strict'; // 严格模式：一些容易写错的语法会直接报错，便于发现问题

  /* ============================================================
     1. 通用小工具（来自 common.js）
     ============================================================ */

  const {
    $, pad, escapeHtml, uid, createStore, shrinkImage, openZoom, toast,
    toInputValue, fromInputValue
  } = window.RB;

  /* ============================================================
     2. 存储
     ------------------------------------------------------------
     浏览器里的数据存在两个地方：
     - IndexedDB：容量大，适合存截图（dataURL 字符串很长）——首选；
     - localStorage：几乎所有浏览器都有，但容量只有几 MB——兜底。

     具体实现由 common.js 的 createStore 统一处理，
     页面只关心 backend.all() / backend.put() / backend.del()。
     ============================================================ */

  let backend = null;                  // 实际使用的存储对象（启动时赋值）
  let items = [];                      // 内存中的全部提醒，页面显示都以它为准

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

    fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: payload })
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

  // 粘贴截图：有弹层打开时忽略，否则贴给新建提醒
  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;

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

  // Esc 键：优先关大图 → 关编辑 → 关提醒弹窗
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#zoomOv').hidden) { $('#zoomOv').hidden = true; return; }
    if (!$('#editOv').hidden) { $('#editCancel').click(); return; }
    if (!$('#alertOv').hidden) nextAlert();
  });

  /* ============================================================
     10. 备份：导出 / 导入
     ============================================================ */

  $('#exportBtn').addEventListener('click', () => {
    const payload = { v: 1, exportedAt: Date.now(), items };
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

      // 旧版备份里的 logs 是「完成记录」，转成已提测的周任务，
      // 这样换浏览器 / 换电脑导入时，周任务也不会丢。
      let taskAdded = 0;
      const legacyLogs = Array.isArray(data.logs)
        ? data.logs
        : (Array.isArray(data.records) ? data.records : []);
      if (legacyLogs.length) {
        try {
          const taskStore = await createStore({
            dbName: 'reminder-box-tasks',
            dbVersion: 1,
            storeName: 'tasks',
            localStorageKey: 'reminder-box:tasks'
          });
          const known = new Set(((await taskStore.all()) || []).map((t) => t && t.id));
          for (const log of legacyLogs) {
            if (!log || !log.id) continue;
            const id = String(log.id);
            if (known.has(id)) continue;
            const at = Number(log.doneAt) || Date.now();
            await taskStore.put({
              id,
              text: typeof log.text === 'string' ? log.text : '',
              note: typeof log.doneNote === 'string' ? log.doneNote : '',
              images: Array.isArray(log.images) ? log.images : [],
              status: 'tested',
              createdAt: at,
              updatedAt: at,
              testedAt: at,
              archivedAt: null,
              feedbacks: [],
              linkedTaskIds: [],
              pointsTotal: null,
              pointsAllocated: 0
            });
            known.add(id);
            taskAdded++;
          }
        } catch {
          // 周任务库打不开时不影响提醒导入
        }
      }

      commit();
      tick();
      toast(taskAdded
        ? `导入完成，新增 ${added} 条提醒 · ${taskAdded} 条周任务`
        : `导入完成，新增 ${added} 条`);
    } catch {
      toast('这个备份文件读不出来');
    }
  });

  /* ============================================================
     11. 底部提示条（Toast）
     ============================================================ */

  /* ============================================================
     11. 底部提示条（Toast，来自 common.js）
     ============================================================ */

  /* ============================================================
     12. 启动
     ============================================================ */

  (async function boot() {
    // 打开存储：IndexedDB 优先，打不开时 common.js 自动退回 localStorage
    backend = await createStore({
      dbName: 'reminder-box',
      dbVersion: 2,
      storeName: 'items',
      localStorageKey: 'reminder-box:items'
    });

    // 读出历史数据
    try {
      items = (await backend.all()) || [];
    } catch {
      items = [];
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
