/**
 * Browser Notification helper for MH Wallet v2 (Section 6).
 * - Requests permission ONLY when the user explicitly enables notifications
 * - Fires a notification after a save that crosses a budget limit
 * - Never promises scheduled background reminders when the app is closed
 */

import { BUDGET_STATUS, evaluateAllBudgets } from '../core/budget.js';
import { getCycleForDate } from '../core/cycle.js';
import { todayStr } from '../core/dates.js';
import { formatMoney } from '../core/money.js';

export function isNotificationSupported() {
  return typeof globalThis.Notification !== 'undefined';
}

export async function requestNotificationsOnToggle(repo, enable) {
  if (!enable) {
    await repo.setMeta('notificationsEnabled', false);
    return { enabled: false, permission: isNotificationSupported() ? Notification.permission : 'unsupported' };
  }
  if (!isNotificationSupported()) {
    return { enabled: false, permission: 'unsupported' };
  }
  const permission = Notification.permission === 'granted'
    ? 'granted'
    : await Notification.requestPermission();
  const granted = permission === 'granted';
  await repo.setMeta('notificationsEnabled', granted);
  return { enabled: granted, permission };
}

/**
 * Checks if a newly saved expense crossed a budget limit and shows a notification
 * (only if notifications are enabled & granted) and refreshes the app icon badge.
 */
export async function notifyIfLimitCrossed(repo, savedRecord) {
  if (!savedRecord || savedRecord.type !== 'expense') return;

  const [settings, budgets, records, enabled] = await Promise.all([
    repo.getSettings(),
    repo.list('budgets'),
    repo.list('records'),
    repo.getMeta('notificationsEnabled', false),
  ]);

  const today = todayStr();
  const cycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const summary = evaluateAllBudgets(budgets, cycle, records, today, settings);

  // Update app icon badge where supported
  try {
    if (summary.alerts.length > 0 && typeof navigator?.setAppBadge === 'function') {
      navigator.setAppBadge(summary.alerts.length);
    } else if (summary.alerts.length === 0 && typeof navigator?.clearAppBadge === 'function') {
      navigator.clearAppBadge();
    }
  } catch {
    // Ignore unsupported badge API
  }

  if (!enabled || !isNotificationSupported() || Notification.permission !== 'granted') return;

  const affected = summary.items.find(
    (it) =>
      (it.version.categoryIds || []).includes(savedRecord.categoryId) &&
      (it.status === BUDGET_STATUS.OVER_CYCLE || it.status === BUDGET_STATUS.OVER_TODAY)
  );
  if (!affected) return;

  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const body =
    affected.status === BUDGET_STATUS.OVER_CYCLE
      ? `${affected.name} is ${fmt(affected.overCycleBy)} over its cycle limit.`
      : `${affected.name} is ${fmt(affected.overTodayBy)} over today's allowance.`;

  try {
    new Notification('MH Wallet budget alert', {
      body,
      icon: './app-icons/icon-192.png',
    });
  } catch {
    // Ignore if Notification constructor requires SW in certain mobile browsers
  }
}
