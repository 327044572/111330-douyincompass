/**
 * 罗盘榜单响应解析（纯函数，供主进程和单元测试使用）。
 *
 * 六种榜单的返回结构来自原「抖音罗盘工具」（Electron 版 app/xhr.js），
 * 这里在保持兼容的同时补了字段兜底：
 *   - 排名：rank / rank_no / 第 N 名 / 下标兜底
 *   - 标题：商品名 → 视频名 → 作者名
 *   - 作者、封面、视频 ID / video_ref
 *   - 播放 / 点赞 / 转化（接口有就取，没有就是 null）
 *   - 日期（stat_date / publish_time / 时间戳等，界面时间范围用）
 */

'use strict';

const { classify } = require('./endpoints');

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** "1.2万" / "1,234" / 12.3 → 数字；取不到返回 null */
function asNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const s = value.trim().replace(/,/g, '');
  if (!s) return null;
  const m = /^(-?\d+(?:\.\d+)?)\s*(万|亿|w|W)?%?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2];
  if (unit === '万' || unit === 'w' || unit === 'W') return n * 10000;
  if (unit === '亿') return n * 100000000;
  return n;
}

function pickText(obj, keys) {
  if (!isObject(obj)) return '';
  for (const key of keys) {
    const value = asText(obj[key]);
    if (value) return value;
  }
  return '';
}

function pickNumber(obj, keys) {
  if (!isObject(obj)) return null;
  for (const key of keys) {
    const value = asNumber(obj[key]);
    if (value !== null) return value;
  }
  return null;
}

/** 在多个候选对象里按点分路径找第一个非空文本（行业榜的 shop_id 藏在 cell_info.shop_id.value.value） */
function pickTextDeep(objs, paths) {
  for (const obj of objs) {
    if (!isObject(obj)) continue;
    for (const path of paths) {
      const value = asText(deepGet(obj, path));
      if (value) return value;
    }
  }
  return '';
}

/** 同上，取数字（0 是合法值，所以用 null 判断） */
function pickNumberDeep(objs, paths) {
  for (const obj of objs) {
    if (!isObject(obj)) continue;
    for (const path of paths) {
      const value = asNumber(deepGet(obj, path));
      if (value !== null) return value;
    }
  }
  return null;
}

/** 按点分路径取嵌套字段，任意一层不存在就返回 undefined */
function deepGet(obj, path) {
  let cur = obj;
  for (const key of String(path).split('.')) {
    if (!isObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** 在一个对象里按 keys 顺序找第一个数组字段；对象本身是数组时直接返回 */
function firstArray(obj, keys) {
  if (Array.isArray(obj)) return obj;
  if (!isObject(obj)) return [];
  for (const key of keys) {
    if (Array.isArray(obj[key])) return obj[key];
  }
  return [];
}

/** 排名：数字 / "1" / "第 1 名" / 其它文本；取不到返回 '' */
function toRank(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : '';
  const s = asText(value);
  if (!s) return '';
  if (/^-?\d+$/.test(s)) return Number(s);
  const cn = s.match(/第\s*(\d+)\s*名/);
  if (cn) return Number(cn[1]);
  const m = s.match(/(\d+)/);
  if (m) return Number(m[1]);
  return s;
}

function rankValue(item) {
  const n = typeof item.rank === 'number' ? item.rank : Number(item.rank);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/** 封面地址只保留 http(s)；协议相对的 //host/x 补成 https */
function normalizeUrl(value) {
  let s = asText(value);
  if (!s) return '';
  if (s.startsWith('//')) s = 'https:' + s;
  if (!/^https?:\/\//i.test(s)) return '';
  return s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateTextFrom(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 100000000000 ? value : value * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  const s = asText(value);
  if (!s) return '';
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (!m) m = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
    return '';
  }
  if (/^\d{10,13}$/.test(s)) return dateTextFrom(Number(s));
  const t = Date.parse(s);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const DATE_KEYS = [
  'stat_date', 'date', 'publish_date', 'publish_time', 'create_time',
  'video_create_time', 'video_publish_time', 'time', 'dt'
];

const STAT_KEYS = {
  play: ['video_play_count', 'video_play_cnt', 'play_count', 'play_cnt', 'play_num', 'vv', 'view_count', 'views'],
  like: ['video_like_count', 'video_like_cnt', 'like_count', 'like_cnt', 'like_num', 'digg_count'],
  convert: ['video_convert_count', 'video_convert_cnt', 'convert_count', 'convert_cnt', 'conversion_count',
    'conversion_cnt', 'pay_count', 'order_count', 'sale_count', 'sold_count', 'deal_count']
};

/** 在多个候选对象里按字段名找统计值；也看一层 stats / metrics */
function pickStat(objs, keys) {
  for (const obj of objs) {
    if (!isObject(obj)) continue;
    const direct = pickNumber(obj, keys);
    if (direct !== null) return direct;
    for (const nest of ['stats', 'metrics', 'metric', 'total']) {
      const inner = obj[nest];
      if (isObject(inner)) {
        const value = pickNumber(inner, keys);
        if (value !== null) return value;
      }
    }
  }
  return null;
}

function pickDate(objs) {
  for (const obj of objs) {
    if (!isObject(obj)) continue;
    const direct = pickText(obj, DATE_KEYS);
    if (direct) {
      const text = dateTextFrom(direct);
      if (text) return text;
    }
  }
  return '';
}

/**
 * 把一条记录整理成界面使用的扁平结构。
 * @param {object} input { video, base, row, product, rank, sourceId, productName, fallbackTitle,
 *                         author, aweme, cover, videoTitle }
 * @param {number} index 该接口本次返回中的下标，用于排名兜底
 */
function makeItem(input, index) {
  const video = isObject(input.video) ? input.video : {};
  const base = isObject(input.base) ? input.base : {};
  const row = isObject(input.row) ? input.row : {};
  const product = isObject(input.product) ? input.product : {};
  const objs = [video, base, row, product];

  const videoId = asText(video.video_id || video.videoId || video.aweme_id || input.videoId);
  const videoRef = asText(video.video_ref || video.videoRef || input.videoRef);
  const videoTitle = asText(video.video_name || video.video_title || video.title || video.name || input.videoTitle);
  const productName = asText(product.name || product.product_name || input.productName);
  const fallbackTitle = asText(input.fallbackTitle || input.title);
  const author = asText(input.author)
    || asText(video.author_name || video.video_author_name)
    || asText(video.author && (video.author.nick_name || video.author.nickname))
    || asText(row.author_name || row.author_nick_name);
  const aweme = asText(input.aweme)
    || asText(video.video_author_short_id || video.aweme)
    || asText(video.author && video.author.short_id);
  // 扁平记录按视频展示：优先视频封面；商品 / 作者图只做兜底
  const cover = normalizeUrl(
    asText(video.video_img || video.video_image || video.video_cover || video.cover)
    || asText(input.cover)
  );

  const rawRank = input.rank !== undefined ? input.rank
    : (video.rank !== undefined ? video.rank : row.rank);
  const parsedRank = toRank(rawRank);
  const rank = parsedRank === '' ? index + 1 : parsedRank;

  const sourceId = asText(input.sourceId)
    || asText(base.author_id || video.author_id || product.id || author);
  const title = productName || videoTitle || fallbackTitle || author || '未命名';
  const identity = videoId || videoRef || cover || videoTitle || sourceId || String(index);

  // 行业视频榜一个榜单里混着很多店铺的视频，靠 shop_id / 店铺名 才能分得开。
  // 有些榜单没有店铺字段，就退回用作者名（达人榜）或商品名。
  const shopId = pickTextDeep(objs, [
    'shop_id.value.value', 'shop_id', 'shop.shop_id', 'shop_info.shop_id', 'seller_id', 'store_id'
  ]);
  const shop = pickTextDeep(objs, [
    'shop_name', 'shop.shop_name', 'shop_info.shop_name', 'seller_name', 'store_name', 'shop_nick_name'
  ]) || (shopId ? author : '');
  const group = shop || productName || author || '';
  const mineFlag = pickNumberDeep(objs, ['is_my_rank.value.value', 'is_my_rank', 'is_self', 'is_my_shop']);
  const isMine = mineFlag === null ? null : !!mineFlag;

  return {
    key: `${sourceId}|${identity}`,
    rank,
    rankValue: rankValue({ rank }),
    title,
    videoTitle: videoTitle && videoTitle !== title ? videoTitle : '',
    author,
    aweme,
    cover,
    videoId,
    videoRef,
    shop,
    shopId,
    group,
    isMine,
    playUrl: asText(video.video_play_url || video.video_url || video.play_url),
    play: pickStat(objs, STAT_KEYS.play),
    like: pickStat(objs, STAT_KEYS.like),
    convert: pickStat(objs, STAT_KEYS.convert),
    date: pickDate(objs)
  };
}

function videoHolder(value) {
  if (!isObject(value)) return {};
  return isObject(value.video) ? value.video : value;
}

// ---------------- 六种榜单 ----------------

function parseVideoRank(json) {
  const data = isObject(json.data) ? json.data : json;
  const rows = firstArray(data, ['video_ranking_detail', 'video_ranking_list', 'ranking_list', 'list', 'data_result']);
  return rows.map((row, index) => {
    if (!isObject(row)) return null;
    const base = [row.video_base, row.video, row.base_info].find(isObject) || row;
    const video = videoHolder(base);
    return makeItem({
      video,
      base,
      row,
      rank: deepGet(row, 'rank_index.rank') !== undefined ? deepGet(row, 'rank_index.rank') : base.rank,
      sourceId: base.author_id || video.author_id,
      author: base.author_name || base.author_nick_name,
      aweme: base.aweme || base.author_short_id,
      cover: base.video_img || base.video_image || base.video_cover,
      fallbackTitle: base.author_name || base.author_nick_name
    }, index);
  }).filter(Boolean);
}

function parseBringGoodFlow(json) {
  const data = isObject(json.data) ? json.data : json;
  const table = deepGet(data, 'module_data.video_bring_goods_rank.compass_general_table_value.data')
    || deepGet(json, 'data.module_data.video_bring_goods_rank.compass_general_table_value.data')
    || firstArray(data, ['data', 'list', 'rows']);
  const rows = asArray(table);
  return rows.map((row, index) => {
    if (!isObject(row)) return null;
    const cell = isObject(row.cell_info) ? row.cell_info : row;
    const video = videoHolder(cell.video || row.video || row);
    const rank = deepGet(cell, 'rank.index_values.value.unit');
    return makeItem({
      video,
      base: cell,
      row,
      rank: rank !== undefined ? rank : row.rank,
      sourceId: video.author_id || (video.author && video.author.author_id),
      author: (video.author && (video.author.nick_name || video.author.author_name)) || video.author_name,
      aweme: (video.author && video.author.short_id) || video.author_short_id,
      cover: video.video_cover || video.video_img || video.video_image,
      fallbackTitle: (video.author && video.author.nick_name) || video.video_author_name
    }, index);
  }).filter(Boolean);
}

function parseMallMarketRank(json) {
  const raw = json.data !== undefined ? json.data : json;
  const rows = Array.isArray(raw) ? raw : firstArray(raw, ['data', 'rows', 'list', 'result', 'rank_list']);
  const out = [];
  for (const entry of rows) {
    if (!isObject(entry)) continue;
    const row = isObject(entry.row) ? entry.row : entry;
    const author = deepGet(row, 'author_dimension.author_dimension')
      || (isObject(row.author_dimension) ? row.author_dimension : {})
      || (isObject(row.author) ? row.author : {});
    const rankInfo = deepGet(row, 'rank_info.rank_info')
      || (isObject(row.rank_info) ? row.rank_info : {});
    let videos = asArray(deepGet(row, 'video_list.video_list'));
    if (!videos.length) videos = asArray(row.video_list);
    if (!videos.length) videos = [row.video || row];
    for (const rawVideo of videos) {
      if (!isObject(rawVideo)) continue;
      const video = videoHolder(rawVideo);
      out.push(makeItem({
        video,
        base: author,
        row,
        rank: video.rank !== undefined ? video.rank : rankInfo.rank_no,
        sourceId: video.author_id || author.author_id,
        author: (video.author && (video.author.nick_name || video.author.nickname))
          || video.video_author_name || author.author_nick_name || author.author_name,
        aweme: (video.author && video.author.short_id) || video.video_author_short_id || author.author_short_id,
        cover: video.video_image || video.video_cover || video.cover,
        fallbackTitle: author.author_nick_name || author.author_name || video.video_author_name
      }, out.length));
    }
  }
  return out;
}

function parseProductRank(json) {
  const raw = json.data !== undefined ? json.data : json;
  const rows = firstArray(raw, ['data_result', 'data', 'rows', 'list']);
  const out = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const product = isObject(row.product_info) ? row.product_info : (isObject(row.product) ? row.product : {});
    let videos = asArray(row.video_list);
    if (!videos.length) videos = asArray(row.videos);
    if (!videos.length) videos = [row.video || row];
    for (const rawVideo of videos) {
      if (!isObject(rawVideo)) continue;
      const video = videoHolder(rawVideo);
      out.push(makeItem({
        video,
        base: product,
        row,
        product,
        rank: product.rank !== undefined ? product.rank : video.rank,
        sourceId: product.id,
        productName: product.name,
        cover: product.image_url || product.cover,
        author: video.author_name || video.video_author_name,
        aweme: video.author_short_id || video.video_author_short_id,
        fallbackTitle: product.name
      }, out.length));
    }
  }
  return out;
}

function parseCompeteProductFlow(json) {
  const raw = json.data !== undefined ? json.data : json;
  const list = Array.isArray(raw) ? raw : [];
  const first = list.find(isObject) || (isObject(raw) ? raw : {});
  const rows = asArray(first.child_rows).length
    ? first.child_rows
    : firstArray(first, ['child_rows', 'rows', 'list', 'data']);
  return rows.map((row, index) => {
    if (!isObject(row)) return null;
    const base = deepGet(row, 'base_info.video_base_info')
      || (isObject(row.video_base_info) ? row.video_base_info : row);
    const author = isObject(base.author_info) ? base.author_info : (isObject(row.author_info) ? row.author_info : {});
    return makeItem({
      video: base,
      base: author,
      row,
      rank: author.author_type !== undefined ? author.author_type : row.rank,
      sourceId: author.author_id,
      author: author.author_nick_name || author.nick_name || author.author_name,
      aweme: author.aweme_id || author.short_id,
      cover: base.video_image || author.author_logo,
      fallbackTitle: author.author_nick_name || base.video_title
    }, index);
  }).filter(Boolean);
}

/**
 * 直播榜详情页的「短视频引流数据」（/compass_api/shop/live/compete_room/drainage_video_list）。
 * 结构同统一表格：data.module_data.compete_room_drainage_video_list.compass_general_table_value.data，
 * 行里 cell_info.video.video 是视频对象。页面截图里这一列标题就是「短视频」，
 * 所以这里按视频列表处理（复制链接、点封面跳转都能用）。
 */
function parseCompeteRoomVideo(json) {
  const data = isObject(json.data) ? json.data : json;
  const moduleKeys = ['compete_room_drainage_video_list', 'CompeteRoomDrainageVideoList'];
  let rows = [];
  for (const key of moduleKeys) {
    const table = deepGet(data, 'module_data.' + key + '.compass_general_table_value.data');
    if (Array.isArray(table) && table.length) {
      rows = table;
      break;
    }
    const module = deepGet(data, 'module_data.' + key);
    const alt = firstArray(module, ['data', 'list', 'rows', 'data_list', 'table_data']);
    if (alt.length) {
      rows = alt;
      break;
    }
  }
  if (!rows.length) {
    const direct = deepGet(data, 'compete_room_drainage_video_list.compass_general_table_value.data');
    if (Array.isArray(direct)) rows = direct;
  }
  return rows.map((row, index) => {
    if (!isObject(row)) return null;
    const cell = isObject(row.cell_info) ? row.cell_info : row;
    const video = videoHolder(cell.video || cell.video_info || row.video || row);
    const rank = [
      deepGet(cell, 'rank.index_values.value.unit'),
      deepGet(cell, 'rank.index_values.value.value'),
      row.rank
    ].find((value) => value !== undefined);
    return makeItem({
      video,
      base: cell,
      row,
      rank,
      sourceId: video.author_id || (video.author && video.author.author_id),
      author: (video.author && (video.author.nick_name || video.author.author_name))
        || video.author_name || video.video_author_name,
      aweme: (video.author && video.author.short_id) || video.video_author_short_id,
      cover: video.video_cover || video.video_img || video.video_image,
      fallbackTitle: (video.author && video.author.nick_name) || video.video_author_name
    }, index);
  }).filter(Boolean);
}

const PARSERS = {
  'video-rank': parseVideoRank,
  'bring-good-flow': parseBringGoodFlow,
  'mall-market-rank': parseMallMarketRank,
  'product-short-video-rank': parseProductRank,
  'product-video-bring-good': parseProductRank,
  'compete-product-flow': parseCompeteProductFlow,
  'compete-room-video': parseCompeteRoomVideo
};

/**
 * 解析一个榜单接口响应。
 * @param {string} url 请求地址
 * @param {object|string} json 响应 JSON（字符串也接受）
 * @returns {null|{key:string, kind:string, name:string, items:object[], error?:string}}
 *   不是榜单接口返回 null；是榜单接口但数据异常时返回 items 为空的对象。
 */
function parseRankResponse(url, json) {
  const endpoint = classify(url);
  if (!endpoint) return null;
  const parser = PARSERS[endpoint.kind];
  let body = json;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      return { key: endpoint.path, kind: endpoint.kind, name: endpoint.name, items: [], error: '响应不是 JSON' };
    }
  }
  let items = [];
  let error = '';
  try {
    if (parser && (isObject(body) || Array.isArray(body))) items = parser(body) || [];
  } catch (e) {
    items = [];
    error = (e && e.message) || '解析失败';
  }
  // 同一响应里按 key 去重，保留第一次出现的记录
  const seen = new Map();
  for (const item of items) {
    if (item && !seen.has(item.key)) seen.set(item.key, item);
  }
  const result = {
    key: endpoint.path,
    kind: endpoint.kind,
    name: endpoint.name,
    items: Array.from(seen.values())
  };
  if (error) result.error = error;
  return result;
}

module.exports = {
  parseRankResponse,
  makeItem,
  toRank,
  rankValue,
  normalizeUrl,
  dateTextFrom,
  asNumber
};