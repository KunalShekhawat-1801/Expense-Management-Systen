import { useState } from 'react';
import type { CategoryBreakdownRow, DailyTrendPoint } from '../types';

const CATEGORY_COLORS: Record<string, string> = {
  Food: '#0f766e',
  Travel: '#0284c7',
  Shopping: '#d97706',
  Education: '#4f46e5',
  Entertainment: '#dc2626',
  Others: '#64748b',
};

function fmtCurrency(val: number): string {
  return val.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  });
}

export function CategoryBudgetChart({ data }: { data: CategoryBreakdownRow[] }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const maxVal = Math.max(100, ...data.flatMap((d) => [d.spent, d.budget]));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>Category spend compared against monthly budget</span>
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-teal-700" />
            Actual Spent
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-slate-200" />
            Budget Limit
          </span>
        </div>
      </div>

      <div className="space-y-3.5">
        {data.map((row) => {
          const spentPct = Math.min(100, (row.spent / maxVal) * 100);
          const budgetPct = Math.min(100, (row.budget / maxVal) * 100);
          const barColor =
            row.status === 'Exceeded'
              ? 'bg-red-600'
              : row.status === 'At Risk'
              ? 'bg-amber-600'
              : 'bg-teal-700';

          return (
            <div
              key={row.category}
              onMouseEnter={() => setHovered(row.category)}
              onMouseLeave={() => setHovered(null)}
              className={`rounded-lg px-2.5 py-2 transition-colors ${
                hovered === row.category ? 'bg-slate-50' : ''
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-900">{row.category}</span>
                  <span className="text-xs text-slate-500">
                    {row.transactions} tx · {row.status}
                  </span>
                </div>
                <div className="font-mono-num text-xs text-slate-700">
                  <span className="font-semibold text-slate-900">{fmtCurrency(row.spent)}</span>
                  <span className="mx-1 text-slate-400">/</span>
                  <span>{fmtCurrency(row.budget)}</span>
                  <span className="ml-2 text-slate-500">({row.utilization_pct.toFixed(1)}%)</span>
                </div>
              </div>

              <div className="relative h-3 w-full overflow-hidden rounded bg-slate-100">
                <div
                  className="absolute inset-y-0 left-0 rounded bg-slate-200/80 transition-all duration-200"
                  style={{ width: `${budgetPct}%` }}
                />
                <div
                  className={`absolute inset-y-0 left-0 rounded transition-all duration-200 ${barColor}`}
                  style={{ width: `${spentPct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CategoryShareDonut({
  data,
  totalSpent,
}: {
  data: CategoryBreakdownRow[];
  totalSpent: number;
}) {
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const nonZero = data.filter((d) => d.spent > 0);
  const radius = 64;
  const circumference = 2 * Math.PI * radius;

  if (nonZero.length === 0 || totalSpent <= 0) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-slate-500">
        No category expenditure logged for this month yet.
      </div>
    );
  }

  let cumulativeOffset = 0;
  const segments = nonZero.map((item) => {
    const fraction = item.spent / totalSpent;
    const strokeLength = fraction * circumference;
    const segment = {
      ...item,
      strokeLength,
      strokeDashoffset: -cumulativeOffset,
      color: CATEGORY_COLORS[item.category] || '#64748b',
    };
    cumulativeOffset += strokeLength;
    return segment;
  });

  const activeItem = segments.find((s) => s.category === activeCat) || null;

  return (
    <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative flex h-44 w-44 shrink-0 items-center justify-center">
        <svg viewBox="0 0 168 168" className="h-full w-full -rotate-90">
          <circle
            cx="84"
            cy="84"
            r={radius}
            fill="none"
            stroke="#f1f5f9"
            strokeWidth="22"
          />
          {segments.map((seg) => (
            <circle
              key={seg.category}
              cx="84"
              cy="84"
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth={activeCat === seg.category ? '26' : '22'}
              strokeDasharray={`${seg.strokeLength} ${circumference}`}
              strokeDashoffset={seg.strokeDashoffset}
              className="cursor-pointer transition-all duration-150"
              onMouseEnter={() => setActiveCat(seg.category)}
              onMouseLeave={() => setActiveCat(null)}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[11px] font-medium text-slate-500">
            {activeItem ? activeItem.category : 'Total Spent'}
          </span>
          <span className="font-mono-num text-base font-semibold text-slate-900">
            {fmtCurrency(activeItem ? activeItem.spent : totalSpent)}
          </span>
          {activeItem && (
            <span className="font-mono-num text-[11px] text-slate-500">
              {activeItem.share_pct.toFixed(1)}%
            </span>
          )}
        </div>
      </div>

      <div className="w-full flex-1 space-y-2">
        {segments.map((seg) => (
          <div
            key={seg.category}
            onMouseEnter={() => setActiveCat(seg.category)}
            onMouseLeave={() => setActiveCat(null)}
            className={`flex items-center justify-between rounded px-2 py-1 text-xs transition-colors ${
              activeCat === seg.category ? 'bg-slate-100' : ''
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: seg.color }}
              />
              <span className="font-medium text-slate-800">{seg.category}</span>
            </div>
            <div className="font-mono-num text-slate-600">
              <span className="font-medium text-slate-900">{fmtCurrency(seg.spent)}</span>
              <span className="ml-2 text-slate-400">{seg.share_pct.toFixed(1)}%</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DailySpendAreaChart({ data }: { data: DailyTrendPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (data.length === 0) {
    return (
      <div className="flex h-44 items-center justify-center text-sm text-slate-500">
        No daily spending data available.
      </div>
    );
  }

  const width = 760;
  const height = 180;
  const padX = 28;
  const padY = 18;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const maxAmt = Math.max(50, ...data.map((d) => d.amount));

  const coords = data.map((pt, idx) => {
    const x = padX + (data.length === 1 ? innerW / 2 : (idx / (data.length - 1)) * innerW);
    const y = padY + innerH - (pt.amount / maxAmt) * innerH;
    return { x, y, ...pt };
  });

  const linePath = coords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padY + innerH).toFixed(1)} Z`;

  const hoveredPoint = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>Daily spending velocity across the month</span>
        <span className="font-mono-num text-slate-700">
          {hoveredPoint
            ? `${hoveredPoint.date}: ${fmtCurrency(hoveredPoint.amount)}`
            : `Peak day: ${fmtCurrency(Math.max(...data.map((d) => d.amount)))}`}
        </span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full min-w-[520px]">
          <defs>
            <linearGradient id="spendAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0f766e" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#0f766e" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {[0, 0.5, 1].map((ratio) => {
            const yPos = padY + innerH * (1 - ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padX}
                  x2={width - padX}
                  y1={yPos}
                  y2={yPos}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text x={4} y={yPos + 3} fontSize="10" fill="#94a3b8" className="font-mono-num">
                  {Math.round(maxAmt * ratio)}
                </text>
              </g>
            );
          })}

          <path d={areaPath} fill="url(#spendAreaGrad)" />
          <path d={linePath} fill="none" stroke="#0f766e" strokeWidth="2" />

          {coords.map((pt, idx) => (
            <g key={pt.date}>
              <circle
                cx={pt.x}
                cy={pt.y}
                r={hoverIdx === idx ? 5 : pt.amount > 0 ? 3 : 1.5}
                fill={hoverIdx === idx ? '#0f766e' : pt.amount > 0 ? '#0d9488' : '#cbd5e1'}
              />
              <rect
                x={pt.x - innerW / Math.max(1, data.length) / 2}
                y={0}
                width={innerW / Math.max(1, data.length)}
                height={height}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
              />
              {(pt.day === 1 || pt.day % 5 === 0 || pt.day === data.length) && (
                <text
                  x={pt.x}
                  y={height - 2}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#64748b"
                  className="font-mono-num"
                >
                  {pt.day}
                </text>
              )}
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
