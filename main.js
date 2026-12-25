/**
 * 抖音罗盘助手（网页插件）主进程。
 *
 * 网页插件的 content 脚本跑在页面隔离世界，不能 require 本目录的解析逻辑，
 * 所以这里负责：
 *   - 榜单响应解析与合并（lib/parse.js、lib/endpoints.js）
 *   - 榜单数据的按账号缓存（同一个账号切换页面/重新打开后仍在）
 *   - 时间范围筛选（lib/range.js）
 *   - 剪贴板写入、用系统浏览器打开抖音视频
 *   - video_ref → video_id 缓存落盘（解析请求由页面里的 content 脚本发出，
 *     因为只有页面自己的登录态能调 entity_by_ref）
 *
 * 界面全部在 content.js 里（页面右下角圆钮 + 视频复制列表弹窗）。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const electron = require('electron');

const endpoints = require('./lib/endpoints');
const { parseRankResponse } = require('./lib/parse');
const { collectLinks } = require('./lib/links');
const { filterByRange, isValidRange, RANGES } = require('./lib/range');

const MAX_ITEMS_PER_LIST = 5000;
const REF_CACHE_MAX = 20000;
const DOUYIN_VIDEO_RE = /^https:\/\/www\.douyin\.com\/video\/\d{1,32}$/;

const state = {
  ctx: null,
  lists: new Map(),
  refs: { ids: Object.create(null), blocked: Object.create(null) },
  cacheFile: '',
  saveTimer: null
};

function todayKey(now) {
  const d = now instanceof Date ? now : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// ---------------- video_ref 缓存 ----------------

function loadRefCache() {
  let dir = '';
  try {
    dir = path.join(electron.app.getPath('userData'), 'plugin-data', state.ctx.plugin.id);
  } catch (e) {
    dir = '';
  }
  state.cacheFile = dir ? path.join(dir, 'video-id-cache.json') : '';

  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(state.cacheFile, 'utf8'));
  } catch (e) {
    // 首次运行或文件损坏：从空缓存开始
    data = null;
  }
  const ids = isPlainObject(data && data.ids) ? data.ids : {};
  const blocked = isPlainObject(data && data.blocked) ? data.blocked : {};
  const today = todayKey();
  const cleanBlocked = Object.create(null);
  for (const [ref, date] of Object.entries(blocked)) {
    // 当天被额度拦下的 ref 只记当天，第二天自动重新尝试
    if (date === today) cleanBlocked[ref] = date;
  }
  state.refs = { ids: Object.create(null), blocked: cleanBlocked };
  const entries = Object.entries(ids).filter((entry) => /^\d+$/.test(String(entry[1] || '')));
  for (const [ref, id] of entries.slice(-REF_CACHE_MAX)) state.refs.ids[ref] = String(id);
}

function scheduleSaveRefCache() {
  if (state.saveTimer || !state.cacheFile) return;
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    saveRefCache();
  }, 800);
  if (state.saveTimer.unref) state.saveTimer.unref();
}

function saveRefCache() {
  if (!state.cacheFile) return;
  const keys = Object.keys(state.refs.ids);
  if (keys.length > REF_CACHE_MAX) {
    for (const key of keys.slice(0, keys.length - REF_CACHE_MAX)) delete state.refs.ids[key];
  }
  try {
    fs.mkdirSync(path.dirname(state.cacheFile), { recursive: true });
    const tmp = `${state.cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state.refs), 'utf8');
    fs.renameSync(tmp, state.cacheFile);
  } catch (e) {
    // 缓存写不进去不影响功能
    if (state.ctx) state.ctx.log('video_ref 缓存写入失败:', (e && e.message) || e);
  }
}

// ---------------- 榜单数据 ----------------

function listMetas() {
  const order = new Map(endpoints.RANK_ENDPOINTS.map((item, index) => [item.path, index]));
  const rankOf = (key) => (order.has(key) ? order.get(key) : 999);
  return Array.from(state.lists.values())
    .sort((a, b) => rankOf(a.key) - rankOf(b.key))
    .map((entry) => ({
      key: entry.key,
      kind: entry.kind,
      name: entry.name,
      count: entry.items.length,
      capturedAt: entry.capturedAt,
      pageUrl: entry.pageUrl
    }));
}

/** 已经解析过的 video_ref 直接从本机缓存补 video_id，避免重复消耗额度 */
function applyCachedIds(items) {
  for (const item of items || []) {
    if (item && !item.videoId && item.videoRef && state.refs.ids[item.videoRef]) {
      item.videoId = state.refs.ids[item.videoRef];
    }
  }
}

function mergeRank(parsed, pageNo, requestUrl, pageUrl) {
  if (!parsed || !parsed.key) return { key: '', name: '', inserted: 0, count: 0 };
  applyCachedIds(parsed.items);
  // 第一页（或接口不带页码）表示新一轮拉取，旧数据整份替换；
  // 但解析失败 / 空响应不清空已有数据，免得页面抖一下就把榜单弄没了
  const fresh = (pageNo === 1 || pageNo === null) && parsed.items.length > 0;
  let entry = state.lists.get(parsed.key);
  if (!entry || fresh) {
    entry = {
      key: parsed.key,
      kind: parsed.kind,
      name: parsed.name,
      items: [],
      capturedAt: 0,
      pageUrl: '',
      requestUrl: ''
    };
  }
  const seen = new Map(entry.items.map((item) => [item.key, item]));
  let inserted = 0;
  for (const item of parsed.items) {
    if (seen.has(item.key)) continue;
    entry.items.push(item);
    seen.set(item.key, item);
    inserted += 1;
    if (entry.items.length >= MAX_ITEMS_PER_LIST) break;
  }
  entry.capturedAt = Date.now();
  if (pageUrl) entry.pageUrl = pageUrl;
  if (requestUrl) entry.requestUrl = requestUrl;
  state.lists.set(entry.key, entry);
  return { key: entry.key, name: entry.name, inserted, count: entry.items.length };
}

/** 给界面用的精简结构：不含内部排序字段，但保留 videoRef 供页面解析 */
function publicItem(item) {
  return {
    key: item.key,
    rank: item.rank,
    title: item.title,
    videoTitle: item.videoTitle,
    author: item.author,
    aweme: item.aweme,
    cover: item.cover,
    videoId: item.videoId,
    videoRef: item.videoRef,
    shop: item.shop || '',
    shopId: item.shopId || '',
    group: item.group || '',
    isMine: item.isMine === true ? true : (item.isMine === false ? false : null),
    play: item.play,
    like: item.like,
    convert: item.convert,
    date: item.date
  };
}

/** 分类名：店铺 → 商品 → 作者，都没有就归到「未分类」 */
function groupLabelOf(item) {
  return (item && (item.group || item.shop || item.author)) || '未分类';
}

function groupCounts(items) {
  const counts = new Map();
  for (const item of items || []) {
    const label = groupLabelOf(item);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return Array.from(counts, ([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label), 'zh-Hans-CN'));
}

function listItems(listKey, range) {
  const entry = state.lists.get(String(listKey || ''));
  if (!entry) return { ok: false, error: '榜单已失效，请在页面上重新加载' };
  const value = isValidRange(range) ? String(range) : 'all';
  const filtered = filterByRange(entry.items, value);
  return {
    ok: true,
    key: entry.key,
    kind: entry.kind,
    name: entry.name,
    range: value,
    ranges: RANGES,
    total: filtered.total,
    shown: filtered.shown,
    dated: filtered.dated,
    undated: filtered.undated,
    groups: groupCounts(filtered.items),
    items: filtered.items.map(publicItem)
  };
}

// ---------------- handlers ----------------

function activate(ctx) {
  state.ctx = ctx;
  loadRefCache();

  ctx.handle('lists', () => ({ ok: true, lists: listMetas(), ranges: RANGES }));

  // 页面主世界钩子把榜单响应转过来；这里只做解析与合并
  ctx.handle('rank.ingest', (payload) => {
    const p = isPlainObject(payload) ? payload : {};
    const url = typeof p.url === 'string' ? p.url : '';
    const body = typeof p.body === 'string' ? p.body : '';
    if (!url || !body) return { ok: false, error: '缺少榜单响应' };
    const parsed = parseRankResponse(url, body);
    if (!parsed) return { ok: false, error: '不是榜单接口' };
    const pageNo = endpoints.getPageNo(url, typeof p.requestBody === 'string' ? p.requestBody : '');
    const merged = mergeRank(parsed, pageNo, url, typeof p.pageUrl === 'string' ? p.pageUrl : '');
    if (parsed.error) ctx.log(`榜单响应解析失败（${parsed.name}）：${parsed.error}`);
    return {
      ok: true,
      list: merged,
      pages: pageNo,
      parseError: parsed.error || '',
      lists: listMetas()
    };
  });

  ctx.handle('list.items', (payload) => {
    const p = isPlainObject(payload) ? payload : {};
    return listItems(p.key, p.range);
  });

  // 页面解析出来的 video_ref 结果交回主进程落盘，下次打开不再请求
  ctx.handle('cache.put', (payload) => {
    const p = isPlainObject(payload) ? payload : {};
    let changed = false;
    if (isPlainObject(p.ids)) {
      for (const [ref, id] of Object.entries(p.ids)) {
        const key = String(ref || '').trim();
        const value = String(id || '').trim();
        if (!key || !/^\d+$/.test(value)) continue;
        if (state.refs.ids[key] === value) continue;
        state.refs.ids[key] = value;
        delete state.refs.blocked[key];
        changed = true;
      }
    }
    if (isPlainObject(p.blocked)) {
      const today = todayKey();
      for (const ref of Object.keys(p.blocked)) {
        const key = String(ref || '').trim();
        if (!key || state.refs.ids[key]) continue;
        state.refs.blocked[key] = today;
        changed = true;
      }
    }
    if (changed) scheduleSaveRefCache();
    return { ok: true, ids: Object.keys(state.refs.ids).length, blocked: Object.keys(state.refs.blocked).length };
  });

  ctx.handle('cache.get', () => ({
    ok: true,
    ids: Object.assign({}, state.refs.ids),
    blocked: Object.assign({}, state.refs.blocked)
  }));

  // 页面解析完 video_ref 后把 {key, rank, videoId} 发回来，这里按排名（或界面展示顺序）排序、按 video_id 去重
  ctx.handle('links.build', (payload) => {
    const p = isPlainObject(payload) ? payload : {};
    const input = Array.isArray(p.items) ? p.items : [];
    const collected = collectLinks(input.map((entry) => ({
      key: String((entry && entry.key) || ''),
      rank: entry && entry.rank,
      videoId: entry && entry.videoId,
      // 界面按分类展示时带上展示顺序；不带就按排名排
      order: entry && Number.isFinite(entry.order) ? entry.order : undefined
    })));
    return {
      ok: true,
      links: collected.items.map((item, index) => ({
        key: item.key,
        videoId: item.videoId,
        url: collected.links[index]
      })),
      duplicates: collected.duplicates,
      missing: collected.missing
    };
  });

  ctx.handle('copy.text', (payload) => {
    const p = isPlainObject(payload) ? payload : {};
    const text = typeof p.text === 'string' ? p.text : '';
    try {
      electron.clipboard.writeText(text);
    } catch (e) {
      return { ok: false, error: '写入剪贴板失败：' + ((e && e.message) || e) };
    }
    return { ok: true, length: text.length };
  });

  ctx.handle('open.external', (payload) => {
    const p = isPlainObject(payload) ? payload : {};
    const url = String(p.url || '');
    // 只放行抖音视频页，避免被页面里的任意地址拿去开系统程序
    if (!DOUYIN_VIDEO_RE.test(url)) return { ok: false, error: '不是抖音视频链接' };
    try {
      electron.shell.openExternal(url);
    } catch (e) {
      return { ok: false, error: '打开系统浏览器失败：' + ((e && e.message) || e) };
    }
    return { ok: true };
  });

  ctx.onDispose(() => {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
    saveRefCache();
  });

  ctx.log('抖音罗盘助手已就绪（网页注入）');
}

function deactivate() {
  if (state.saveTimer) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
  }
  saveRefCache();
  state.ctx = null;
}

module.exports = { activate, deactivate };
