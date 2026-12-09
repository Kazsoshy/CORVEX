import axios from 'axios';

// Base URL for all API calls — must resolve to .../api (e.g. /api or http://localhost:5000/api)
function resolveApiBaseUrl() {
  const raw = import.meta.env?.VITE_API_URL || '/api';
  if (!raw.startsWith('http')) {
    return raw.startsWith('/') ? raw : `/${raw}`;
  }
  const trimmed = raw.replace(/\/$/, '');
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
}

const BASE_URL = resolveApiBaseUrl();

const apiClient = axios.create({
  baseURL: BASE_URL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor — attach auth token and user identity if stored
apiClient.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('corvex_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

function requestBearer(config) {
  const headers = config?.headers;
  if (!headers) return '';
  const raw = typeof headers.get === 'function'
    ? (headers.get('Authorization') || headers.get('authorization'))
    : (headers.Authorization || headers.authorization || '');
  return String(raw || '').replace(/^Bearer\s+/i, '').trim();
}

function isCredentialCheck(config) {
  const url = String(config?.url || '');
  return url.includes('/auth/login') || url.includes('/portal/');
}

function dispatchSessionEnded(notice) {
  if (notice && !sessionStorage.getItem('corvex_auth_notice')) {
    sessionStorage.setItem('corvex_auth_notice', notice);
  }
  window.dispatchEvent(new Event('corvex-signed-out'));
  window.dispatchEvent(new Event('session-ended'));
}

// Response interceptor — keep the sliding session and end rejected sessions
apiClient.interceptors.response.use(
  (response) => {
    const nextToken = response.headers?.['x-session-token'];
    if (nextToken) localStorage.setItem('corvex_token', nextToken);
    return response;
  },
  (error) => {
    const status = error.response?.status;
    const code = error.response?.data?.code;
    const message = String(error.response?.data?.message || '');

    if (status === 401 && !isCredentialCheck(error.config) && !/password/i.test(message)) {
      const failed = requestBearer(error.config);
      const current = localStorage.getItem('corvex_token') || '';
      const staleResponse = Boolean(failed && current && failed !== current);
      if (!staleResponse && (current || failed)) {
        const alreadyCleared = !current;
        localStorage.removeItem('corvex_user');
        localStorage.removeItem('corvex_token');
        localStorage.removeItem('corvex_last_activity');
        localStorage.removeItem('corvex_idle_prompt_at');
        if (!alreadyCleared || !sessionStorage.getItem('corvex_auth_notice')) {
          dispatchSessionEnded(
            /inactivity/i.test(message)
              ? 'Your session ended after a period of inactivity. Sign in again.'
              : message || 'Your session is no longer valid. Sign in again.'
          );
        }
      }
    } else if (status === 401) {
      localStorage.removeItem('corvex_user');
      localStorage.removeItem('corvex_token');
      localStorage.removeItem('corvex_last_activity');
      localStorage.removeItem('corvex_idle_prompt_at');
      if (/inactivity/i.test(message)) {
        dispatchSessionEnded('Your session ended after 15 minutes of inactivity. Sign in again.');
      } else if (code === 'ACCOUNT_DISABLED' || code === 'SESSION_REVOKED') {
        dispatchSessionEnded(message || 'Your session is no longer valid. Sign in again.');
      }
    } else if (status === 403 && code === 'PASSWORD_CHANGE_REQUIRED') {
      dispatchSessionEnded();
    }
    return Promise.reject(error);
  }
);

/**
 * Map axios / network failures to a user-facing message.
 * Prefer server `message` when present; distinguish network vs timeout vs HTTP errors.
 */
export function getApiErrorMessage(error, fallback = 'Request failed.') {
  const serverMessage = error?.response?.data?.message;
  if (typeof serverMessage === 'string' && serverMessage.trim()) {
    return serverMessage.trim();
  }

  const status = error?.response?.status;
  if (status === 401) return 'Your session expired. Sign in again.';
  if (status === 403) return 'You do not have permission to access this data.';
  if (status === 404) return 'The requested record was not found.';
  if (status === 503) return 'CORVEX is currently undergoing scheduled maintenance. Please try again later.';
  if (status >= 500) return 'The server could not load this data. Try again shortly.';

  if (error?.code === 'ECONNABORTED') {
    return 'The server took too long to respond. Try again.';
  }
  if (error?.code === 'ERR_NETWORK' || error?.message === 'Network Error') {
    return 'Cannot reach the API server. Confirm the backend is running on port 5000.';
  }
  if (typeof error?.message === 'string' && error.message && error.message !== 'Network Error') {
    return error.message;
  }
  return fallback;
}

export default apiClient;
