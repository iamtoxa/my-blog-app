// Use the existing HttpOnly owner session; never prompt for production tokens here.
async function render() {
  const response = await fetch('/api/v2/openapi.json', { redirect: 'error' })
  if (!response.ok) throw new Error('Войдите в Перо')
  const spec = await response.json()
  delete spec.components.securitySchemes
  for (const path of Object.values(spec.paths)) {
    for (const operation of Object.values(path)) delete operation.security
  }
  SwaggerUIBundle({
    dom_id: '#swagger-ui', spec, validatorUrl: null, persistAuthorization: false, queryConfigEnabled: false,
    requestInterceptor(request) {
      const url = new URL(request.url, location.origin)
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/v2/')) throw new Error('Только REST V2')
      request.headers['X-Pero'] = '1'
      request.redirect = 'error'
      return request
    },
  })
}
render().catch(() => { document.querySelector('main').textContent = 'Не удалось открыть схему. Проверьте вход в Перо.' })
