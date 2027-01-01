import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import '@fontsource-variable/manrope'
import './base.css'
import { client } from './api'
import { App } from './App'
import { registerPwa } from './pwa'

void registerPwa()
function updateConnection() {
  document.getElementById('offline')!.hidden = navigator.onLine !== false
}
window.addEventListener('offline', updateConnection)
window.addEventListener('online', updateConnection)
updateConnection()

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><App /></QueryClientProvider>,
)
