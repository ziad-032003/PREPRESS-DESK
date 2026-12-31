/**
 * PREPRESS DESK — charts.js
 * Lightweight, 100% offline vector SVG chart library (zero CDN or external deps).
 * Supports grouped/single Bar charts, Line/Area trend charts, Doughnut charts & horizontal bars.
 * Shows clean empty states when no data exists (never fabricates placeholder values).
 */

import { escapeHtml } from '../core/utilities.js';

export const CHART_PALETTE = [
  '#2563eb', '#0284c7', '#16a34a', '#d97706', '#7c3aed',
  '#dc2626', '#0d9488', '#4f46e5', '#db2777', '#64748b'
];

function niceMax(value) {
  if (!value || value <= 0) return 1;
  if (value <= 4) return Math.ceil(value);
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const frac = value / exp;
  if (frac <= 1.5) return Math.ceil(1.5 * exp);
  if (frac <= 2) return 2 * exp;
  if (frac <= 5) return 5 * exp;
  return 10 * exp;
}

/**
 * Render a responsive SVG single or grouped bar chart.
 * @param {{
 *   labels: string[],
 *   series: Array<{ name: string, color: string, data: number[] }>,
 *   height?: number,
 *   emptyText?: string,
 *   valueFormatter?: (n: number) => string
 * }} config
 */
export function renderBarChartSvg({
  labels = [],
  series = [],
  height = 220,
  emptyText = 'No data in the selected range.',
  valueFormatter = (n) => String(Math.round(n * 10) / 10)
}) {
  const allVals = series.flatMap((s) => s.data || []);
  const hasData = labels.length > 0 && allVals.some((v) => Number(v) > 0);
  if (!hasData) {
    return `<div class="chart-empty">${escapeHtml(emptyText)}</div>`;
  }

  const width = 620;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = niceMax(Math.max(...allVals, 1));
  const ticks = 4;

  const gridLines = [];
  for (let i = 0; i <= ticks; i += 1) {
    const val = (maxVal / ticks) * i;
    const y = padT + innerH - (val / maxVal) * innerH;
    gridLines.push(`
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />
      <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10">${escapeHtml(valueFormatter(val))}</text>
    `);
  }

  const groupW = innerW / labels.length;
  const groupPad = Math.min(18, groupW * 0.22);
  const usableW = Math.max(8, groupW - groupPad);
  const barW = Math.max(4, Math.min(34, usableW / Math.max(1, series.length) - 2));
  const labelStride = labels.length > 14 ? Math.ceil(labels.length / 10) : 1;

  const bars = [];
  const xLabels = [];

  labels.forEach((label, i) => {
    const center = padL + i * groupW + groupW / 2;
    const totalBarsW = series.length * barW + (series.length - 1) * 2;
    const startX = center - totalBarsW / 2;

    series.forEach((ser, si) => {
      const val = Math.max(0, Number(ser.data[i] || 0));
      const bh = (val / maxVal) * innerH;
      const x = startX + si * (barW + 2);
      const y = padT + innerH - bh;
      bars.push(`
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, bh).toFixed(1)}" rx="3" fill="${ser.color || CHART_PALETTE[si % CHART_PALETTE.length]}">
          <title>${escapeHtml(label)} · ${escapeHtml(ser.name)}: ${escapeHtml(valueFormatter(val))}</title>
        </rect>
      `);
    });

    if (i % labelStride === 0 || i === labels.length - 1) {
      xLabels.push(`<text x="${center.toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#64748b" font-size="10">${escapeHtml(String(label).slice(0, 10))}</text>`);
    }
  });

  const legendHtml = series.length > 1
    ? `<div class="chart-legend">${series.map((s, i) => `<span class="chart-legend-item"><span class="chart-legend-dot" style="background:${s.color || CHART_PALETTE[i % CHART_PALETTE.length]};"></span>${escapeHtml(s.name)}</span>`).join('')}</div>`
    : '';

  return `
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Bar chart">
        ${gridLines.join('')}
        <line x1="${padL}" y1="${padT + innerH}" x2="${width - padR}" y2="${padT + innerH}" stroke="#cbd5e1" stroke-width="1" />
        ${bars.join('')}
        ${xLabels.join('')}
      </svg>
      ${legendHtml}
    </div>
  `;
}

/**
 * Render a responsive SVG multi-series line / area trend chart.
 */
export function renderLineChartSvg({
  labels = [],
  series = [],
  height = 220,
  emptyText = 'No trend data in the selected range.',
  valueFormatter = (n) => String(Math.round(n * 10) / 10)
}) {
  const allVals = series.flatMap((s) => s.data || []);
  const hasData = labels.length > 0 && allVals.some((v) => Number(v) > 0);
  if (!hasData) {
    return `<div class="chart-empty">${escapeHtml(emptyText)}</div>`;
  }

  const width = 620;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = niceMax(Math.max(...allVals, 1));
  const ticks = 4;

  const gridLines = [];
  for (let i = 0; i <= ticks; i += 1) {
    const val = (maxVal / ticks) * i;
    const y = padT + innerH - (val / maxVal) * innerH;
    gridLines.push(`
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />
      <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10">${escapeHtml(valueFormatter(val))}</text>
    `);
  }

  const stepX = labels.length > 1 ? innerW / (labels.length - 1) : 0;
  const labelStride = labels.length > 14 ? Math.ceil(labels.length / 10) : 1;

  const paths = [];
  const dots = [];
  series.forEach((ser, si) => {
    const color = ser.color || CHART_PALETTE[si % CHART_PALETTE.length];
    const pts = labels.map((_, i) => {
      const val = Math.max(0, Number(ser.data[i] || 0));
      const x = labels.length === 1 ? padL + innerW / 2 : padL + i * stepX;
      const y = padT + innerH - (val / maxVal) * innerH;
      return { x, y, val, label: labels[i] };
    });

    if (pts.length > 1) {
      const dStr = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      if (series.length === 1) {
        const areaStr = `${dStr} L${pts[pts.length - 1].x.toFixed(1)},${padT + innerH} L${pts[0].x.toFixed(1)},${padT + innerH} Z`;
        paths.push(`<path d="${areaStr}" fill="${color}" fill-opacity="0.1" />`);
      }
      paths.push(`<path d="${dStr}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />`);
    }

    pts.forEach((p) => {
      dots.push(`
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.8" fill="#ffffff" stroke="${color}" stroke-width="2.2">
          <title>${escapeHtml(p.label)} · ${escapeHtml(ser.name)}: ${escapeHtml(valueFormatter(p.val))}</title>
        </circle>
      `);
    });
  });

  const xLabels = labels.map((label, i) => {
    if (i % labelStride !== 0 && i !== labels.length - 1) return '';
    const x = labels.length === 1 ? padL + innerW / 2 : padL + i * stepX;
    return `<text x="${x.toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#64748b" font-size="10">${escapeHtml(String(label).slice(0, 10))}</text>`;
  }).join('');

  const legendHtml = `<div class="chart-legend">${series.map((s, i) => `<span class="chart-legend-item"><span class="chart-legend-dot" style="background:${s.color || CHART_PALETTE[i % CHART_PALETTE.length]};"></span>${escapeHtml(s.name)}</span>`).join('')}</div>`;

  return `
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Line trend chart">
        ${gridLines.join('')}
        <line x1="${padL}" y1="${padT + innerH}" x2="${width - padR}" y2="${padT + innerH}" stroke="#cbd5e1" stroke-width="1" />
        ${paths.join('')}
        ${dots.join('')}
        ${xLabels}
      </svg>
      ${legendHtml}
    </div>
  `;
}

/**
 * Render a responsive SVG Doughnut chart with side legend.
 */
export function renderDoughnutChartSvg({
  items = [], // [{ label, value, color? }]
  size = 170,
  centerLabel = 'Total',
  emptyText = 'No distribution data in range.'
}) {
  const clean = items.filter((it) => Number(it.value) > 0);
  const total = clean.reduce((sum, it) => sum + Number(it.value), 0);
  if (total <= 0) {
    return `<div class="chart-empty">${escapeHtml(emptyText)}</div>`;
  }

  const r = size * 0.36;
  const cx = size / 2;
  const cy = size / 2;
  const strokeW = size * 0.14;
  const circumference = 2 * Math.PI * r;
  let offset = 0;

  const slices = clean.map((it, idx) => {
    const val = Number(it.value);
    const pct = (val / total);
    const dash = pct * circumference;
    const color = it.color || CHART_PALETTE[idx % CHART_PALETTE.length];
    const svg = `
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${strokeW}"
        stroke-dasharray="${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}"
        stroke-dashoffset="${(-offset).toFixed(2)}"
        transform="rotate(-90 ${cx} ${cy})">
        <title>${escapeHtml(it.label)}: ${val} (${Math.round(pct * 100)}%)</title>
      </circle>
    `;
    offset += dash;
    return svg;
  }).join('');

  const legend = clean.map((it, idx) => {
    const color = it.color || CHART_PALETTE[idx % CHART_PALETTE.length];
    const pct = Math.round((Number(it.value) / total) * 100);
    return `
      <div class="doughnut-legend-row">
        <span class="chart-legend-item" style="min-width:0;">
          <span class="chart-legend-dot" style="background:${color};"></span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.label)}</span>
        </span>
        <strong class="tabular-nums">${it.value} <span class="text-muted" style="font-weight:500;">(${pct}%)</span></strong>
      </div>
    `;
  }).join('');

  return `
    <div class="doughnut-layout">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Doughnut distribution chart">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="${strokeW}" />
        ${slices}
        <text x="${cx}" y="${cy - 3}" text-anchor="middle" fill="#0f172a" font-size="22" font-weight="800">${total}</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="#64748b" font-size="10" font-weight="600">${escapeHtml(centerLabel)}</text>
      </svg>
      <div class="doughnut-legend">${legend}</div>
    </div>
  `;
}

/**
 * Render horizontal ranked progress bars HTML.
 */
export function renderHorizontalBarsHtml({ items = [], valueFormatter = (n) => String(n), emptyText = 'No records available.' }) {
  const clean = items.filter((it) => Number(it.value) > 0);
  if (clean.length === 0) return `<div class="chart-empty">${escapeHtml(emptyText)}</div>`;
  const maxVal = Math.max(...clean.map((i) => Number(i.value)), 1);

  return `<div class="daily-breakdown-list">${clean.map((it, idx) => `
    <div class="daily-breakdown-row">
      <strong style="color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(it.label)}">${escapeHtml(it.label)}</strong>
      <div class="daily-breakdown-bar"><div class="daily-breakdown-fill" style="width:${Math.max(4, Math.round((Number(it.value) / maxVal) * 100))}%;background:${it.color || CHART_PALETTE[idx % CHART_PALETTE.length]};"></div></div>
      <span class="mono" style="text-align:right;font-weight:700;white-space:nowrap;">${escapeHtml(valueFormatter(Number(it.value)))}</span>
    </div>
  `).join('')}</div>`;
}
