import { cn } from "@/lib/utils";
import type { TimeSeriesPoint } from "@/types/common";

/**
 * Hand-rolled SVG sparkline rather than a charting library.
 *
 * These appear five-plus times on the dashboard alone, always at ~60×20px with
 * no axes, no tooltip and no interaction. Pulling a full chart runtime into that
 * would cost far more than it returns.
 */
export function Sparkline({
  data,
  width = 68,
  height = 22,
  stroke = "var(--chart-1)",
  fill = true,
  strokeWidth = 1.25,
  className,
  /** Renders as a dashed line — used wherever the series is a projection. */
  projected = false,
}: {
  data: TimeSeriesPoint[];
  width?: number;
  height?: number;
  stroke?: string;
  fill?: boolean;
  strokeWidth?: number;
  className?: string;
  projected?: boolean;
}) {
  if (data.length < 2) {
    return (
      <div
        aria-hidden
        className={cn("rounded-sm bg-muted/60", className)}
        style={{ width, height }}
      />
    );
  }

  const values = data.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const padding = strokeWidth;
  const usableHeight = height - padding * 2;

  const points = data.map((point, index) => {
    const x = (index / (data.length - 1)) * width;
    const y = padding + usableHeight - ((point.value - min) / span) * usableHeight;
    return [x, y] as const;
  });

  const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;
  const gradientId = `spark-${stroke.replace(/[^a-z0-9]/gi, "")}-${Math.round(width)}-${Math.round(height)}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("overflow-visible", className)}
      aria-hidden
      preserveAspectRatio="none"
    >
      {fill && (
        <>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity={0.22} />
              <stop offset="100%" stopColor={stroke} stopOpacity={0} />
            </linearGradient>
          </defs>
          <path d={area} fill={`url(#${gradientId})`} />
        </>
      )}
      <path
        d={line}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={projected ? "2.5 2" : undefined}
      />
      <circle cx={points.at(-1)![0]} cy={points.at(-1)![1]} r={strokeWidth * 1.1} fill={stroke} />
    </svg>
  );
}
