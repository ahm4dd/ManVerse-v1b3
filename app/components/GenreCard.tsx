import React from 'react';

interface GenreCardProps {
  genre: string;
  count: number;
  meanScore: number;
  timeRead: number; // minutes
  images: string[];
}

const GenreCard: React.FC<GenreCardProps> = ({ genre, count, meanScore, timeRead, images }) => {
  // Convert minutes to readable hours/days
  const timeDisplay = timeRead > 1440 
     ? `${(timeRead / 1440).toFixed(1)} days read` 
     : `${(timeRead / 60).toFixed(1)} hours read`;

  return (
    <div>
      <div className="flex h-28 gap-1">
        {images.slice(0, 4).map((image) => (
          <img key={image} src={image} alt="" loading="lazy" decoding="async" className="book h-full min-w-0 flex-1 object-cover" />
        ))}
        {images.length === 0 && <div className="book h-full flex-1" />}
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-3">
        <h4 className="title truncate text-xl">{genre}</h4>
        <span className="figure flex-none text-xl">{count}</span>
      </div>
      <p className="mt-1 text-sm text-gray-400">
        {timeDisplay}
        {meanScore > 0 && `, scored ${meanScore}%`}
      </p>
    </div>
  );
};

export default GenreCard;
