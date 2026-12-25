/**
 * 抖音视频链接拼装、去重与按排名排序（纯函数）。
 *
 * 规则与原程序一致：只拼 https://www.douyin.com/video/<video_id>；
 * 复制时同一 video_id 只保留排名最靠前的一条。
 */

'use strict';

const VIDEO_BASE = 'https://www.douyin.com/video/';

/** 只接受纯数字的视频 ID，避免把 video_ref 之类的字符串拼进链接 */
function videoUrl(videoId) {
  const id = String(videoId === null || videoId === undefined ? '' : videoId).trim();
  return /^\d+$/.test(id) ? VIDEO_BASE + id : '';
}

function rankValue(item) {
  const n = typeof item.rank === 'number' ? item.rank : Number(item.rank);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/** 按排名升序；界面按店铺分类展示时传 order，直接用展示顺序 */
function sortItems(items) {
  const list = Array.isArray(items) ? items : [];
  const orderOf = (item) => {
    const n = item && item.order;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  };
  const byOrder = list.length > 0 && list.every((item) => orderOf(item) !== null);
  return list
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (byOrder
      ? orderOf(a.item) - orderOf(b.item)
      : rankValue(a.item) - rankValue(b.item)) || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * 从一批记录里取出去重后的视频链接。
 * @param {object[]} items 榜单记录（含 videoId）
 * @returns {{links:string[], items:object[], text:string, duplicates:number, missing:number}}
 *   missing 是没有可用 video_id 的记录数（只有 video_ref 的需要先解析）
 */
function collectLinks(items) {
  const sorted = sortItems(items);
  const seen = new Set();
  const picked = [];
  const links = [];
  let duplicates = 0;
  let missing = 0;
  for (const item of sorted) {
    if (!item || typeof item !== 'object') continue;
    const url = videoUrl(item.videoId);
    if (!url) {
      missing += 1;
      continue;
    }
    if (seen.has(item.videoId)) {
      duplicates += 1;
      continue;
    }
    seen.add(item.videoId);
    picked.push(item);
    links.push(url);
  }
  return { links, items: picked, text: links.join('\n'), duplicates, missing };
}

module.exports = { VIDEO_BASE, videoUrl, sortItems, rankValue, collectLinks };