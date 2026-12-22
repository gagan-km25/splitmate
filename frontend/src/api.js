const TOKEN_KEY = 'splitmate_token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Network error — is the API server running?');
  }

  // Expired/invalid session anywhere outside the auth endpoints: drop the
  // token and send the user back to the login screen.
  if (res.status === 401 && !path.startsWith('/auth/')) {
    setToken(null);
    window.location.hash = '#/login';
    throw new ApiError(401, 'Session expired — please log in again');
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    // 204s and network hiccups have no body
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `Request failed (${res.status})`);
  }
  return data;
}
