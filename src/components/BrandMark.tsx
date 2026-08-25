import React from 'react';
import { BrandLockup, ChappMark } from './ChappLogo';

export function BrandMark({
  size = 44,
  showName = true,
  stacked = false,
}: {
  size?: number;
  showName?: boolean;
  nameColor?: string;
  stacked?: boolean;
}) {
  if (!showName) return <ChappMark size={size} />;
  return <BrandLockup markSize={size} stacked={stacked} />;
}
