import React from 'react';

interface ComfortSliderProps {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}

/** A reading-comfort level from off to `max` percent. */
const ComfortSlider: React.FC<ComfortSliderProps> = ({ label, value, max, onChange }) => (
  <label className="block">
    <span className="mb-1.5 flex items-center justify-between text-xs font-semibold text-gray-400">
      {label}
      <span className="tabular-nums text-gray-500">{value === 0 ? 'Off' : `${value}%`}</span>
    </span>
    <input
      type="range"
      className="slider w-full"
      min={0}
      max={max}
      step={5}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  </label>
);

export default ComfortSlider;
