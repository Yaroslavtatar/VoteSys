export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});

  if (!(options.body instanceof FormData)) {
    if (!headers.has('Content-Type') && method !== 'GET' && method !== 'HEAD') {
      headers.set('Content-Type', 'application/json');
    }
    if (method !== 'GET' && method !== 'HEAD') {
      headers.set('X-Requested-With', 'XMLHttpRequest');
    }
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Ошибка запроса (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export async function uploadMediaFile(endpoint: '/api/admin/upload/image' | '/api/admin/upload/audio', file: File): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await apiFetch<{ url: string }>(endpoint, {
    method: 'POST',
    body: formData,
  });
  return res.url;
}
