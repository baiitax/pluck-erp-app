'use client';

import { useActionState, useEffect } from 'react';
import { BsCheckCircle, BsExclamationCircle } from 'react-icons/bs';

type ActionState = { error?: string; ok?: boolean; message?: string };

/** Client wrapper: shows validation error or success banner for any action. */
export default function FormShell({
  action, children, className = '', id, onSuccess,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: React.ReactNode;
  className?: string;
  /** Lets a submit button outside the form (e.g. a drawer footer) target it. */
  id?: string;
  /** Fired once when the action reports success — used to close a drawer. */
  onSuccess?: () => void;
}) {
  const [state, formAction] = useActionState(action, {});

  useEffect(() => {
    if (state.ok) onSuccess?.();
  }, [state, onSuccess]);

  return (
    <form id={id} action={formAction} className={className}>
      {state.error && (
        <p className="col-span-full mb-3 flex items-center gap-1.5 rounded-lg bg-cfo-red-soft px-3 py-2 text-[12px] font-semibold text-cfo-red">
          <BsExclamationCircle size={13} aria-hidden /> {state.error}
        </p>
      )}
      {state.ok && state.message && (
        <p className="col-span-full mb-3 flex items-center gap-1.5 rounded-lg bg-cfo-green-soft px-3 py-2 text-[12px] font-semibold text-cfo-green">
          <BsCheckCircle size={13} aria-hidden /> {state.message}
        </p>
      )}
      {children}
    </form>
  );
}
