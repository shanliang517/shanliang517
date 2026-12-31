/**
 * 提醒箱前端公共层
 * ============================================================
 * 两个页面都会先加载这个文件，再加载各自的 app.js / tasks.js。
 * 这里只放与页面无关的能力：
 *
 *   1. 小工具：取元素、补零、转义、生成 id
 *   2. 本机存储：IndexedDB 优先，localStorage 兜底
 *   3. 图片压缩与看大图
 *   4. 底部提示条（Toast）
 *   5. 时间输入框格式转换
 *
 * 统一挂到 window.RB，页面里按需解构使用。
 */
window.RB = (() => {
  'use strict';

  /* ============================================================
     1. 小工具
     ============================================================ */

  const $ = (selector) => document.querySelector(selector);

  const pad = (n) => String(n).padStart(2, '0');

  // 用户输入拼进 innerHTML 之前必须转义，避免 XSS
  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /* ============================================================
     2. 本机存储
     ------------------------------------------------------------
     IndexedDB 容量大，适合存截图（dataURL 很长），优先使用；
     隐私模式等打不开数据库时，退回 localStorage。
     两个页面只是库名、表名和键名不同，逻辑完全一致。
     ============================================================ */

  function openIdb(options) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error) => {
        if (!settled) {
          settled = true;
          reject(error || new Error('idb'));
        }
      };

      let request;
      try {
        request = indexedDB.open(options.dbName, options.dbVersion || 1);
      } catch (error) {
        return fail(error);
      }

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(options.storeName)) {
          db.createObjectStore(options.storeName, { keyPath: options.keyPath || 'id' });
        }
      };

      request.onsuccess = () => {
        if (settled) return;
        settled = true;
        const db = request.result;

        const run = (mode, fn) => new Promise((res, rej) => {
          const transaction = db.transaction(options.storeName, mode);
          const result = fn(transaction.objectStore(options.storeName));
          transaction.oncomplete = () => res(result ? result.result : undefined);
          transaction.onerror = () => rej(transaction.error);
          transaction.onabort = () => rej(transaction.error);
        });

        resolve({
          kind: 'idb',
          all: () => run('readonly', (store) => store.getAll()),
          put: (record) => run('readwrite', (store) => store.put(record)),
          del: (id) => run('readwrite', (store) => store.delete(id)),
          saveAll: (list) => run('readwrite', (store) => {
            store.clear();
            list.forEach((record) => store.put(record));
          })
        });
      };

      request.onerror = () => fail(request.error);
      request.onblocked = () => fail(new Error('blocked'));
      // 隐私模式可能一直不回调，1.5 秒后认定失败，退回 localStorage
      setTimeout(() => fail(new Error('timeout')), 1500);
    });
  }

  function localStore(key) {
    const read = () => {
      try {
        const list = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    };

    const write = (list) => {
      try {
        localStorage.setItem(key, JSON.stringify(list));
      } catch {
        toast('本机存储空间不够了，先精简一些图片');
      }
    };

    return {
      kind: 'local',
      all: async () => read(),
      put: async (record) => {
        const list = read();
        const index = list.findIndex((x) => x.id === record.id);
        if (index >= 0) list[index] = record;
        else list.push(record);
        write(list);
      },
      del: async (id) => write(read().filter((x) => x.id !== id)),
      saveAll: async (list) => write(list)
    };
  }

  /** 打开本机存储；IndexedDB 失败时自动退回 localStorage，不抛错。 */
  async function createStore(options) {
    try {
      return await openIdb(options);
    } catch {
      return localStore(options.localStorageKey);
    }
  }

  /* ============================================================
     3. 图片压缩与看大图
     ============================================================ */

  /** 最长边缩到 1400px 并转成 JPEG，避免截图撑爆浏览器存储。 */
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();

      img.onload = () => {
        const MAX = 1400;
        const scale = Math.min(1, MAX / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;

        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; // 透明 PNG 转 JPEG 前先铺白底
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);

        try {
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        } catch (error) {
          reject(error);
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('图片读取失败'));
      };

      img.src = url;
    });
  }

  function openZoom(src) {
    if (!src) return;
    const overlay = $('#zoomOv');
    const image = $('#zoomImg');
    if (!overlay || !image) return;
    image.src = src;
    overlay.hidden = false;
  }

  const zoomOverlay = $('#zoomOv');
  if (zoomOverlay) {
    zoomOverlay.addEventListener('click', () => {
      zoomOverlay.hidden = true;
    });
  }

  /* ============================================================
     4. 底部提示条
     ============================================================ */

  let toastTimer = null;

  /**
   * 显示一条底部提示。
   * @param {string} message 提示文字
   * @param {{label: string, run: Function}} [action] 可选操作按钮（如「撤销」）
   */
  function toast(message, action) {
    const element = $('#toast');
    if (!element) return;

    element.innerHTML =
      `<span>${escapeHtml(message)}</span>` +
      (action ? `<button type="button">${escapeHtml(action.label)}</button>` : '');
    element.hidden = false;
    requestAnimationFrame(() => element.classList.add('show'));

    clearTimeout(toastTimer);

    const close = () => {
      element.classList.remove('show');
      toastTimer = setTimeout(() => { element.hidden = true; }, 220);
    };

    if (action) element.querySelector('button').onclick = () => { action.run(); close(); };

    // 带操作按钮的提示停留更久，给用户时间点「撤销」
    toastTimer = setTimeout(close, action ? 6000 : 3200);
  }

  /* ============================================================
     5. 时间输入框转换
     ============================================================ */

  /** 时间戳 → <input type="datetime-local"> 需要的本地时间字符串。 */
  const toInputValue = (ms) => {
    const d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };

  /** <input type="datetime-local"> 的值 → 时间戳；空值返回 null。 */
  const fromInputValue = (value) => (value ? new Date(value).getTime() : null);

  /* ============================================================
     6. 外观：地表世界（亮版）/ 地下世界（暗版）
     ------------------------------------------------------------
     - 主题只改 html[data-theme]，颜色由 theme.css 的变量切换；
     - 选择保存在 localStorage，两个页面共用；
     - 页面 <head> 里还有一段内联脚本提前应用主题，避免刷新时闪白。
     ============================================================ */

  const THEME_KEY = 'reminder-box:theme';

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('[data-theme-btn]').forEach((button) => {
      button.classList.toggle('on', button.dataset.themeBtn === theme);
    });
  }

  function initTheme() {
    let theme = 'surface';
    try {
      theme = localStorage.getItem(THEME_KEY) === 'underground' ? 'underground' : 'surface';
    } catch {
      // 隐私模式读不到 localStorage 时使用默认的地表主题
    }
    applyTheme(theme);

    document.querySelectorAll('[data-theme-btn]').forEach((button) => {
      button.addEventListener('click', () => {
        const next = button.dataset.themeBtn === 'underground' ? 'underground' : 'surface';
        applyTheme(next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch {
          // 存不了就只在当前页面生效
        }
      });
    });
  }

  /* ============================================================
     6. 两侧装饰：泰拉瑞亚风格的像素精灵
     ------------------------------------------------------------
     用字符画描述 14×16 左右的小图标，启动时画到 canvas 上。
     比手写 SVG 好改，也能保证像素边缘干净。
     ============================================================ */

  const SPRITE_COLORS = {
    k: '#171009', w: '#a9713c', W: '#7a4a22',
    l: '#8cf072', g: '#4ec24f', G: '#2c7f39',
    y: '#ffd76a', Y: '#f0b432', b: '#a8731f',
    c: '#f6ead0', C: '#cbb894',
    r: '#e0553c', R: '#a3301f',
    s: '#9aa0a6', S: '#5f666d',
    p: '#a97be0', P: '#6b4a9c'
  };

  const SPRITES = {
    tree: [
      '................',
      '......kkkk......',
      '....kkggggkk....',
      '...kgglllgggk...',
      '..kggllllggggk..',
      '..kggggggggggk..',
      '.kgggggggggggGk.',
      '.kggGgggggggGGk.',
      '.kgGGggggggGGGk.',
      '..kkgggggggGGk..',
      '....kkkkwwkk....',
      '.......kwwk.....',
      '.......kwwk.....',
      '.....k.kwwk.k...',
      '....kgkkwwkkggk.',
      '....kgGkwwkkgGk.',
      '.....kk.kwk.kk..',
      '........kkk.....'
    ],
    chest: [
      '...kkkkkkkkkk...',
      '..kyyyyyyyyyyk..',
      '..kYYYYYYYYYYk..',
      '..kYwwwwwwwwYk..',
      '..kYwwwwwwwwYk..',
      '..kYyyybbyyyYk..',
      '..kYwwwwwwwwYk..',
      '..kYwwwwwwwwYk..',
      '..kwwwwwwwwwwk..',
      '..kwwwwwwwwwwk..',
      '..kkkkkkkkkkkk..'
    ],
    banner: [
      '.kyyyyk.',
      '.kwwwwk.',
      '.kwrrwk.',
      '.kwrRwk.',
      '.kwrRwk.',
      '.kwwrwk.',
      '.kwwrwk.',
      '.kwwwwk.',
      '.kwwwwk.',
      '.kwwwwk.',
      '.kkwwkk.',
      '..kwwk..',
      '..kwwk..',
      '...kk...'
    ],
    potion: [
      '..kkkk..',
      '..kwwk..',
      '..kwwk..',
      '.kkggkk.',
      '.kggggk.',
      'kgllgggk',
      'kglggggk',
      'kgggggGk',
      '.kgggGk.',
      '..kkkk..'
    ],
    lantern: [
      '...kk...',
      '..kyyk..',
      '.kyyyyk.',
      '.kYbbYk.',
      '.kyyyyk.',
      '.kyyyyk.',
      '.kyyyyk.',
      '.kYbbYk.',
      '.kkkkkk.'
    ],
    book: [
      '.kkkkkkkk.',
      '.kppppppk.',
      '.kpccccpk.',
      '.kpcCCcpk.',
      '.kpccccpk.',
      '.kpcCCcpk.',
      '.kppppppk.',
      '.kkkkkkkk.'
    ],
    star: [
      '...k...',
      '..kyk..',
      '.kyYyk.',
      'kyYYYyk',
      '.kyYyk.',
      '..kyk..',
      '...k...'
    ],
    mushroom: [
      '...kkkkk...',
      '..krrrrrk..',
      '.krrrccrrk.',
      '.krrccccrk.',
      '.krrrccrrk.',
      '..kkrrrkk..',
      '....kwwk...',
      '....kwwk...',
      '....kkkk...'
    ],
    hourglass: [
      'kkkkkkkkk',
      '.kwwwwwk.',
      '.kgwwwgk.',
      '..kgggk..',
      '...kgk...',
      '...kgk...',
      '..kgggk..',
      '.kgwwwgk.',
      '.kwwwwwk.',
      'kkkkkkkkk'
    ],
    bell: [
      '...kkkk...',
      '..kyyyyk..',
      '.kyyyyyyk.',
      '.kyyyyyyk.',
      '.kyyyyyyk.',
      '.kyyyyyyk.',
      'kyyyyyyyyk',
      'kkkkkkkkkk',
      '....kYk...',
      '....kkk...'
    ],
    moon: [
      '...kkkk...',
      '..kyyyyk..',
      '.kyyk.kkk.',
      '.kyk......',
      'kyyk......',
      'kyk.......',
      'kyk.......',
      '.kyk......',
      '..kkk.....'
    ],
    scroll: [
      '.kkkkkkkk.',
      '.kcccccck.',
      '.kcbbbbck.',
      '.kcccccck.',
      '.kcbbbbck.',
      '.kcccccck.',
      '.kcbbbbck.',
      '.kcccccck.',
      '.kkkkkkkk.'
    ]
  };

  // 每个像素画成 4×4 的方块，再交给 CSS 缩放到实际尺寸
  const paintSprites = () => {
    const scale = 4;
    document.querySelectorAll('.deco canvas[data-spr]').forEach((canvas) => {
      const rows = SPRITES[canvas.dataset.spr];
      if (!rows) return;
      const width = Math.max(...rows.map((row) => row.length));
      canvas.width = width * scale;
      canvas.height = rows.length * scale;
      const ctx = canvas.getContext('2d');
      rows.forEach((row, y) => {
        for (let x = 0; x < row.length; x += 1) {
          const color = SPRITE_COLORS[row[x]];
          if (!color) continue;
          ctx.fillStyle = color;
          ctx.fillRect(x * scale, y * scale, scale, scale);
        }
      });
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paintSprites, { once: true });
  } else {
    paintSprites();
  }

  initTheme();

  return {
    $,
    pad,
    escapeHtml,
    uid,
    createStore,
    shrinkImage,
    openZoom,
    toast,
    toInputValue,
    fromInputValue
  };
})();
