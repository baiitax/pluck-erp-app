import Image from 'next/image';

/** Branded loading state shared by initial hydration and route transitions. */
export default function BrandLoader({ overlay = false }: { overlay?: boolean }) {
  return (
    <div className={overlay ? 'brand-loader brand-loader--overlay' : 'brand-loader brand-loader--route'} role="status" aria-live="polite" aria-label="Loading Pluck Agro workspace">
      <div className="brand-loader__content">
        <div className="brand-loader__logo-wrap">
          <span className="brand-loader__orbit" aria-hidden="true" />
          <Image src="/brand/pluck-agro-logo.jpg" width={156} height={156} alt="Pluck Agro" className="brand-loader__logo" priority={overlay} />
        </div>
        <p className="brand-loader__title">PLUCK AGRO</p>
        <p className="brand-loader__label">Preparing your workspace</p>
        <span className="brand-loader__track" aria-hidden="true"><span /></span>
      </div>
    </div>
  );
}
