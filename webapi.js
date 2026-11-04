import { randomInt } from 'node:crypto'

const service = 'Kingdee.BOS.WebApi.ServicesStub.'
const maxBytes = 1024 * 1024

export function createClient(env) {
  const { KINGDEE_URL, KINGDEE_ACCOUNT, KINGDEE_USER, KINGDEE_APP_ID, KINGDEE_APP_SECRET } = env
  const base = new URL(KINGDEE_URL)
  const local = ['127.0.0.1', '[::1]'].includes(base.hostname)
  if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:'))
      || base.username || base.password || base.search || base.hash) {
    throw new Error('KINGDEE_URL must be an HTTPS WebAPI base URL (HTTP allowed on loopback for tests).')
  }
  if (![KINGDEE_ACCOUNT, KINGDEE_USER, KINGDEE_APP_ID, KINGDEE_APP_SECRET].every(Boolean)) {
    throw new Error('Kingdee integration credentials are incomplete.')
  }
  base.pathname = base.pathname.replace(/\/?$/, '/')
  let session
  let login

  async function post(endpoint, payload, cookie, signal) {
    const response = await fetch(new URL(service + endpoint + '.common.kdsvc', base), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(payload),
      signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Kingdee returned HTTP ${response.status}.`)
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) throw new Error('Kingdee response exceeded 1 MiB. Use a smaller request.')
      chunks.push(chunk)
    }
    let value
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new Error('Kingdee returned a non-JSON response.')
    }
    return { value, cookies: response.headers.getSetCookie() }
  }

  async function loginOnce() {
    const { value, cookies } = await post('AuthService.LoginByAppSecret', {
      acctID: KINGDEE_ACCOUNT,
      username: KINGDEE_USER,
      appId: KINGDEE_APP_ID,
      appSecret: KINGDEE_APP_SECRET,
      lcid: 2052,
    }, undefined, AbortSignal.timeout(10000))
    if (value?.LoginResultType !== 1 || !cookies.length) {
      throw new Error('Kingdee application login failed or returned no session cookie.')
    }
    session = { cookie: cookies.map(cookie => cookie.split(';', 1)[0]).join('; '), expires: Date.now() + 15 * 60000 }
    return session
  }

  return async (operation, parameters, signal) => {
    signal?.throwIfAborted()
    if (!session || session.expires <= Date.now()) {
      login ??= loginOnce().finally(() => { login = undefined })
      await login
    }
    const active = session
    const timeout = AbortSignal.timeout(25000)
    const { value } = await post('DynamicFormService.' + operation, {
      format: 1,
      useragent: 'ApiClient',
      rid: String(randomInt(2 ** 31)),
      parameters: JSON.stringify(parameters),
      timestamp: new Date().toISOString(),
      v: '1.0',
    }, active.cookie, signal ? AbortSignal.any([signal, timeout]) : timeout)
    const result = Array.isArray(value) ? value[0]?.[0] : value
    const status = result?.Result?.ResponseStatus ?? result?.ResponseStatus ?? result?.Result ?? result
    if (String(status?.MsgCode) === '1' && session === active) session = undefined
    return { ok: status?.IsSuccess === true || (operation === 'ExecuteBillQuery' && Array.isArray(value) && value.every(Array.isArray) && status?.IsSuccess === undefined), response: value }
  }
}
