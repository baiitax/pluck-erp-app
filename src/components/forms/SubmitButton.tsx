'use client';

import { useFormStatus } from 'react-dom';
import { BsArrowRepeat } from 'react-icons/bs';

export default function SubmitButton({ children, variant = 'primary', className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'success' }) {
  const { pending } = useFormStatus();
  const base = 'inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-[12px] font-bold transition-colors disabled:opacity-60';
  const styles = {
    primary: 'bg-cfo-blue text-white hover:bg-cfo-blue/90',
    success: 'bg-cfo-green text-white hover:bg-cfo-green/90',
    danger: 'bg-cfo-red text-white hover:bg-cfo-red/90',
    ghost: 'border border-cfo-line bg-white text-cfo-ink hover:bg-cfo-surface-2',
  }[variant];
  return (
    <button type="submit" disabled={pending} className={`${base} ${styles} ${className}`} {...rest}>
      {pending && <BsArrowRepeat className="animate-spin" size={13} aria-hidden />}
      {children}
    </button>
  );
}
