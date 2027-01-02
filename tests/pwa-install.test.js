import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PWA_DISMISS_COOLDOWN_MS,
  detectInstallPlatform,
  getInstallInstructions,
  isStandaloneMode,
  shouldShowAutoInstallPrompt,
} from '../js/ui/pwa-install.js';

describe('pwa-install.js — standalone detection, platform guides, and popup eligibility', () => {
  it('detects standalone / installed PWA modes accurately', () => {
    const makeWin = ({ standaloneNav = false, matches = [], referrer = '' } = {}) => ({
      navigator: { standalone: standaloneNav },
      matchMedia: (q) => ({ matches: matches.includes(q) }),
      document: { referrer },
    });

    assert.equal(isStandaloneMode(makeWin()), false);
    assert.equal(isStandaloneMode(makeWin({ standaloneNav: true })), true);
    assert.equal(isStandaloneMode(makeWin({ matches: ['(display-mode: standalone)'] })), true);
    assert.equal(isStandaloneMode(makeWin({ matches: ['(display-mode: minimal-ui)'] })), true);
    assert.equal(isStandaloneMode(makeWin({ matches: ['(display-mode: fullscreen)'] })), true);
    assert.equal(isStandaloneMode(makeWin({ referrer: 'android-app://com.example.unspent' })), true);
  });

  it('detects install instruction profiles for iOS, desktop Safari, Firefox, and Chromium/other', () => {
    assert.equal(detectInstallPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }), 'ios');
    assert.equal(detectInstallPlatform({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), 'ios');
    assert.equal(detectInstallPlatform({ userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15' }), 'safari-desktop');
    assert.equal(detectInstallPlatform({ userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0' }), 'firefox');
    assert.equal(detectInstallPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36' }), 'other');

    for (const p of ['ios', 'safari-desktop', 'firefox', 'other']) {
      const guide = getInstallInstructions(p);
      assert.ok(guide.title.length > 0);
      assert.ok(Array.isArray(guide.steps) && guide.steps.length >= 2);
    }
  });

  it('respects installed state and 7-day dismissal cooldown for auto popup', () => {
    const now = Date.parse('2027-01-10T12:00:00.000Z');
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
    const eightDaysAgo = new Date(now - PWA_DISMISS_COOLDOWN_MS - 24 * 60 * 60 * 1000).toISOString();

    assert.equal(shouldShowAutoInstallPrompt({ isStandalone: true, installed: false, dismissedAt: null, nowMs: now }), false);
    assert.equal(shouldShowAutoInstallPrompt({ isStandalone: false, installed: true, dismissedAt: null, nowMs: now }), false);
    assert.equal(shouldShowAutoInstallPrompt({ isStandalone: false, installed: false, dismissedAt: twoDaysAgo, nowMs: now }), false);
    assert.equal(shouldShowAutoInstallPrompt({ isStandalone: false, installed: false, dismissedAt: eightDaysAgo, nowMs: now }), true);
    assert.equal(shouldShowAutoInstallPrompt({ isStandalone: false, installed: false, dismissedAt: null, nowMs: now }), true);
  });
});
