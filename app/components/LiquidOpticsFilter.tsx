import React, { useMemo } from 'react';
import { useOpticsTier } from '../lib/optics';

/**
 * Generates a compact bevel displacement map where the center 76% stays neutral (128, 128)
 * so navigation labels remain razor-sharp, while only the outer capsule edge bends backdrop
 * pixels like thick curved glass.
 */
function buildBevelDataUrl(width = 128, height = 48): string {
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(width, height);
  const data = img.data;
  const bandX = width * 0.11;
  const bandY = height * 0.24;

  for (let y = 0; y < height; y++) {
    const nyTop = Math.max(0, 1 - y / bandY);
    const nyBot = Math.max(0, 1 - (height - 1 - y) / bandY);
    const dy = nyBot - nyTop;
    const ey = dy * dy * Math.sign(dy);

    for (let x = 0; x < width; x++) {
      const nxLeft = Math.max(0, 1 - x / bandX);
      const nxRight = Math.max(0, 1 - (width - 1 - x) / bandX);
      const dx = nxRight - nxLeft;
      const ex = dx * dx * Math.sign(dx);

      const idx = (y * width + x) * 4;
      data[idx] = Math.round(128 + ex * 96);
      data[idx + 1] = Math.round(128 + ey * 96);
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

const LiquidOpticsFilter: React.FC = () => {
  const tier = useOpticsTier();
  const mapUrl = useMemo(() => (tier === 'full' ? buildBevelDataUrl() : ''), [tier]);

  if (tier !== 'full' || !mapUrl) return null;

  return (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      style={{ position: 'fixed', width: 0, height: 0, pointerEvents: 'none', overflow: 'hidden' }}
    >
      <defs>
        <filter
          id="liquid-refract"
          x="0%"
          y="0%"
          width="100%"
          height="100%"
          colorInterpolationFilters="sRGB"
        >
          <feImage
            href={mapUrl}
            x="0"
            y="0"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            result="bevelMap"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="bevelMap"
            scale="12"
            xChannelSelector="R"
            yChannelSelector="G"
            result="refracted"
          />
        </filter>
      </defs>
    </svg>
  );
};

export default React.memo(LiquidOpticsFilter);
