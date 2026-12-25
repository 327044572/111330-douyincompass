/**
 * 榜单时间范围过滤（纯函数）。
 *
 * 接口有时会带 stat_date / publish_time 等日期字段；界面上的「今天 / 近 7 天 /
 * 近 30 天」按这些字段过滤。没有日期字段的记录在任何范围下都保留，避免把
 * 接口本来就不返回日期的榜单整页藏掉。
 */

'use strict';

const RANGES = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' }
];

const RANGE_VALUES = RANGES.map((item) => item.value);

function isValidRange(value) {
  return RANGE_VALUES.includes(String(value || ''));
}

function parseDay(text) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(text || '').trim());
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(date.getTime())) return null;
  if (date.getFullYear() !== Number(m[1]) || date.getMonth() !== Number(m[2]) - 1
    || date.getDate() !== Number(m[3])) return null;
  return date;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/**
 * 一条记录是否在范围内。
 * @param {object} item { date: 'YYYY-MM-DD' | '' }
 * @param {string} range all / today / 7d / 30d
 * @param {Date} [now]
 */
function inRange(item, range, now) {
  const value = String(range || 'all');
  if (!isValidRange(value) || value === 'all') return true;
  const day = parseDay(item && item.date);
  if (!day) return true;
  const today = startOfDay(now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date());
  const days = value === 'today' ? 0 : value === '7d' ? 6 : 29;
  const from = addDays(today, -days);
  return day.getTime() >= from.getTime() && day.getTime() <= today.getTime();
}

/**
 * @returns {{items:object[], total:number, shown:number, dated:number, undated:number}}
 */
function filterByRange(items, range, now) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  let dated = 0;
  let undated = 0;
  for (const item of list) {
    if (parseDay(item && item.date)) dated += 1;
    else undated += 1;
    if (inRange(item, range, now)) out.push(item);
  }
  return { items: out, total: list.length, shown: out.length, dated, undated };
}

module.exports = { RANGES, RANGE_VALUES, isValidRange, inRange, filterByRange, parseDay };