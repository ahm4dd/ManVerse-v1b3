// From EzSolver (MIT, (c) 2026 ismoiloff), TypeScript port.
/**
 * Render a Turnstile widget on a page and wait for its token.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "./chrome.ts";

const ERROR_DESCRIPTIONS: Record<string, string> = {
  "110100": "Invalid sitekey",
  "110110": "Sitekey not found",
  "110200": "Domain not authorized for this sitekey",
  "110600": "Challenge timed out",
  "110620": "Interaction timed out",
  "200500": "Turnstile iframe failed to load",
};

interface State {
  token?: string;
  error?: string | number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Clean HTML, halt background network activity, intercept attachShadow and render the widget.
const setupScript = (sitekey: string) => `
(() => {
    window.stop();
    document.body.innerHTML = '';
    window._tsToken = null;
    window._tsError = null;

    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(init) {
        const root = origAttach.call(this, { ...init, mode: 'open' });
        window._tsShadowRoot = root;
        return root;
    };

    const wrap = document.createElement('div');
    wrap.id = '_ts_box';
    wrap.style = 'position:fixed;top:20px;left:20px;z-index:2147483647;';
    document.body.appendChild(wrap);

    window._tsLoad = function () {
        turnstile.render('#_ts_box', {
            sitekey: ${JSON.stringify(sitekey)},
            callback: function(token) { window._tsToken = token; },
            'error-callback': function(code) { window._tsError = code; }
        });
    };

    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=_tsLoad&render=explicit';
    s.async = true;
    document.head.appendChild(s);
})();
`;

const STATE_SCRIPT = `
(() => {
    if (window._tsError) return {error: window._tsError};
    if (window._tsToken) return {token: window._tsToken};
    const inp = document.querySelector('#_ts_box [name="cf-turnstile-response"]');
    if (inp && inp.value) return {token: inp.value};
    return {};
})()
`;

const IFRAME_RECT_SCRIPT = `
(() => {
    let f = null;
    if (window._tsShadowRoot) {
        f = window._tsShadowRoot.querySelector('iframe');
    }
    if (!f) {
        for (const el of document.querySelectorAll('iframe')) {
            const src = el.src || el.getAttribute('src') || '';
            if (src.includes('challenges.cloudflare.com')) { f = el; break; }
        }
    }
    if (f) {
        const r = f.getBoundingClientRect();
        if (r.width > 50 && r.height > 20) return {x: r.x, y: r.y, w: r.width, h: r.height};
    }
    return null;
})()
`;

const uniform = (min: number, max: number) => min + Math.random() * (max - min);

function tokenFrom(state: State | null): string | null {
  if (state?.error) {
    const code = String(state.error);
    const description = ERROR_DESCRIPTIONS[code] ?? "Unknown Turnstile error";
    throw new Error(`Cloudflare Turnstile error ${code}: ${description}`);
  }
  return state?.token || null;
}

async function click(page: Page, rect: Rect | null): Promise<void> {
  const cx = (rect ? rect.x : 20) + 28 + uniform(-3, 3);
  const cy = (rect ? rect.y + rect.h / 2 : 20 + 32) + uniform(-3, 3);
  const target = rect ? "Cloudflare iframe" : "widget position";
  console.log(`[solver] clicking ${target} at (${cx.toFixed(0)}, ${cy.toFixed(0)})`);
  await page.mouseMove(cx - 80, cy - 20);
  await sleep(uniform(150, 250));
  await page.mouseMove(cx, cy);
  await sleep(uniform(80, 150));
  await page.mouseClick(cx, cy);
}

export async function solveOnPage(
  page: Page,
  sitekey: string,
  siteurl: string,
  timeout = 45,
): Promise<string> {
  await page.goto(siteurl);
  await page.evaluate(setupScript(sitekey));

  const readState = () => page.evaluate<State | null>(STATE_SCRIPT);
  const readRect = () => page.evaluate<Rect | null>(IFRAME_RECT_SCRIPT);

  const deadline = Date.now() + timeout * 1000;
  let rect: Rect | null = null;

  // Wait up to 5s for token or iframe to appear
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    const token = tokenFrom(await readState());
    if (token) return token;
    rect = await readRect();
    if (rect) break;
  }

  let clicks = 0;
  let lastClick = 0;
  while (Date.now() < deadline) {
    const token = tokenFrom(await readState());
    if (token) return token;

    if (clicks < 4 && (clicks === 0 || Date.now() - lastClick > 6000)) {
      rect = (await readRect()) ?? rect;
      await click(page, rect);
      lastClick = Date.now();
      clicks++;
      await sleep(800);
      rect = (await readRect()) ?? rect;
      continue;
    }

    await sleep(300);
  }

  const token = tokenFrom(await readState());
  if (token) return token;
  throw new Error(`Turnstile token not obtained within ${timeout}s`);
}
