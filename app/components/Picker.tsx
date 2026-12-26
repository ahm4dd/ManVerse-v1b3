import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, ChevronDown } from './Icons';

export interface PickerOption<T extends string> {
  value: T;
  label: string;
}

interface PickerProps<T extends string> {
  value: T;
  options: ReadonlyArray<PickerOption<T>>;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}

/**
 * A dropdown drawn by the app. WebKit paints native <select> with the system's own colors,
 * which left the text unreadable on dark themes.
 */
function Picker<T extends string>({ value, options, onChange, label, className = '' }: PickerProps<T>) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const box = trigger.current.getBoundingClientRect();
    const below = window.innerHeight - box.bottom - 16;
    const above = box.top - 16;
    const up = below < 220 && above > below;
    setPlace({
      left: Math.max(8, Math.min(box.left, window.innerWidth - Math.max(box.width, 200) - 8)),
      minWidth: Math.max(box.width, 200),
      maxHeight: Math.min(340, up ? above : below),
      ...(up ? { bottom: window.innerHeight - box.top + 6 } : { top: box.bottom + 6 }),
      transformOrigin: up ? 'bottom left' : 'top left',
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (list.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('scroll', dismiss, { capture: true, passive: true });
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, { capture: true });
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${selected?.label ?? value}`}
        onClick={() => setOpen((current) => !current)}
        className={`field flex min-w-0 max-w-full items-center justify-between gap-3 text-left ${className}`}
      >
        <span className="truncate">{selected?.label ?? value}</span>
        <ChevronDown className={`h-4 w-4 flex-none text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[190]" aria-hidden onClick={() => close(false)} />
            <div
              ref={list}
              role="listbox"
              aria-label={label}
              onKeyDown={onKeyDown}
              style={place}
              className="glass-popover menu-in fixed z-[200] overflow-y-auto p-1.5"
            >
              {options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  onClick={() => {
                    onChange(option.value);
                    close(true);
                  }}
                  className="flex w-full items-center justify-between gap-4 rounded-xl px-3 py-2 text-left text-sm text-gray-300 hover:bg-white/10 hover:text-white focus:bg-white/10 focus:text-white focus:outline-none aria-selected:font-semibold aria-selected:text-white"
                >
                  {option.label}
                  {option.value === value && <CheckIcon className="h-4 w-4 flex-none text-primary" />}
                </button>
              ))}
            </div>
          </>,
          document.body,
        )}
    </>
  );
}

export default Picker;
