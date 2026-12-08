import { useEffect } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';

/**
 * Legacy /password-reset URL → login with forgot-password modal open.
 */
export function PasswordResetPage() {
  const navigate = useNavigate();

  useEffect(() => {
    navigate('/login?forgot=1', { replace: true });
  }, [navigate]);

  return <Navigate to="/login?forgot=1" replace />;
}
