export const TOKEN_KEY = 'twiggy_token'
export const PROFILE_KEY = 'twiggy_profile'

export function clearSession() {
  try {
    const profile = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}')
    const token = localStorage.getItem(TOKEN_KEY) || ''
    let claims: any = {}
    const encoded = token.split('.')[1]
    if (encoded) claims = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(encoded.length + (4 - encoded.length % 4) % 4, '=')))
    const identity = profile.user_id || profile.email || claims.user_id || claims.sub || claims.email
    if (identity) localStorage.removeItem(`twiggy_chat_${String(identity)}`)
  } catch {}
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(PROFILE_KEY)
  window.dispatchEvent(new Event('twiggy-auth-expired'))
}

export function getToken(): string {
  const token = localStorage.getItem(TOKEN_KEY)?.trim() || ''
  if (!token) return ''
  try {
    const encoded = token.split('.')[1]
    if (!encoded) return ''
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(normalized.padEnd(normalized.length + (4 - normalized.length % 4) % 4, '=')))
    if (payload.exp && payload.exp * 1000 <= Date.now()) {
      clearSession()
      return ''
    }
    return token
  } catch {
    clearSession()
    return ''
  }
}

export function saveSession(token: string, profile: unknown) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile))
}

export async function publicRequest(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers)
  if (!headers.has('Content-Type') && options.body) headers.set('Content-Type', 'application/json')
  const response = await fetch(`${API_BASE}${path}`, { ...options, headers })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.detail || body.error || `Request failed (${response.status})`)
  return body
}

export async function authenticatedRequest(path: string, options: RequestInit = {}) {
  const token = getToken()
  if (!token) {
    clearSession()
    throw new Error('Missing bearer token')
  }
  const headers = new Headers(options.headers)
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(`${API_BASE}${path}`, { ...options, headers })
  const body = await response.json().catch(() => ({}))
  if (response.status === 401 || String(body.detail || '').includes('Missing bearer token')) {
    clearSession()
  }
  if (!response.ok) throw new Error(body.detail || body.error || `Request failed (${response.status})`)
  return body
}

const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/$/, '')
export { API_BASE as API }
