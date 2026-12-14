'use client';

import { useEffect, useState } from 'react';
import BrandLoader from './BrandLoader';

/** Brief first-load brand state; route navigation uses the streaming loader. */
export default function InitialPreloader() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => setVisible(false), reduced ? 0 : 650);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? <BrandLoader overlay /> : null;
}
