import { useEffect, useState, type ReactElement } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/stores';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';

export function ProtectedRoute({ children }: { children: ReactElement }) {
  const location = useLocation();
  const hydrated = useAuthStore((state) => state.hydrated);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const managementKey = useAuthStore((state) => state.managementKey);
  const apiBase = useAuthStore((state) => state.apiBase);
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const [checking, setChecking] = useState(false);
  const [authCheckAttempted, setAuthCheckAttempted] = useState(false);
  const shouldCheckAuth = hydrated && !isAuthenticated && Boolean(managementKey) && Boolean(apiBase);

  useEffect(() => {
    if (!hydrated) {
      setAuthCheckAttempted(false);
      return;
    }

    const tryRestore = async () => {
      if (shouldCheckAuth) {
        setAuthCheckAttempted(true);
        setChecking(true);
        try {
          await checkAuth();
        } finally {
          setChecking(false);
        }
      } else {
        setAuthCheckAttempted(false);
      }
    };
    tryRestore();
  }, [hydrated, shouldCheckAuth, checkAuth]);

  if (!hydrated || checking || (shouldCheckAuth && !authCheckAttempted)) {
    return (
      <div className="main-content">
        <LoadingSpinner />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return children;
}
