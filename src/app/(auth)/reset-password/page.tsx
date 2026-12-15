import { redirect } from 'next/navigation';

/** Reset tokens from the previous self-service flow must not be accepted. */
export default function ResetPasswordPage() {
  redirect('/forgot-password');
}
