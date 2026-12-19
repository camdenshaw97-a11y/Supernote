'use strict';

/**
 * Draws the morning page (the GET /morning answer) as a one-page PDF the size
 * of the Supernote Nomad's screen, with no packages: plain PDF text in the
 * built-in Helvetica fonts, so it stays sharp on e-ink and the file is tiny.
 *
 *   const pdf = morningPdf({dateLabel, summary, sections, stale}, {stamp: 'Dec 21'});
 */

// Nomad screen: 1404 x 1872 px at 300 ppi = 4.68 x 6.24 in.
const PAGE_W = 337;
const PAGE_H = 449;
const MARGIN = 20;

// Helvetica advance widths (1/1000 em) for characters 32..126 (Adobe AFM).
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

// Characters outside ASCII that WinAnsiEncoding has, with their byte and width.
const EXTRA = {
  '•': [0x95, 350], '·': [0xb7, 278], '…': [0x85, 1000], '‘': [0x91, 222], '’': [0x92, 222],
  '“': [0x93, 333], '”': [0x94, 333], '–': [0x96, 556], '—': [0x97, 1000], 'é': [0xe9, 556],
  'ñ': [0xf1, 556], '×': [0xd7, 584],
};

function charWidth(ch, bold) {
  const code = ch.charCodeAt(0);
  let w = code >= 32 && code <= 126 ? HELV[code - 32] : EXTRA[ch] ? EXTRA[ch][1] : 556;
  // Helvetica-Bold runs about 6% wider; close enough for wrapping.
  return bold ? w * 1.06 : w;
}

function textWidth(text, size, bold) {
  let w = 0;
  for (const ch of String(text)) {
    w += charWidth(ch, bold);
  }
  return (w * size) / 1000;
}

/** A PDF string literal in WinAnsi bytes: (escaped text). */
function pdfString(text) {
  let out = '';
  for (const ch of String(text)) {
    const code = ch.charCodeAt(0);
    let byte;
    if (code >= 32 && code <= 126) {
      byte = code;
    } else if (EXTRA[ch]) {
      byte = EXTRA[ch][0];
    } else {
      byte = 63; // ?
    }
    if (byte === 40 || byte === 41 || byte === 92) {
      out += `\\${String.fromCharCode(byte)}`;
    } else if (byte > 126) {
      out += `\\${byte.toString(8).padStart(3, '0')}`;
    } else {
      out += String.fromCharCode(byte);
    }
  }
  return `(${out})`;
}

/** Breaks text into lines no wider than maxWidth points. A word too long for a line is cut. */
function wrap(text, size, bold, maxWidth) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (!line || textWidth(next, size, bold) <= maxWidth) {
      line = next;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines.map(l => {
    if (textWidth(l, size, bold) <= maxWidth) {
      return l;
    }
    let cut = l;
    while (cut.length > 1 && textWidth(`${cut}…`, size, bold) > maxWidth) {
      cut = cut.slice(0, -1);
    }
    return `${cut.trimEnd()}…`;
  });
}

/**
 * Lays the page out at a given scale. Returns {ops, bottom}: drawing commands
 * (in PDF coordinates, y up) and how far down the content reached.
 */
function layout(page, stamp, scale) {
  const s = n => n * scale;
  const ops = [];
  const left = MARGIN;
  const right = PAGE_W - MARGIN;
  const width = right - left;
  let y = PAGE_H - MARGIN; // top of the next line
  const text = (str, x, size, bold) => {
    y -= size;
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size.toFixed(2)} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(str)} Tj ET`);
  };
  const rule = (weight = 0.6) => {
    ops.push(`${weight} w ${left} ${y.toFixed(2)} m ${right} ${y.toFixed(2)} l S`);
  };

  const label = String(page.dateLabel || '').trim();
  const titleSize = s(17);
  for (const line of wrap(label ? `Morning · ${label}` : 'Morning', titleSize, true, width)) {
    text(line, left, titleSize, true);
    y -= s(3);
  }
  const subtitle = page.stale
    ? `From ${label}. Today's page isn't ready yet.`
    : String(page.summary || '').trim();
  if (subtitle) {
    y -= s(3);
    for (const line of wrap(subtitle, s(10), false, width)) {
      text(line, left, s(10), false);
      y -= s(2.5);
    }
  }
  y -= s(6);
  rule(0.8);
  y -= s(8);

  const sections = Array.isArray(page.sections) ? page.sections : [];
  const shown = sections.length > 0 ? sections : [{title: 'Today', points: ['Nothing waiting on you.']}];
  const pointSize = s(9.6);
  const bullet = '•  ';
  const indent = textWidth(bullet, pointSize, false);
  for (const section of shown) {
    const points = (Array.isArray(section.points) ? section.points : []).map(p => String(p ?? '').trim()).filter(Boolean);
    if (points.length === 0) {
      continue;
    }
    text(String(section.title || '').toUpperCase(), left, s(7.6), true);
    y -= s(4.5);
    for (const point of points) {
      const lines = wrap(point, pointSize, false, width - indent);
      lines.forEach((line, i) => {
        if (i === 0) {
          ops.push(`BT /F1 ${pointSize.toFixed(2)} Tf ${left.toFixed(2)} ${(y - pointSize).toFixed(2)} Td ${pdfString('•')} Tj ET`);
        }
        text(line, left + indent, pointSize, false);
        y -= s(3.4);
      });
      y -= s(1.2);
    }
    y -= s(6);
  }

  const footSize = s(6.5);
  y -= s(2);
  text(`Morning page${stamp ? `, ${stamp}` : ''}`, left, footSize, false);
  return {ops, bottom: y};
}

/** The page as a PDF Buffer. Shrinks the type (down to 70%) rather than run off the page. */
function morningPdf(page, {stamp = ''} = {}) {
  let scale = 1;
  let drawn = layout(page, stamp, scale);
  while (drawn.bottom < MARGIN && scale > 0.7) {
    scale = Math.max(0.7, scale * 0.95);
    drawn = layout(page, stamp, scale);
  }
  const content = `0 g 0 G\n${drawn.ops.join('\n')}\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`,
    `<< /Title ${pdfString(`Morning page ${page.date || ''}`.trim())} /Producer (Nomad Bridge relay) >>`,
  ];
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    out += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return {pdf: Buffer.from(out, 'latin1'), scale, overflow: drawn.bottom < MARGIN};
}

module.exports = {morningPdf, textWidth, wrap, PAGE_W, PAGE_H};
