// Выгрузка листов проекта в векторный PDF (A3 альбомный) прямо в браузере.
// Листы — SVG со стилями через CSS-классы; svg2pdf классы не читает, поэтому сначала
// переносим вычисленные стили в атрибуты, затем рисуем каждый лист на своей странице.

import { jsPDF } from 'jspdf';
import 'svg2pdf.js';

const FONT = 'PTSansNarrow';
const STYLE_PROPS = [
  'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin',
  'font-size', 'font-weight', 'font-style', 'text-anchor', 'opacity', 'fill-opacity', 'stroke-opacity',
] as const;

async function fontBase64(url: string): Promise<string> {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

function loadFrame(html: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:1600px;height:1200px;visibility:hidden';
    f.onload = () => resolve(f);
    f.srcdoc = html;
    document.body.appendChild(f);
  });
}

/** Копия SVG, где каждый элемент несёт свои вычисленные стили атрибутами. */
function inlineStyles(src: SVGSVGElement, win: Window): SVGSVGElement {
  const clone = src.cloneNode(true) as SVGSVGElement;
  const a = [src, ...Array.from(src.querySelectorAll('*'))];
  const b = [clone, ...Array.from(clone.querySelectorAll('*'))];
  a.forEach((el, i) => {
    const target = b[i] as Element;
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none') {
      target.setAttribute('display', 'none');
      return;
    }
    for (const prop of STYLE_PROPS) {
      let v = cs.getPropertyValue(prop);
      if (!v) continue;
      if (prop === 'stroke-width' || prop === 'font-size') v = v.replace('px', '');
      if (prop === 'stroke-dasharray' && v !== 'none') v = v.replace(/px/g, '');
      target.setAttribute(prop, v);
    }
    if (el.tagName === 'text' || el.tagName === 'tspan') target.setAttribute('font-family', FONT);
    target.removeAttribute('class');
  });
  clone.removeAttribute('style');
  return clone;
}

export async function exportPdf(
  html: string, filename: string, onProgress?: (done: number, total: number) => void, as: 'save' | 'blob' = 'save',
): Promise<Blob | void> {
  const frame = await loadFrame(html);
  try {
    const win = frame.contentWindow!;
    const doc = frame.contentDocument!;
    await doc.fonts?.ready;
    const sheets = Array.from(doc.querySelectorAll<SVGSVGElement>('svg.a3'));
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true });
    const [regular, bold] = await Promise.all([
      fontBase64(`${import.meta.env.BASE_URL}fonts/PT_Sans-Narrow-Web-Regular.ttf`),
      fontBase64(`${import.meta.env.BASE_URL}fonts/PT_Sans-Narrow-Web-Bold.ttf`),
    ]);
    pdf.addFileToVFS('PTSansNarrow-Regular.ttf', regular);
    pdf.addFont('PTSansNarrow-Regular.ttf', FONT, 'normal');
    pdf.addFileToVFS('PTSansNarrow-Bold.ttf', bold);
    pdf.addFont('PTSansNarrow-Bold.ttf', FONT, 'bold');
    pdf.setFont(FONT, 'normal');
    pdf.setProperties({ title: filename.replace(/\.pdf$/, ''), creator: 'el_prot' });

    const holder = doc.createElement('div');
    doc.body.appendChild(holder);
    for (let i = 0; i < sheets.length; i++) {
      if (i > 0) pdf.addPage('a3', 'landscape');
      const svg = inlineStyles(sheets[i]!, win);
      holder.replaceChildren(svg);
      await pdf.svg(svg, { x: 0, y: 0, width: 420, height: 297 });
      onProgress?.(i + 1, sheets.length);
    }
    if (as === 'blob') return pdf.output('blob');
    pdf.save(filename);
  } finally {
    frame.remove();
  }
}
