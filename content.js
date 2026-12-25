/**
 * 抖音罗盘助手（网页插件）内容脚本。
 *
 * 跑在页面隔离世界：能读写 DOM、能发同源请求（带页面自己的登录 Cookie），
 * 但碰不到页面自己的 XMLHttpRequest / fetch —— 那部分靠 pageHook 注入到
 * 页面主世界去做，响应通过 window.postMessage 交回来。
 *
 * 界面完全复刻「抖音罗盘工具」：
 *   - 页面右侧红色圆钮 → 打开「视频复制列表」弹窗
 *   - 弹窗里 全选 / 已加载 N 条 / 共 M 条 / 加载全部 / 复制选中 / 时间范围
 *   - 点榜单里的封面 → 用系统浏览器打开 https://www.douyin.com/video/<id>
 *
 * 接口响应接不到（CSP 拦注入、注入晚于首次请求）时，退回读页面表格，
 * 列表仍然能看，但没有 video_ref，复制链接不可用，界面会如实提示。
 */

'use strict';

(function () {
  const host = window.__zcodePluginHost;
  if (!host) return;

  const SOURCE = 'douyincompass-page';
  const ENTITY_URL = '/compass_api/shop/common/market/entity_by_ref';
  const VIDEO_BASE = 'https://www.douyin.com/video/';
  const RESOLVE_CONCURRENCY = 4;
  const ENTITY_TIMEOUT_MS = 15000;
  const MAX_PAGES = 200;
  const PAGE_TIMEOUT_MS = 30000;
  const HOOK_WAIT_MS = 3000;
  const FAB_ID = 'dc-fab';
  const MODAL_ID = 'dc-modal';
  const RANGES = [
    { value: 'all', label: '全部时间' },
    { value: 'today', label: '今天' },
    { value: '7d', label: '近 7 天' },
    { value: '30d', label: '近 30 天' }
  ];

  const state = {
    injected: false,
    hooked: false,
    domMode: false,
    responseSeq: 0,
    lists: [],
    activeListKey: '',
    indexItems: [],   // 全量（不按时间筛），用于封面索引与「已加载 N 条」
    viewItems: [],    // 当前时间范围下展示/复制的那部分
    groups: [],       // 当前范围内的分类统计（店铺/商品/作者）
    group: 'all',     // 当前选中的分类；all 表示全部（仍然按分类成组展示）
    range: 'all',
    selected: new Set(),
    ids: Object.create(null),
    blocked: Object.create(null),
    pending: Object.create(null),
    queue: Promise.resolve(),
    modal: null,
    busy: false,
    pagerTotal: 0,
    captureCount: 0
  };

  // ---------------- 小工具 ----------------

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function videoUrl(id) {
    const value = String(id === null || id === undefined ? '' : id).trim();
    return /^\d+$/.test(value) ? VIDEO_BASE + value : '';
  }

  function fmtNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '';
    if (value >= 100000000) return (value / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (value >= 10000) return (value / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(Math.round(value));
  }

  async function invoke(name, payload) {
    try {
      return await host.invoke(name, payload);
    } catch (err) {
      host.warn(`调用 ${name} 失败: ${(err && err.message) || err}`);
      return null;
    }
  }

  function toast(message, duration) {
    if (!document.body) return;
    const nodes = document.querySelectorAll('.dc-toast');
    const el = document.createElement('div');
    el.className = 'dc-toast';
    el.textContent = message;
    el.style.top = `${20 + nodes.length * 52}px`;
    document.body.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, duration || 3200);
  }

  // ---------------- 主世界钩子 ----------------

  /**
   * 这个函数会被 toString() 之后塞进 <script>，在页面主世界执行，
   * 因此不能引用外部变量（闭包在这里不成立）。
   */
  function pageHook() {
    if (window.__douyinCompassHook) return;
    window.__douyinCompassHook = true;

    var SOURCE = 'douyincompass-page';
    var MAX_BODY = 8 * 1024 * 1024;

    function isTarget(url) {
      return /\/compass_api\//.test(String(url || ''));
    }

    function absolute(url) {
      try {
        return new URL(String(url || ''), location.href).href;
      } catch (e) {
        return String(url || '');
      }
    }

    function emit(message) {
      try {
        message.source = SOURCE;
        window.postMessage(message, '*');
      } catch (e) {
        // 页面正在卸载
      }
    }

    function sendRank(url, text, requestBody) {
      if (!text || typeof text !== 'string' || text.length > MAX_BODY) return;
      emit({
        type: 'rank',
        url: absolute(url),
        body: text,
        requestBody: typeof requestBody === 'string' ? requestBody.slice(0, 4096) : '',
        pageUrl: location.href
      });
    }

    try {
      var XHR = XMLHttpRequest.prototype;
      var rawOpen = XHR.open;
      var rawSend = XHR.send;
      XHR.open = function (method, url) {
        try { this.__dcUrl = String(url || ''); } catch (e) { /* ignore */ }
        return rawOpen.apply(this, arguments);
      };
      XHR.send = function (body) {
        try {
          var url = this.__dcUrl;
          if (url && isTarget(url)) {
            var xhr = this;
            xhr.addEventListener('load', function () {
              try {
                if (xhr.responseType && xhr.responseType !== 'text' && xhr.responseType !== 'json') return;
                var text = xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseText;
                sendRank(url, text, typeof body === 'string' ? body : '');
              } catch (e) { /* 响应读不出来就跳过 */ }
            }, true);
          }
        } catch (e) { /* ignore */ }
        return rawSend.apply(this, arguments);
      };
    } catch (e) { /* 页面禁用 XHR 原型时忽略 */ }

    try {
      var rawFetch = window.fetch;
      if (typeof rawFetch === 'function') {
        window.fetch = function (input, init) {
          var promise = rawFetch.apply(this, arguments);
          try {
            var url = typeof input === 'string' ? input : (input && input.url) || '';
            if (url && isTarget(url)) {
              var body = init && typeof init.body === 'string' ? init.body : '';
              promise.then(function (response) {
                try {
                  var copy = response.clone();
                  copy.text().then(function (text) {
                    sendRank(url, text, body);
                  }).catch(function () { /* 复制失败就跳过 */ });
                } catch (e) { /* ignore */ }
              }).catch(function () { /* 页面自己的错误 */ });
            }
          } catch (e) { /* ignore */ }
          return promise;
        };
      }
    } catch (e) { /* ignore */ }

    emit({ type: 'ready', href: location.href });
  }

  function injectHook() {
    if (state.hooked) return;
    state.hooked = true;
    try {
      const script = document.createElement('script');
      script.textContent = `(${pageHook.toString()})();`;
      script.dataset.dcHook = '1';
      (document.head || document.documentElement).appendChild(script);
      script.remove();
    } catch (err) {
      host.warn('主世界钩子注入失败: ' + ((err && err.message) || err));
    }
  }

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || typeof data !== 'object' || data.source !== SOURCE) return;
    if (data.type === 'ready') {
      state.injected = true;
      state.domMode = false;
      return;
    }
    if (data.type === 'rank') {
      enqueueIngest(data);
    }
  });

  function enqueueIngest(payload) {
    state.responseSeq += 1;
    state.queue = state.queue
      .then(() => ingest(payload))
      .catch((err) => host.warn('处理榜单响应失败: ' + ((err && err.message) || err)));
  }

  async function ingest(payload) {
    const res = await invoke('rank.ingest', {
      url: String(payload.url || ''),
      body: typeof payload.body === 'string' ? payload.body : '',
      requestBody: String(payload.requestBody || ''),
      pageUrl: String(payload.pageUrl || '')
    });
    if (!res || !res.ok) return;
    state.lists = Array.isArray(res.lists) ? res.lists : [];
    if (res.list && res.list.key) {
      state.activeListKey = res.list.key;
      state.captureCount = res.list.count || 0;
    }
    await reloadIndex();
    if (state.modal) await reloadView();
    refreshFab();
  }

  // ---------------- 数据加载 ----------------

  async function reloadIndex() {
    if (!state.activeListKey) {
      state.indexItems = [];
      return;
    }
    const res = await invoke('list.items', { key: state.activeListKey, range: 'all' });
    if (res && res.ok) state.indexItems = res.items || [];
    rebuildCoverIndex();
  }

  async function reloadView() {
    if (!state.activeListKey) {
      state.viewItems = [];
      state.groups = [];
      return;
    }
    const res = await invoke('list.items', { key: state.activeListKey, range: state.range });
    if (!res || !res.ok) {
      state.viewItems = [];
      state.groups = [];
      return;
    }
    state.viewItems = res.items || [];
    state.groups = Array.isArray(res.groups) ? res.groups : [];
    // 分类没了（切了页面/换了范围）就回到「全部」
    if (state.group !== 'all' && !state.groups.some((g) => g.label === state.group)) {
      state.group = 'all';
    }
    state.viewMeta = {
      name: res.name,
      total: res.total,
      shown: res.shown,
      dated: res.dated,
      undated: res.undated
    };
    // 打开/切换范围后默认全选，和原程序「加载完自动全选」一致
    state.selected = new Set(state.viewItems.map((item) => item.key));
    refreshGroupSelect();
  }

  // ---------------- 分类（店铺 / 商品 / 作者） ----------------

  function groupLabel(item) {
    return (item && (item.group || item.shop || item.author)) || '未分类';
  }

  function rankNum(item) {
    const n = item && (typeof item.rank === 'number' ? item.rank : Number(item.rank));
    return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
  }

  /**
   * 当前分类下要展示的记录。
   * 选「全部分类」时也按分类聚在一起（分类之间按组内最好排名，分类内按排名），
   * 免得不同店铺的视频混成一锅。
   */
  function displayedItems() {
    const items = state.viewItems.slice();
    if (state.group !== 'all') {
      return items.filter((item) => groupLabel(item) === state.group);
    }
    const bestRank = new Map();
    for (const item of items) {
      const label = groupLabel(item);
      const rank = rankNum(item);
      const current = bestRank.get(label);
      if (current === undefined || rank < current) bestRank.set(label, rank);
    }
    return items
      .map((item, index) => ({ item, index }))
      .sort((a, b) => {
        const la = groupLabel(a.item);
        const lb = groupLabel(b.item);
        if (la !== lb) {
          const ra = bestRank.get(la);
          const rb = bestRank.get(lb);
          if (ra !== rb) return ra - rb;
          return la.localeCompare(lb, 'zh-Hans-CN');
        }
        return rankNum(a.item) - rankNum(b.item) || a.index - b.index;
      })
      .map((entry) => entry.item);
  }

  function refreshGroupSelect(node) {
    const select = node || (state.modal && state.modal.querySelector('.dc-select-group'));
    if (!select) return;
    const groups = state.groups || [];
    const total = state.viewItems.length;
    select.textContent = '';
    const all = document.createElement('option');
    all.value = 'all';
    all.textContent = `全部分类（${total}）`;
    select.appendChild(all);
    for (const group of groups) {
      const option = document.createElement('option');
      option.value = group.label;
      option.textContent = `${group.label}（${group.count}）`;
      select.appendChild(option);
    }
    select.value = state.group;
    // 只有一个分类时没什么可分的，隐藏下拉框
    select.style.display = groups.length > 1 ? '' : 'none';
  }

  // ---------------- 封面索引与点击跳转 ----------------

  let coverIndex = new Map();

  function rebuildCoverIndex() {
    coverIndex = new Map();
    for (const item of state.indexItems) {
      const url = String(item.cover || '');
      if (!url) continue;
      if (!coverIndex.has(url)) coverIndex.set(url, item);
      const bare = url.split('?')[0];
      if (bare && !coverIndex.has(bare)) coverIndex.set(bare, item);
    }
  }

  function findItemByCover(src) {
    const value = String(src || '');
    if (!value) return null;
    return coverIndex.get(value) || coverIndex.get(value.split('?')[0]) || null;
  }

  async function openItemVideo(item, options) {
    if (!item) return false;
    let url = videoUrl(item.videoId);
    if (!url && item.videoRef) {
      const quiet = !(options && options.loud);
      const id = await resolveRef(item.videoRef);
      if (id) {
        item.videoId = id;
        url = videoUrl(id);
      }
      if (!url && !quiet) toast('视频 ID 解析失败，请稍后重试');
    }
    if (!url) return false;
    const res = await invoke('open.external', { url });
    if (!res || !res.ok) {
      toast((res && res.error) || '打开系统浏览器失败');
      return false;
    }
    return true;
  }

  function onDocumentClick(event) {
    try {
      if (event.target && event.target.closest && event.target.closest('[data-dc-ui]')) return;
      const target = event.target;
      if (!target) return;
      let img = null;
      if (target.tagName === 'IMG') img = target;
      else if (target.closest) img = target.closest('img');
      if (!img && target.querySelector) img = target.querySelector('img');
      if (!img) return;
      const src = img.currentSrc || img.src || '';
      if (!/^https?:\/\//i.test(src)) return;
      const item = findItemByCover(src);
      if (!item) return;
      if (!item.videoId && !item.videoRef) return;
      // 命中榜单里的封面：拦下页面自己的跳转，改开抖音视频
      event.preventDefault();
      event.stopPropagation();
      openItemVideo(item, { loud: true }).catch(() => {});
    } catch (err) {
      host.warn('封面点击处理失败: ' + ((err && err.message) || err));
    }
  }

  // ---------------- video_ref → video_id ----------------

  let cacheTimer = null;
  const pendingCache = { ids: Object.create(null), blocked: Object.create(null) };

  function scheduleCacheFlush() {
    if (cacheTimer) return;
    cacheTimer = setTimeout(() => {
      cacheTimer = null;
      flushCacheNow();
    }, 800);
  }

  /** 立刻把攒下的解析结果交回主进程（页面即将关闭/切走时也走这里，别把结果丢了） */
  function flushCacheNow() {
    if (cacheTimer) {
      clearTimeout(cacheTimer);
      cacheTimer = null;
    }
    const ids = pendingCache.ids;
    const blocked = pendingCache.blocked;
    pendingCache.ids = Object.create(null);
    pendingCache.blocked = Object.create(null);
    if (Object.keys(ids).length || Object.keys(blocked).length) {
      invoke('cache.put', { ids, blocked });
    }
  }

  window.addEventListener('pagehide', flushCacheNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushCacheNow();
  });

  async function resolveRef(ref) {
    const key = String(ref || '').trim();
    if (!key) return '';
    if (state.ids[key]) return state.ids[key];
    if (state.blocked[key] === todayKey()) return '';
    if (state.pending[key]) return state.pending[key];

    const task = (async () => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), ENTITY_TIMEOUT_MS) : null;
      try {
        const res = await fetch(ENTITY_URL, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json'
          },
          body: JSON.stringify({ ref: key, access_type: 1 }),
          signal: controller ? controller.signal : undefined
        });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        const entity = json && (json.entity
          || (json.data && json.data.entity)
          || (json.data && json.data.video ? { video: json.data.video } : null));
        const id = entity && entity.video && entity.video.video_id;
        if (id) {
          const value = String(id);
          state.ids[key] = value;
          pendingCache.ids[key] = value;
          scheduleCacheFlush();
          return value;
        }
        const msg = json && (json.msg || json.message || (json.data && (json.data.msg || json.data.message)));
        if (msg && /上限|额度|超过|限制|预览/.test(String(msg))) {
          state.blocked[key] = todayKey();
          pendingCache.blocked[key] = todayKey();
          scheduleCacheFlush();
        }
        return '';
      } catch (err) {
        // 网络失败不缓存，之后还能重试
        return '';
      } finally {
        if (timer) clearTimeout(timer);
        delete state.pending[key];
      }
    })();

    state.pending[key] = task;
    return task;
  }

  async function resolveMany(items, onProgress) {
    const queue = items.slice();
    let cursor = 0;
    let done = 0;
    const workers = Array.from({ length: Math.min(RESOLVE_CONCURRENCY, queue.length) }, async () => {
      while (cursor < queue.length) {
        const item = queue[cursor++];
        const id = await resolveRef(item.videoRef);
        if (id) item.videoId = id;
        done += 1;
        if (onProgress) onProgress(done, queue.length);
      }
    });
    await Promise.all(workers);
  }

  // ---------------- 复制列表弹窗 ----------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function refreshFab() {
    const fab = document.getElementById(FAB_ID);
    if (!fab) return;
    const count = state.indexItems.length;
    const badge = fab.querySelector('.dc-fab-badge');
    if (badge) {
      badge.textContent = count ? String(count) : '';
      badge.style.display = count ? 'block' : 'none';
    }
    fab.title = state.domMode
      ? '抖音罗盘助手：未能接管榜单接口，只能读取页面上已显示的数据'
      : '抖音罗盘助手：打开视频复制列表';
  }

  function ensureFab() {
    if (document.getElementById(FAB_ID)) return;
    const fab = el('div', 'dc-fab');
    fab.id = FAB_ID;
    fab.setAttribute('data-dc-ui', '1');
    // 关键样式全部写进行内：即使 styles.css 没注入成功（页面 CSP 拦了 <style>），
    // 圆钮也还看得见、点得到，不会变成页脚里的一个小图标
    fab.style.position = 'fixed';
    fab.style.right = '20px';
    fab.style.top = '35%';
    fab.style.transform = 'translateY(-50%)';
    fab.style.width = '50px';
    fab.style.height = '50px';
    fab.style.borderRadius = '50%';
    fab.style.background = '#ff4757';
    fab.style.color = '#fff';
    fab.style.display = 'flex';
    fab.style.alignItems = 'center';
    fab.style.justifyContent = 'center';
    fab.style.cursor = 'pointer';
    fab.style.pointerEvents = 'auto';
    fab.style.zIndex = '2147483647';
    fab.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.3)';
    fab.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">'
      + '<path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>'
      + '<span class="dc-fab-badge"></span>';
    fab.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openModal();
    }, true);
    document.body.appendChild(fab);
    refreshFab();
    ensureFabVisible();
  }

  /**
   * 页面右侧经常有自己的浮层/侧栏/客服按钮，可能把圆钮整个盖住（看不到也点不到）。
   * 每隔一会儿测一下圆钮中间那个点，被别的东西挡住就换个位置（右下 → 右上 → 左上）。
   */
  const FAB_POSITIONS = [
    { right: '20px', top: '35%' },
    { right: '20px', bottom: '120px' },
    { right: '20px', top: '18%' },
    { left: '20px', top: '35%' }
  ];

  function placeFab(fab, index) {
    const pos = FAB_POSITIONS[index % FAB_POSITIONS.length];
    fab.style.right = pos.right || 'auto';
    fab.style.left = pos.left || 'auto';
    fab.style.top = pos.top || 'auto';
    fab.style.bottom = pos.bottom || 'auto';
    fab.dataset.dcPos = String(index % FAB_POSITIONS.length);
  }

  let lastFabMove = 0;
  let fabMoveWindow = 0;
  let fabMoveCount = 0;

  /** 换位置，但别在页面整个右侧都被浮层盖住时来回抖动 */
  function relocateFab(fab) {
    const now = Date.now();
    if (now - fabMoveWindow > 60000) {
      fabMoveWindow = now;
      fabMoveCount = 0;
    }
    if (fabMoveCount >= 5) return;
    fabMoveCount += 1;
    lastFabMove = now;
    placeFab(fab, Number(fab.dataset.dcPos || 0) + 1);
  }

  function ensureFabVisible() {
    const fab = document.getElementById(FAB_ID);
    if (!fab || !fab.isConnected) return;
    // 弹窗开着的时候整个屏幕都被遮罩盖着，此时「被挡住」是正常的
    const overlay = document.getElementById(MODAL_ID);
    if (overlay && overlay.style.display !== 'none') return;
    if (Date.now() - lastFabMove < 2000) return;
    const rect = fab.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    // 掉出可视区（页面滚动/窗口太矮）也算看不见
    if (y < 8 || y > window.innerHeight - 8 || x < 8 || x > window.innerWidth - 8) {
      relocateFab(fab);
      return;
    }
    const hit = document.elementFromPoint(x, y);
    if (hit && (hit === fab || fab.contains(hit))) return;
    relocateFab(fab);
  }

  function modalStatus(text) {
    const node = state.modal && state.modal.querySelector('.dc-status');
    if (node) node.textContent = text;
  }

  function setBusy(busy) {
    state.busy = !!busy;
    if (!state.modal) return;
    state.modal.querySelectorAll('button, select, input').forEach((node) => {
      node.disabled = !!busy;
    });
  }

  function setStatusSummary() {
    const meta = state.viewMeta || {};
    const loaded = state.indexItems.length;
    const total = state.pagerTotal || 0;
    const parts = [`已加载 ${loaded} 条`];
    if (total) parts.push(`/ 共 ${total} 条`);
    if (meta.shown !== undefined && meta.shown !== loaded) parts.push(`（当前范围 ${meta.shown} 条）`);
    if (state.groups && state.groups.length > 1) parts.push(`· ${state.groups.length} 个分类`);
    if (meta.undated) parts.push(`· ${meta.undated} 条无日期字段`);
    modalStatus(parts.join(' '));
  }

  async function openModal() {
    if (state.modal) return;
    try {
      if (!state.injected && !state.domMode) {
        // 钩子还没应答：再等一轮，仍未就绪就当降级处理
        await sleep(400);
      }
      if (!state.indexItems.length) {
        await reloadIndex();
      }
      if (!state.viewItems.length) {
        await reloadView();
      }
      if (!state.viewItems.length && !state.domMode) {
        toast('暂无榜单数据：请先在页面上选好榜单（部分页面要先切到「短视频榜」子标签）');
      }
      // 打开弹窗时顺手读一次页面分页上的「共 M 条」
      state.pagerTotal = readPagerTotal() || state.pagerTotal;
      buildModal();
      const overlay = document.getElementById(MODAL_ID);
      if (overlay) overlay.style.display = 'flex';
      renderList();
    } catch (err) {
      // 页面结构异常时给出可见反馈，而不是点了毫无反应
      host.warn('打开视频复制列表失败: ' + ((err && err.message) || err));
      toast('打开列表失败：' + ((err && err.message) || err));
    }
  }

  function closeModal() {
    const overlay = document.getElementById(MODAL_ID);
    if (overlay) overlay.style.display = 'none';
  }

  function buildModal() {
    if (state.modal) return;
    const overlay = el('div', 'dc-overlay');
    overlay.id = MODAL_ID;
    overlay.setAttribute('data-dc-ui', '1');
    overlay.style.display = 'none';
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeModal();
    });

    const panel = el('div', 'dc-modal');
    overlay.appendChild(panel);

    const head = el('div', 'dc-modal-head');
    const title = el('h2', 'dc-modal-title', '视频复制列表');
    const close = el('button', 'dc-close', '×');
    close.title = '关闭';
    close.addEventListener('click', closeModal);
    head.appendChild(title);
    head.appendChild(close);
    panel.appendChild(head);

    const toolbar = el('div', 'dc-toolbar');
    const selectAllLabel = el('label', 'dc-check');
    const selectAll = document.createElement('input');
    selectAll.type = 'checkbox';
    selectAll.className = 'dc-select-all';
    selectAll.addEventListener('change', () => {
      if (selectAll.checked) {
        displayedItems().forEach((item) => state.selected.add(item.key));
      } else {
        state.selected.clear();
      }
      renderList();
    });
    selectAllLabel.appendChild(selectAll);
    selectAllLabel.appendChild(document.createTextNode('全选'));

    const status = el('span', 'dc-status', '');
    const spacer = el('span', 'dc-spacer');

    const rangeSelect = document.createElement('select');
    rangeSelect.className = 'dc-select';
    for (const item of RANGES) {
      const option = document.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      rangeSelect.appendChild(option);
    }
    rangeSelect.value = state.range;
    rangeSelect.addEventListener('change', async () => {
      state.range = rangeSelect.value;
      setBusy(true);
      await reloadView();
      setBusy(false);
      renderList();
    });

    // 分类：同一个榜单里可能混着多个店铺/商品，按分类聚合展示
    const groupSelect = document.createElement('select');
    groupSelect.className = 'dc-select dc-select-group';
    groupSelect.title = '按店铺/商品分类';
    groupSelect.addEventListener('change', () => {
      state.group = groupSelect.value;
      renderList();
    });
    refreshGroupSelect(groupSelect);

    const loadAll = el('button', 'dc-btn', '加载全部');
    loadAll.addEventListener('click', () => runLoadAll(loadAll));

    const copyBtn = el('button', 'dc-btn dc-btn-primary', '复制选中');
    copyBtn.addEventListener('click', () => runCopy(copyBtn));

    toolbar.appendChild(selectAllLabel);
    toolbar.appendChild(status);
    toolbar.appendChild(spacer);
    toolbar.appendChild(groupSelect);
    toolbar.appendChild(rangeSelect);
    toolbar.appendChild(loadAll);
    toolbar.appendChild(copyBtn);
    panel.appendChild(toolbar);

    const note = el('div', 'dc-note', '');
    note.style.display = 'none';
    panel.appendChild(note);

    const list = el('div', 'dc-list');
    panel.appendChild(list);

    document.body.appendChild(overlay);
    state.modal = overlay;
    state.selectAllBox = selectAll;
  }

  function renderList() {
    if (!state.modal) return;
    const list = state.modal.querySelector('.dc-list');
    const note = state.modal.querySelector('.dc-note');
    const selectAll = state.modal.querySelector('.dc-select-all');
    if (!list) return;
    list.textContent = '';

    const items = displayedItems();
    selectAll.checked = items.length > 0 && items.every((item) => state.selected.has(item.key));
    selectAll.indeterminate = !selectAll.checked && items.some((item) => state.selected.has(item.key));

    if (state.domMode) {
      note.style.display = 'block';
      note.textContent = '未能接管榜单接口（页面可能启用了严格 CSP，或首次请求早于插件注入）。'
        + '当前只读取页面上已显示的内容，拿不到 video_ref，无法生成视频链接；'
        + '在页面上切换一次榜单或时间筛选后通常可以恢复接管。';
    } else if (state.injected) {
      note.style.display = 'none';
      note.textContent = '';
    }

    if (!items.length) {
      const empty = el('div', 'dc-empty', state.activeListKey
        ? '当前分类/时间范围内没有数据，换个条件试试'
        : '还没有拦截到榜单接口，请先在页面上打开一个视频榜单');
      list.appendChild(empty);
      setStatusSummary();
      return;
    }

    // 分类之间插一条标题，一眼能看出这些视频属于哪个店铺/商品
    const grouped = state.groups.length > 1;
    let lastGroup = null;
    for (const item of items) {
      const label = groupLabel(item);
      if (grouped && label !== lastGroup) {
        lastGroup = label;
        const head = el('div', 'dc-group');
        head.appendChild(el('span', 'dc-group-name', label));
        const count = (state.groups.find((group) => group.label === label) || {}).count
          || items.filter((entry) => groupLabel(entry) === label).length;
        head.appendChild(el('span', 'dc-group-count', `${count} 条`));
        list.appendChild(head);
      }

      const row = el('div', 'dc-row');
      row.addEventListener('click', (event) => {
        if (event.target && event.target.closest && event.target.closest('.dc-row-cover, .dc-row-link')) return;
        const box = row.querySelector('input[type="checkbox"]');
        box.checked = !box.checked;
        toggleSelected(item.key, box.checked);
      });

      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = state.selected.has(item.key);
      box.addEventListener('change', () => toggleSelected(item.key, box.checked));
      row.appendChild(box);

      const cover = document.createElement(item.cover ? 'img' : 'div');
      cover.className = 'dc-row-cover';
      if (item.cover) {
        cover.src = item.cover;
        cover.loading = 'lazy';
        cover.alt = '';
        cover.addEventListener('click', (event) => {
          event.stopPropagation();
          openItemVideo(item, { loud: true }).catch(() => {});
        });
      }
      row.appendChild(cover);

      const main = el('div', 'dc-row-main');
      main.appendChild(el('div', 'dc-row-title', item.title || '未命名'));
      const metaParts = [`#${item.rank === '' ? '-' : item.rank}`];
      if (item.author) metaParts.push(item.author);
      if (item.aweme) metaParts.push('抖音号 ' + item.aweme);
      if (item.isMine === true) metaParts.push('自营');
      const play = fmtNumber(item.play);
      const like = fmtNumber(item.like);
      const convert = fmtNumber(item.convert);
      if (play) metaParts.push('播放 ' + play);
      if (like) metaParts.push('点赞 ' + like);
      if (convert) metaParts.push('转化 ' + convert);
      if (item.date) metaParts.push(item.date);
      main.appendChild(el('div', 'dc-row-meta', metaParts.join(' · ')));
      row.appendChild(main);

      const actions = el('div', 'dc-row-actions');
      const link = el('button', 'dc-row-link', item.videoId ? '打开视频' : '解析并打开');
      link.addEventListener('click', (event) => {
        event.stopPropagation();
        openItemVideo(item, { loud: true }).catch(() => {});
      });
      actions.appendChild(link);
      row.appendChild(actions);

      list.appendChild(row);
    }
    setStatusSummary();
  }

  function toggleSelected(key, checked) {
    if (checked) state.selected.add(key);
    else state.selected.delete(key);
    renderList();
  }

  // ---------------- 加载全部（点页面自己的分页） ----------------

  function readPagerTotal() {
    const nodes = document.querySelectorAll(
      '.aurora-pagination-total-text, [class*="pagination-total"], [class*="Pagination-total"]'
    );
    for (const node of nodes) {
      const match = (node.textContent || '').match(/共\s*(\d+)\s*条/);
      if (match) return parseInt(match[1], 10);
    }
    return 0;
  }

  function isVisible(node) {
    return !!node && !!(node.offsetWidth || node.offsetHeight || node.getClientRects().length);
  }

  function findNextPageButton() {
    const candidates = Array.from(document.querySelectorAll(
      'li.aurora-pagination-next, [class*="pagination-next"]'
    ));
    for (const li of candidates) {
      if (!isVisible(li)) continue;
      if (li.classList.contains('aurora-pagination-disabled')
        || li.getAttribute('aria-disabled') === 'true'
        || li.hasAttribute('disabled')) {
        continue;
      }
      return li.querySelector('button') || li;
    }
    return null;
  }

  function waitForCondition(predicate, timeout) {
    return new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (predicate()) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - started > timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 120);
    });
  }

  /**
   * 逐页点页面自己的「下一页」，等新榜单响应。
   * 不自己拼 page_no：接口带签名参数，换页码后签名会失效。
   */
  async function runLoadAll(button) {
    if (state.busy) return;
    setBusy(true);
    const label = button.textContent;
    button.textContent = '加载中…';
    try {
      let total = readPagerTotal();
      let guard = 0;
      let error = '';
      while (guard < MAX_PAGES) {
        if (total && state.indexItems.length >= total) break;
        const next = findNextPageButton();
        if (!next) break;
        guard += 1;
        const seq = state.responseSeq;
        next.click();
        const ok = await waitForCondition(() => state.responseSeq > seq, PAGE_TIMEOUT_MS);
        if (!ok) {
          error = `第 ${guard + 1} 页加载超时`;
          break;
        }
        // 等这一页的数据在主进程里合并完
        await state.queue;
        await reloadIndex();
        total = readPagerTotal() || total;
        state.pagerTotal = total;
        modalStatus(`已加载 ${state.indexItems.length} 条${total ? ` / 共 ${total} 条` : ''}…`);
      }
      state.pagerTotal = total || state.pagerTotal;
      await reloadView();
      renderList();
      if (error && !state.indexItems.length) {
        toast('❌ ' + error);
      } else if (error) {
        toast(`⚠️ 已加载 ${state.indexItems.length} 条，${error}，可重试`);
      } else if (!state.indexItems.length) {
        toast('没有更多数据了');
      } else {
        toast(`✅ 已加载全部 ${state.indexItems.length} 条榜单数据，已自动全选`);
      }
    } finally {
      button.textContent = label;
      setBusy(false);
    }
  }

  // ---------------- 复制 ----------------

  async function runCopy(button) {
    if (state.busy) return;
    // 按界面上的展示顺序复制（同一个店铺的视频连在一起）
    const items = displayedItems().filter((item) => state.selected.has(item.key));
    if (!items.length) {
      toast('请先勾选要复制的视频');
      return;
    }
    setBusy(true);
    const label = button.textContent;
    button.textContent = '处理中…';
    try {
      const need = items.filter((item) => !item.videoId && item.videoRef);
      if (need.length) {
        await resolveMany(need, (done, total) => {
          modalStatus(`正在解析视频 ID ${done}/${total}…`);
        });
      }
      const built = await invoke('links.build', {
        items: items.map((item, index) => ({ key: item.key, rank: item.rank, videoId: item.videoId, order: index }))
      });
      if (!built || !built.ok) {
        toast((built && built.error) || '生成链接失败');
        return;
      }
      if (!built.links.length) {
        toast('没有可以复制的视频链接');
        return;
      }
      const text = built.links.map((entry) => entry.url).join('\n');
      const written = await invoke('copy.text', { text });
      if (!written || !written.ok) {
        toast((written && written.error) || '写入剪贴板失败');
        return;
      }
      const missing = built.missing || 0;
      toast(`已复制 ${built.links.length} 条视频链接${missing ? `，另有 ${missing} 条今天无法解析` : ''}`);
      closeModal();
    } finally {
      button.textContent = label;
      setBusy(false);
      renderList();
    }
  }

  // ---------------- DOM 兜底 ----------------

  /**
   * 页面表格兜底：接口没接管到时，至少把页面上看得见的内容列出来。
   * 没有 video_id / video_ref，所以只能看，不能复制链接。
   */
  function parseDomRows() {
    const table = document.querySelector('.aurora-table tbody')
      || document.querySelector('table tbody');
    if (!table) return [];
    const rows = Array.from(table.querySelectorAll('tr'));
    const items = [];
    rows.forEach((row, index) => {
      if (row.querySelector('th')) return;
      const img = row.querySelector('img');
      const cells = Array.from(row.querySelectorAll('td'));
      if (!img && !cells.length) return;
      const texts = cells.map((cell) => (cell.innerText || '').trim()).filter(Boolean);
      const title = texts.slice(0, 2).join(' ') || '第 ' + (index + 1) + ' 行';
      items.push({
        key: 'dom:' + index,
        rank: index + 1,
        title: title.slice(0, 120),
        videoTitle: '',
        author: texts[texts.length - 1] || '',
        aweme: '',
        cover: img ? (img.currentSrc || img.src || '') : '',
        videoId: '',
        videoRef: '',
        play: null,
        like: null,
        convert: null,
        date: ''
      });
    });
    return items;
  }

  function enterDomMode(reason) {
    if (state.domMode) return;
    state.domMode = true;
    state.injected = false;
    state.indexItems = parseDomRows();
    state.viewItems = state.indexItems.slice();
    state.selected = new Set(state.viewItems.map((item) => item.key));
    rebuildCoverIndex();
    refreshFab();
    state.pagerTotal = readPagerTotal();
    host.log('抖音罗盘助手：进入 DOM 兜底模式（' + reason + '）');
  }

  function watchDomMode() {
    // 表格是异步渲染的，隔一会儿再读一次
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (state.indexItems.length || tries > 10) {
        clearInterval(timer);
        return;
      }
      const rows = parseDomRows();
      if (rows.length) {
        state.indexItems = rows;
        state.viewItems = rows.slice();
        state.selected = new Set(rows.map((item) => item.key));
        rebuildCoverIndex();
        refreshFab();
        if (state.modal) renderList();
      }
    }, 800);
  }

  // ---------------- 启动 ----------------

  async function boot() {
    ensureFab();
    document.addEventListener('click', onDocumentClick, true);
    // 罗盘页面可能在自己的捕获阶段 stopPropagation，把圆钮的点击吞掉。
    // 在 window 捕获阶段先接住（window 比 document 更早），保证圆钮一定响应。
    window.addEventListener('click', (event) => {
      const fab = document.getElementById(FAB_ID);
      if (!fab) return;
      const target = event.target;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.indexOf(fab) === -1 && target !== fab && !(target && fab.contains(target))) return;
      event.preventDefault();
      event.stopPropagation();
      openModal();
    }, true);
    injectHook();

    const cache = await invoke('cache.get', {});
    if (cache && cache.ok) {
      state.ids = Object.assign(Object.create(null), cache.ids || {});
      state.blocked = Object.assign(Object.create(null), cache.blocked || {});
    }

    setInterval(() => {
      ensureFabVisible();
      rebuildCoverIndex();
      refreshFab();
    }, 2000);
    rebuildCoverIndex();

    setTimeout(() => {
      if (!state.injected) {
        enterDomMode('主世界钩子无应答');
        watchDomMode();
      }
    }, HOOK_WAIT_MS);

    // 页面自己切换榜单/筛选后会重新请求接口，钩子已经在位；这里只刷新计数
    setInterval(() => {
      state.pagerTotal = readPagerTotal() || state.pagerTotal;
      if (state.modal) setStatusSummary();
    }, 3000);
  }

  if (document.body) boot();
  else window.addEventListener('DOMContentLoaded', boot, { once: true });
})();
