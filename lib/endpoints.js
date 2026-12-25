/**
 * 罗盘榜单接口清单与请求参数解析（纯函数，供主进程和单元测试使用）。
 *
 * 接口路径来自原「抖音罗盘工具」（Electron 版 app/xhr.js）的 ENDPOINTS；
 * 这里只做 URL 识别、榜单名和页码提取，不依赖 Electron。
 */

'use strict';

const ENTITY_BY_REF = '/compass_api/shop/common/market/entity_by_ref';

/** 页面自己会请求的榜单接口；顺序也是界面上榜单下拉框的默认顺序 */
const RANK_ENDPOINTS = [
  {
    path: '/compass_api/author/video_rank/rank_list',
    kind: 'video-rank',
    name: '视频榜'
  },
  {
    path: '/compass_api/shop/video/video_rank/bring_good_flow_hot_v2',
    kind: 'bring-good-flow',
    name: '短视频带货榜'
  },
  {
    path: '/compass_api/shop/mall/market/common_rank',
    kind: 'mall-market-rank',
    name: '商城榜单'
  },
  {
    path: '/compass_api/author/product/douyin_prod_rank/short_video_rank',
    kind: 'product-short-video-rank',
    name: '商品短视频榜'
  },
  {
    path: '/compass_api/shop/product/product_rank/video_bring_good',
    kind: 'product-video-bring-good',
    name: '商品视频带货榜'
  },
  {
    path: '/compass_api/shop/product/compete_product_detail/flow_source/flow_source',
    kind: 'compete-product-flow',
    name: '竞品商品流量来源'
  },
  {
    // 直播榜详情页（/shop/chance/rank-live/detail）的「短视频引流数据」表格
    path: '/compass_api/shop/live/compete_room/drainage_video_list',
    kind: 'compete-room-video',
    name: '直播榜·短视频引流'
  }
];

/** 原始程序里用 includes 匹配，这里保持一致，兼容带前缀 / 查询串的地址 */
function isRankUrl(url) {
  const s = String(url || '');
  return !!s && RANK_ENDPOINTS.some((item) => s.includes(item.path));
}

/** 返回接口定义；不是榜单接口时返回 null */
function classify(url) {
  const s = String(url || '');
  if (!s) return null;
  return RANK_ENDPOINTS.find((item) => s.includes(item.path)) || null;
}

function isEntityByRefUrl(url) {
  return String(url || '').includes(ENTITY_BY_REF);
}

function pathOf(url) {
  const s = String(url || '');
  const i = s.indexOf('?');
  return i >= 0 ? s.slice(0, i) : s;
}

/**
 * 从请求地址或请求体里取页码。
 * 取不到时返回 null，表示这个接口一次返回全部（原程序的判断方式）。
 */
function getPageNo(url, body) {
  try {
    const parsed = new URL(String(url || ''), 'https://compass.jinritemai.com/');
    const value = parsed.searchParams.get('page_no') || parsed.searchParams.get('page');
    if (value) return parseInt(value, 10) || 1;
  } catch (e) { /* 非法地址，看请求体 */ }

  if (body) {
    try {
      const json = typeof body === 'string' ? JSON.parse(body) : body;
      const value = json.page_no || json.page
        || (json.pagination && json.pagination.page_no);
      if (value) return parseInt(value, 10) || 1;
    } catch (e) { /* 请求体不是 JSON */ }
  }
  return null;
}

module.exports = {
  ENTITY_BY_REF,
  RANK_ENDPOINTS,
  isRankUrl,
  classify,
  isEntityByRefUrl,
  pathOf,
  getPageNo
};