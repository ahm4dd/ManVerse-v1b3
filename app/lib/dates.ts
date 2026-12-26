/** Calendar day in the reader's own time zone, as `YYYY-MM-DD`. */
export const dayKey = (time: number | Date): string => {
  const date = typeof time === 'number' ? new Date(time) : time;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`;
};

export const daysAgo = (count: number, from = new Date()): Date => {
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  date.setDate(date.getDate() - count);
  return date;
};

export const dayLabel = (time: number): string => {
  const key = dayKey(time);
  if (key === dayKey(new Date())) return 'Today';
  if (key === dayKey(daysAgo(1))) return 'Yesterday';
  const sameYear = new Date(time).getFullYear() === new Date().getFullYear();
  return new Date(time).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
};

export const timeOfDay = (time: number): string =>
  new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
