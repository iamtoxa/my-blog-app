import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import '@fontsource-variable/manrope'
import './base.css'
import { client } from './api'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><App /></QueryClientProvider>,
)
