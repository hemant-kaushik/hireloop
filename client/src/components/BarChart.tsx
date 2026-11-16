import { useState } from "react";

// Small SVG bar chart for the Stats page (017). Per-day bars, stacked when there are 2+ series.
// Follows the dataviz method: one hue for one series, categorical slots in fixed order for more (validated
// against this app's light/dark card surfaces), 2px gaps, rounded data ends on the baseline side up,
// recessive axes, a legend for 2+ series, a hover tooltip, and a table view.

export type Series = { key: string; label: string; values: number[] };

const W = 640;
const H = 170;
const PAD = { l: 34, r: 8, t: 8, b: 22 };
const SLOT = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

function niceMax(v: number): number {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v) ?? 10 * p);
}

const shortDay = (d: string) => {
  const [, m, day] = d.split("-");
  return `${Number(day)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]}`;
};

/** A bar (or the top segment of a stack) with 4px rounded top corners; flat on the baseline side. */
function barPath(x: number, y: number, w: number, h: number, round: boolean): string {
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

export function BarChart({ title, days, series, empty }: { title: string; days: string[]; series: Series[]; empty: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const totals = days.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const step = plotW / Math.max(days.length, 1);
  const barW = Math.max(2, Math.min(18, step - 2)); // 2px surface gap between neighbours
  const y = (v: number) => PAD.t + plotH - (v / max) * plotH;
  const anyData = totals.some((t) => t > 0);
  const labelEvery = Math.ceil(days.length / 6);

  return (
    <section className="card chart">
      <div className="card-head">
        <h3>{title}</h3>
        <button className="linkish small" onClick={() => setTable(!table)} aria-pressed={table}>
          {table ? "Chart" : "Table"}
        </button>
      </div>
      {series.length > 1 && (
        <div className="legend small">
          {series.map((s, i) => (
            <span key={s.key}>
              <i className="swatch" style={{ background: SLOT[i] }} aria-hidden /> {s.label}
            </span>
          ))}
        </div>
      )}
      {!anyData ? (
        <p className="muted small">{empty}</p>
      ) : table ? (
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr>
                <th>Day</th>
                {series.map((s) => (
                  <th key={s.key}>{s.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((d, i) =>
                totals[i] ? (
                  <tr key={d}>
                    <td>{shortDay(d)}</td>
                    {series.map((s) => (
                      <td key={s.key}>{s.values[i]}</td>
                    ))}
                  </tr>
                ) : null,
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="plot" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, per day`}>
            {[0, max / 2, max].map((t) => (
              <g key={t}>
                <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="grid" />
                <text x={PAD.l - 6} y={y(t) + 4} className="axis" textAnchor="end">
                  {Number.isInteger(t) ? t : t.toFixed(1)}
                </text>
              </g>
            ))}
            {days.map((d, i) => {
              const x = PAD.l + i * step + (step - barW) / 2;
              let acc = 0;
              const top = series.reduce((k, s, j) => ((s.values[i] ?? 0) > 0 ? j : k), -1);
              return (
                <g key={d} className={hover === i ? "col hover" : "col"}>
                  {series.map((s, j) => {
                    const v = s.values[i] ?? 0;
                    if (!v) return null;
                    const y0 = y(acc + v);
                    const hRaw = y(acc) - y0;
                    acc += v;
                    const h = j === top ? hRaw : Math.max(hRaw - 2, 1); // 2px gap between stacked segments
                    return <path key={s.key} d={barPath(x, y0 + (hRaw - h) * (j === top ? 0 : 1), barW, h, j === top)} style={{ fill: SLOT[j] }} />;
                  })}
                  {i % labelEvery === 0 && (
                    <text x={x + barW / 2} y={H - 6} className="axis" textAnchor="middle">
                      {shortDay(d)}
                    </text>
                  )}
                  {/* hit target: the whole column, bigger than the bar */}
                  <rect x={PAD.l + i * step} y={PAD.t} width={step} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
                </g>
              );
            })}
          </svg>
          {hover !== null && (
            <div className="tooltip small" style={{ left: `${((PAD.l + (hover + 0.5) * step) / W) * 100}%` }}>
              <strong>{shortDay(days[hover])}</strong>
              {series.map((s, j) => (
                <div key={s.key}>
                  {series.length > 1 && <i className="swatch" style={{ background: SLOT[j] }} aria-hidden />} {s.label}: {s.values[hover] ?? 0}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
