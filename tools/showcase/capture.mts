// Скриншоты, пример PDF и кадры ролика для README — снимаются с работающего приложения.
//
//   npm run web                                  # в одном терминале
//   node tools/showcase/capture.mts              # всё: demo (готовый проект) и path (путь по шагам)
//   node tools/showcase/capture.mts demo
//   PLAN=datasets/synth/L05-color.png OUT=/tmp/try node tools/showcase/capture.mts path   # примерить другой план
//   .venv/bin/python tools/showcase/gif.py       # кадры → docs/images/demo.gif
//
// Для path нужна модель зрения в LM Studio (см. README); план — из своего синтетического набора.

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openChrome, sleep } from './chrome.mts';

const ROOT = resolve(import.meta.dirname, '../..');
const URL_ = process.env.APP_URL ?? 'http://localhost:5173/';
const IMAGES = resolve(ROOT, process.env.OUT ?? 'docs/images');
const DEMO = join(ROOT, 'docs/demo');
const FRAMES = process.env.OUT ? join(IMAGES, 'frames') : join(ROOT, 'packages/engine/out/frames');
const PLAN = resolve(ROOT, process.env.PLAN ?? 'datasets/synth/L03-developer.png');
const only = process.argv[2];

/** Готовый демо-проект: редактор, щит, листы, PDF. */
async function demo(): Promise<void> {
  const p = await openChrome(1440, 900);
  try {
    await p.goto(`${URL_}?demo`);
    await p.click('В редактор');
    await p.click('Номера');
    await p.click('Номера');
    await p.click('Точки');
    await sleep(400);
    await p.shot(join(IMAGES, 'editor.png'));
    await p.click('Трассы');
    await p.click('Pro');
    await p.click('Щит');
    await sleep(400);
    await p.shot(join(IMAGES, 'panel.png'));

    // PDF — той же кнопкой, что у пользователя.
    const dl = join(FRAMES, '../pdf');
    rmSync(dl, { recursive: true, force: true });
    mkdirSync(dl, { recursive: true });
    await p.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
    await p.click('Скачать PDF');
    const ready = () => readdirSync(dl).find((f) => f.endsWith('.pdf'));
    for (let i = 0; i < 600 && !ready(); i++) await sleep(100);
    if (!ready()) throw new Error('PDF не скачался');
    await sleep(300);
    copyFileSync(join(dl, ready()!), join(DEMO, 'el_prot-demo.pdf'));

    // Листы — по отдельности, из того же HTML.
    await p.click('Листы проекта');
    await p.until(`document.querySelector('iframe')?.contentDocument?.querySelectorAll('svg.a3').length > 5`);
    await p.js(`(async () => {
      const html = document.querySelector('iframe').srcdoc;
      document.open(); document.write(html); document.close();
    })()`);
    await p.until(`document.querySelectorAll('svg.a3').length > 5`);
    await p.js('document.fonts.ready.then(() => true)');
    await sleep(800);
    const titles: Record<string, string> = { 'sheet-light': 'План расположения светильников', 'sheet-power': 'План расположения розеток', 'sheet-routes': 'План прокладки', 'sheet-walls': 'Гостиная. Развёртки', 'sheet-panel': 'Щит квартирный' };
    for (const [id, title] of Object.entries(titles)) {
      const ok = await p.js(`(() => { const s = [...document.querySelectorAll('svg.a3')].find((x) => [...x.querySelectorAll('text')].slice(0, 40).some((t) => t.textContent.startsWith(${JSON.stringify(title)}))); if (s) s.id = ${JSON.stringify(id)}; return !!s; })()`);
      if (!ok) throw new Error(`Нет листа «${title}»`);
      await p.shot(join(IMAGES, `${id}.png`), `#${id}`);
    }
  } finally {
    if (p.errors.length) console.log('demo, ошибки страницы:', p.errors);
    await p.close();
  }
}

/** Путь пользователя: картинка → распознавание → помещения → мебель → анкета → проект. */
async function path(): Promise<void> {
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  const p = await openChrome(1280, 800, 1.5);
  let n = 0;
  const frame = async (name: string) => { await sleep(500); await p.shot(join(FRAMES, `${String(++n).padStart(2, '0')}-${name}.png`)); };
  try {
    await p.goto(URL_);
    await p.js(`localStorage.setItem('el-prot:onboarding:v1', 'done')`);
    await p.goto(URL_);
    await frame('start');
    await p.click('Новый проект');
    const { root } = await p.send('DOM.getDocument');
    const { nodeId } = await p.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][accept*=".dxf"]' });
    await p.send('DOM.setFileInputFiles', { nodeId, files: [PLAN] });
    await p.click('Далее: распознавание');
    await frame('plan');
    await p.click('Распознать план');
    await frame('agents');
    await p.until(`[...document.querySelectorAll('button')].some((b) => b.textContent.startsWith('Далее: мебель'))`, 180000);
    await frame('rooms');
    copyFileSync(join(FRAMES, `0${n}-rooms.png`), join(IMAGES, 'recognition.png'));
    await p.click('Далее: мебель');
    await frame('furnish');
    await p.click('Далее: правка мебели');
    await p.click('Далее: анкета');
    await sleep(3200); // подсветка новых точек гаснет
    await frame('brief');
    copyFileSync(join(FRAMES, `0${n}-brief.png`), join(IMAGES, 'brief.png'));
    await p.click('Далее: проект');
    await frame('result');
    await p.click('Листы проекта');
    await p.until(`document.querySelector('iframe')?.contentDocument?.querySelectorAll('svg.a3').length > 5`);
    await p.js(`(() => { const d = document.querySelector('iframe').contentDocument; d.querySelectorAll('svg.a3')[2].scrollIntoView(); })()`);
    await sleep(700);
    await frame('sheets');
  } finally {
    if (p.errors.length) console.log('path, ошибки страницы:', p.errors);
    await p.close();
  }
}

if (!existsSync(IMAGES)) mkdirSync(IMAGES, { recursive: true });
mkdirSync(DEMO, { recursive: true });
await Promise.all([only !== 'path' && demo(), only !== 'demo' && path()]);
console.log('Готово: docs/images, docs/demo');
