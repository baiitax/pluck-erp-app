'use client';

import { useEffect } from 'react';

/**
 * Marks `<body>` for the duration of the visit so the print stylesheet
 * applies the `report-landscape` named page (A4 landscape) to the
 * Management Accounts Pack only. The attribute is cleared on unmount so
 * portrait statements are unaffected.
 */
export default function PrintOrientation({ orientation }: { orientation: 'landscape' | 'portrait' }) {
  useEffect(() => {
    const body = document.body;
    const previous = body.getAttribute('data-print-orientation');
    body.setAttribute('data-print-orientation', orientation);
    return () => {
      if (previous === null) body.removeAttribute('data-print-orientation');
      else body.setAttribute('data-print-orientation', previous);
    };
  }, [orientation]);

  return null;
}
