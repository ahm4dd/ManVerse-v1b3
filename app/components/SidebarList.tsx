import React from 'react';
import { Series } from '../types';
import { rememberCover } from '../lib/cover-travel';
import { StarIcon } from './Icons';

interface SidebarListProps {
  title: string;
  items: Series[];
  onNavigate: (id: string) => void;
}

const SidebarList: React.FC<SidebarListProps> = ({ title, items, onNavigate }) => {
  return (
    <section>
      <h2 className="title mb-4 text-xl">{title}</h2>
      <ol className="space-y-4">
        {items.map((item, index) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => {
                rememberCover(item.id, item);
                onNavigate(item.id);
              }}
              className="row flex w-full items-center gap-4 text-left"
            >
              <span className="figure w-6 flex-none text-center text-2xl !text-gray-500">{index + 1}</span>
              <img src={item.image} alt="" data-cover={item.id} className="book h-[72px] w-12 flex-none object-cover" loading="lazy" decoding="async" />
              <span className="min-w-0">
                <span className="line-clamp-2 text-sm font-semibold leading-snug text-white">{item.title}</span>
                <span className="mt-1 flex items-center gap-1.5 text-[0.8125rem] text-gray-400">
                  <StarIcon className="h-3 w-3" fill />
                  {item.rating}
                  <span className="text-gray-500">{item.type || 'Manga'}</span>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
};

export default SidebarList;
