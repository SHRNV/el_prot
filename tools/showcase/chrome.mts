// Chrome без окна по протоколу DevTools — без зависимостей (WebSocket встроен в Node ≥ 22).
// Профиль временный: личный профиль браузера не затрагивается.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Page {
  send: (method: string, params?: object) => Promise<any>;
  /** Выполнить выражение на странице; промисы дожидаются. */
  js: <T = any>(expression: string) => Promise<T>;
  goto: (url: string) => Promise<void>;
  /** Дождаться, пока выражение станет истинным. */
  until: (expression: string, timeoutMs?: number) => Promise<void>;
  /** Нажать кнопку по началу её текста. */
  click: (text: string) => Promise<void>;
  shot: (file: string, selector?: string) => Promise<void>;
  /** Сообщения об ошибках страницы. */
  errors: string[];
  close: () => Promise<void>;
}

export async function openChrome(width: number, height: number, scale = 2): Promise<Page> {
  if (!existsSync(CHROME)) throw new Error(`Chrome не найден: ${CHROME} (другой путь — переменная CHROME)`);
  const profile = mkdtempSync(join(tmpdir(), 'el-prot-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  await sleep(100);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });

  let id = 0;
  const waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  const errors: string[] = [];
  const send: Page['send'] = (method, params = {}) => new Promise((ok, fail) => {
    waiting.set(++id, { ok, fail });
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.fail(new Error(m.error.message)); else w?.ok(m.result);
    } else if (m.method === 'Page.javascriptDialogOpening') {
      void send('Page.handleJavaScriptDialog', { accept: true });
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push(m.params.args.map((a: any) => a.value ?? a.description).join(' '));
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  const js: Page['js'] = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until: Page['until'] = async (expression, timeoutMs = 15000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await js(`!!(${expression})`).catch(() => false)) return;
      await sleep(100);
    }
    throw new Error(`Не дождались: ${expression}`);
  };
  const find = (text: string) => `[...document.querySelectorAll('button, label, summary')].find((b) => b.offsetParent && b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  return {
    send, js, until, errors,
    goto: async (url) => { await send('Page.navigate', { url }); await sleep(300); await until(`document.readyState === 'complete' && document.querySelector('.top, .sheet, svg')`); },
    click: async (text) => { await until(find(text)); await js(`${find(text)}.click()`); await sleep(250); },
    shot: async (file, selector) => {
      const clip = selector
        ? await js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, scale: 1 }; })()`)
        : undefined;
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!clip, ...(clip ? { clip } : {}) });
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    close: async () => {
      ws.close();
      await new Promise((r) => { proc.once('exit', r); proc.kill(); });
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
