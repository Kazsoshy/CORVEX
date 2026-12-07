import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { LoadingState } from '../shared/LoadingState';
import { getOmLegacyRedirect } from '../../utils/omLegacyRoutes.js';

/** Retired OM URL -> existing page, query params kept. Never mounts the old page. */
export function OmLegacyRedirect({ navigate }) {
  const location = useLocation();
  const target = getOmLegacyRedirect(location.pathname, location.search);
  useEffect(() => {
    if (target) navigate(target, { replace: true });
  }, [navigate, target]);
  return <LoadingState compact message="Redirecting…" />;
}
