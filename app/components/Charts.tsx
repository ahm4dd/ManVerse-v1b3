import React, { useState } from 'react';
import type { Tally } from '../lib/library-analytics';

export interface Figure {
  label: string;
  value: string;
  hint?: string;
}

/** The headline numbers, set in a line like a masthead rather than boxed one by one. */
export const Figures: React.FC<{ items: Figure[] }> = ({ items }) => (
  <dl className="flex flex-wrap gap-x-12 gap-y-6">
    {items.map((item) => (
      <div key={item.label} className="flex flex-col-reverse" title={item.hint}>
        <dt className="mt-1.5 text-sm text-gray-400">{item.label}</dt>
        <dd className="figure text-[2.75rem]">{item.value}</dd>
      </div>
    ))}
  </dl>
);

export const Section: React.FC<{
  title: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}> = ({ title, hint, className = '', children }) => (
  <section className={`min-w-0 ${className}`}>
    <h3 className="title mb-4 text-xl">
      {title}
      {hint && <span className="ml-2.5 text-sm font-normal tracking-normal text-gray-500 [font-stretch:100%]">{hint}</span>}
    </h3>
    {children}
  </section>
);

const Empty = () => <p className="py-6 text-center text-sm text-gray-500">Nothing to show yet.</p>;

/** Vertical bars. Pointing at one reads its value out above the chart. */
export const Columns: React.FC<{ data: Tally[]; unit: string; ticks?: number }> = ({
  data,
  unit,
  ticks = 3,
}) => {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(0, ...data.map((point) => point.value));
  if (!max) return <Empty />;
  const peak = data.findIndex((point) => point.value === max);
  const shown = data[active ?? peak];
  const marks = [...new Set(Array.from({ length: ticks }, (_, tick) => Math.round((tick * (data.length - 1)) / Math.max(1, ticks - 1))))];

  return (
    <div>
      <p className="mb-2 text-xs text-gray-400">
        <span className="text-gray-500">{active === null ? 'Peak' : 'Selected'}: </span>
        {shown.label}, <span className="font-semibold text-white">{shown.value.toLocaleString()}</span> {unit}
      </p>
      <div aria-hidden className="flex h-32 items-end gap-[2px]" onPointerLeave={() => setActive(null)}>
        {data.map((point, index) => (
          <div key={`${point.label}-${index}`} className="flex h-full flex-1 items-end" onPointerEnter={() => setActive(index)}>
            <div
              className={`w-full rounded-t-[3px] ${point.value ? 'bg-primary' : 'bg-white/10'} ${active === null || active === index ? '' : 'opacity-40'}`}
              style={{ height: point.value ? `${Math.max(4, (point.value / max) * 100)}%` : 2 }}
            />
          </div>
        ))}
      </div>
      <div aria-hidden className="mt-1.5 flex justify-between text-[11px] text-gray-500">
        {marks.map((index) => (
          <span key={index}>{data[index].label}</span>
        ))}
      </div>
      <ul className="sr-only">
        {data.map((point, index) => (
          <li key={`${point.label}-${index}`}>{`${point.label}: ${point.value} ${unit}`}</li>
        ))}
      </ul>
    </div>
  );
};

/** Horizontal bars, each labelled with its own value. */
export const BarList: React.FC<{ data: Tally[]; format?: (value: number) => string }> = ({
  data,
  format = (value) => value.toLocaleString(),
}) => {
  const max = Math.max(0, ...data.map((row) => row.value));
  if (!max) return <Empty />;
  return (
    <ul className="space-y-2.5">
      {data.map((row) => (
        <li key={row.label} className="group">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate text-gray-300 group-hover:text-white">{row.label}</span>
            <span className="flex-none text-xs tabular-nums text-gray-400">{format(row.value)}</span>
          </div>
          <div aria-hidden className="mt-1.5 h-1">
            <div
              className="h-full rounded-[2px] bg-primary/80 group-hover:bg-primary"
              style={{ width: `${(row.value / max) * 100}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
};
