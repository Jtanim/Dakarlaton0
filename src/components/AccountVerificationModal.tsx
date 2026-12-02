import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';

interface AccountVerificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onVerificationComplete?: () => void;
  contextReason?: string;
}

export const AccountVerificationModal: React.FC<AccountVerificationModalProps> = ({ isOpen, onClose, onVerificationComplete }) => {
  const { user, sendVerificationEmail, checkEmailVerificationStatus } = useAuth();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  if (!isOpen || !user) return null;

  const send = async () => {
    setBusy(true);
    const result = await sendVerificationEmail();
    setMessage(result.success ? 'Verification email sent. Follow the link in your inbox.' : 'Could not send the email. Please try again.');
    setBusy(false);
  };
  const check = async () => {
    setBusy(true);
    const result = await checkEmailVerificationStatus();
    setBusy(false);
    if (result.verified) {
      onVerificationComplete?.();
      onClose();
    } else setMessage(result.message || 'Verification is still pending.');
  };

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="verify-title">
    <div className="w-full max-w-md rounded-3xl bg-white p-8 space-y-4">
      <h2 id="verify-title" className="text-2xl font-bold">Verify your email</h2>
      <p>Open the verification link sent to {user.email}, then check your status here.</p>
      {message && <p role="status">{message}</p>}
      <button disabled={busy} onClick={check} className="rounded-full bg-purple-700 text-white px-5 py-2">I have verified my email</button>{' '}
      <button disabled={busy} onClick={send} className="rounded-full border px-5 py-2">Resend email</button>{' '}
      <button onClick={onClose} className="px-3 py-2">Close</button>
    </div>
  </div>;
};
