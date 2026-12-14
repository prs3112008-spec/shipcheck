import { useId } from 'react';
import { TrendingUp, TrendingDown, Minus, Activity } from 'lucide-react';

function formatMs(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return `${numeric.toFixed(1)} ms`;
}

function formatShortDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function LoadLatencyChart({ metrics }) {
  if (!metrics) return null;

  const latency = metrics.latency || {};
  const p50 = Number(latency.p50);
  const p95 = Number(latency.p95);
  const p99 = Number(latency.p99);

  const latencyRows = [
    { key: 'p50', label: 'p50', value: p50, barClass: 'bg-emerald-500', textClass: 'text-emerald-300' },
    { key: 'p95', label: 'p95', value: p95, barClass: 'bg-amber-400', textClass: 'text-amber-300' },
    { key: 'p99', label: 'p99', value: p99, barClass: 'bg-rose-500', textClass: 'text-rose-300' },
  ].filter((row) => Number.isFinite(row.value) && row.value >= 0);

  const scaleMax = Math.max(
    1,
    ...latencyRows.map((row) => row.value),
    Number.isFinite(Number(metrics.avgLatencyMs)) ? Number(metrics.avgLatencyMs) : 0,
    Number.isFinite(Number(metrics.maxLatencyMs)) ? Number(metrics.maxLatencyMs) : 0
  );

  const totalRequests = Number(metrics.totalRequests);
  const status2xx = Number(metrics.status2xx);
  const hasRequestBreakdown =
    Number.isFinite(totalRequests) &&
    totalRequests > 0 &&
    Number.isFinite(status2xx) &&
    status2xx >= 0;

  const okCount = hasRequestBreakdown ? Math.min(totalRequests, Math.max(0, status2xx)) : 0;
  const non2xxCount = hasRequestBreakdown ? Math.max(0, totalRequests - okCount) : 0;
  const okPct = hasRequestBreakdown ? Math.round((okCount / totalRequests) * 100) : 0;
  const non2xxPct = hasRequestBreakdown ? Math.max(0, 100 - okPct) : 0;

  if (latencyRows.length === 0 && !hasRequestBreakdown) {
    return null;
  }

  return (
    <div className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-3.5 space-y-3.5">
      {latencyRows.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-zinc-300 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              Latency Percentiles
            </span>
            <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
              Peak {formatMs(scaleMax)}
            </span>
          </div>

          <div className="space-y-2">
            {latencyRows.map((row) => {
              const widthPct = Math.max(4, Math.min(100, Math.round((row.value / scaleMax) * 100)));
              return (
                <div key={row.key} className="grid grid-cols-[36px_1fr_72px] items-center gap-2">
                  <span className="text-[11px] font-mono text-zinc-400">{row.label}</span>
                  <div className="h-2 rounded-full bg-zinc-950 border border-zinc-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${row.barClass}`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  <span className={`text-right text-[11px] font-mono tabular-nums ${row.textClass}`}>
                    {formatMs(row.value)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hasRequestBreakdown && (
        <div className="space-y-1.5 pt-2.5 border-t border-zinc-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-emerald-300 font-mono tabular-nums">
              HTTP 2xx Success: {okPct}%
            </span>
            <span className="text-amber-300 font-mono tabular-nums">
              Non-2xx / Edge Filtered: {non2xxPct}%
            </span>
          </div>
          <div
            role="img"
            aria-label={`HTTP 2xx Success ${okPct} percent, Non-2xx or Edge Filtered ${non2xxPct} percent`}
            className="h-2.5 w-full rounded-full bg-zinc-950 border border-zinc-800 overflow-hidden flex"
          >
            {okPct > 0 && (
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${okPct}%` }}
                title={`2xx: ${okCount}`}
              />
            )}
            {non2xxPct > 0 && (
              <div
                className="h-full bg-amber-500/85 transition-all"
                style={{ width: `${non2xxPct}%` }}
                title={`Non-2xx: ${non2xxCount}`}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function HistoryScoreChart({ scans = [], activeScanId = '', onSelectScan }) {
  const gradientId = useId();

  const orderedScans = (Array.isArray(scans) ? scans : [])
    .filter((s) => s && Number.isFinite(Number(s.overall_score)))
    .map((s, idx) => ({
      ...s,
      numericScore: Math.max(0, Math.min(100, Number(s.overall_score))),
      originalIndex: idx,
    }))
    .sort((a, b) => {
      const timeA = a.created_at ? new Date(a.created_at).getTime() : NaN;
      const timeB = b.created_at ? new Date(b.created_at).getTime() : NaN;
      if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
        return timeA - timeB;
      }
      // `scans` arrives newest-first; reverse ties so oldest plots on the left
      return b.originalIndex - a.originalIndex;
    });

  if (orderedScans.length === 0) {
    return null;
  }

  if (orderedScans.length < 2) {
    return (
      <div className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-3.5 flex items-center justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-xs font-medium text-zinc-200">Readiness Score Trend</p>
          <p className="text-[11px] text-zinc-400">
            Baseline recorded at {orderedScans[0].numericScore}/100. Run a second scan to unlock
            score progression visualization.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums font-bold px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-emerald-400 shrink-0">
          {orderedScans[0].numericScore}/100
        </span>
      </div>
    );
  }

  const width = 320;
  const height = 108;
  const padX = 16;
  const padTop = 14;
  const padBottom = 16;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const getX = (index) =>
    orderedScans.length === 1
      ? padX + plotW / 2
      : padX + (index / (orderedScans.length - 1)) * plotW;
  const getY = (score) => padTop + ((100 - score) / 100) * plotH;

  const points = orderedScans.map((scan, index) => ({
    scan,
    x: getX(index),
    y: getY(scan.numericScore),
  }));

  const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPoints = [
    `${points[0].x.toFixed(1)},${(padTop + plotH).toFixed(1)}`,
    ...points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`),
    `${points[points.length - 1].x.toFixed(1)},${(padTop + plotH).toFixed(1)}`,
  ].join(' ');

  const thresholdY = getY(80);
  const firstScore = orderedScans[0].numericScore;
  const latestScore = orderedScans[orderedScans.length - 1].numericScore;
  const netDelta = latestScore - firstScore;
  const deltaText = `${firstScore} → ${latestScore} (${netDelta > 0 ? `+${netDelta}` : netDelta})`;

  const DeltaIcon = netDelta > 0 ? TrendingUp : netDelta < 0 ? TrendingDown : Minus;
  const deltaPillClasses =
    netDelta > 0
      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
      : netDelta < 0
        ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
        : 'bg-zinc-950 text-zinc-300 border-zinc-700';

  return (
    <div className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-200">
          Score Progression ({orderedScans.length} scans)
        </span>
        <span
          className={`inline-flex items-center gap-1 text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-md border ${deltaPillClasses}`}
        >
          <DeltaIcon className="w-3 h-3" />
          {deltaText}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-28 overflow-visible"
        role="img"
        aria-label={`Readiness score trend from ${firstScore} to ${latestScore} across ${orderedScans.length} scans`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Bottom baseline & Ready to Ship (80) threshold */}
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="#27272a"
          strokeWidth="1"
        />
        <line
          x1={padX}
          y1={thresholdY}
          x2={width - padX}
          y2={thresholdY}
          stroke="#10b981"
          strokeOpacity="0.45"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <text
          x={width - padX}
          y={thresholdY - 3}
          textAnchor="end"
          fill="#34d399"
          fillOpacity="0.7"
          fontSize="8"
          fontFamily="monospace"
        >
          80 Ready
        </text>

        {/* Area & Line */}
        <polygon points={areaPoints} fill={`url(#${gradientId})`} />
        <polyline
          points={polylinePoints}
          fill="none"
          stroke="#10b981"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Interactive Scan Points */}
        {points.map(({ scan, x, y }) => {
          const isSelected = scan.id === activeScanId;
          return (
            <g
              key={scan.id}
              role="button"
              tabIndex={0}
              aria-label={`Inspect ${scan.project_name || 'scan'} (${scan.numericScore}/100)`}
              onClick={() => onSelectScan?.(scan.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectScan?.(scan.id);
                }
              }}
              className="cursor-pointer focus:outline-none"
            >
              <title>
                {`${scan.project_name || 'Scan'}: ${scan.numericScore}/100${
                  scan.created_at ? ` (${formatShortDate(scan.created_at)})` : ''
                }`}
              </title>
              {isSelected && (
                <circle
                  cx={x}
                  cy={y}
                  r="6.5"
                  fill="#10b981"
                  fillOpacity="0.22"
                />
              )}
              <circle
                cx={x}
                cy={y}
                r={isSelected ? 4.2 : 3.2}
                fill={isSelected ? '#34d399' : '#09090b'}
                stroke={isSelected ? '#ecfdf5' : '#10b981'}
                strokeWidth="1.75"
              />
            </g>
          );
        })}
      </svg>

      <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500">
        <span>{formatShortDate(orderedScans[0].created_at) || 'Oldest'}</span>
        <span>Click any point to inspect</span>
        <span>
          {formatShortDate(orderedScans[orderedScans.length - 1].created_at) || 'Latest'}
        </span>
      </div>
    </div>
  );
}
