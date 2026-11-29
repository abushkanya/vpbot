import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

/**
 * Keep the root container locked to the real visualViewport height & offsetTop.
 * Fixes iOS Safari / standalone PWA virtual keyboard jump, header pan-off,
 * and document-level overscroll glitches.
 */
function setupVisualViewportSync() {
  const root = document.documentElement
  let prevKbOpen = false
  let rafId = 0

  const sync = () => {
    cancelAnimationFrame(rafId)
    rafId = requestAnimationFrame(() => {
      const vv = window.visualViewport
      if (!vv) {
        root.style.setProperty('--app-height', `${window.innerHeight}px`)
        root.style.setProperty('--app-offset-top', '0px')
        return
      }
      const height = Math.round(vv.height)
      const offsetTop = Math.max(0, Math.round(vv.offsetTop))
      root.style.setProperty('--app-height', `${height}px`)
      root.style.setProperty('--app-offset-top', `${offsetTop}px`)

      const kbOpen = window.innerHeight - height > 120
      root.classList.toggle('kb-open', kbOpen)

      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0)
      }

      if (kbOpen && !prevKbOpen) {
        window.dispatchEvent(new CustomEvent('vpbot:kb-open'))
      }
      prevKbOpen = kbOpen
    })
  }

  sync()
  window.visualViewport?.addEventListener('resize', sync)
  window.visualViewport?.addEventListener('scroll', sync)
  window.addEventListener('resize', sync)
  window.addEventListener('orientationchange', () => setTimeout(sync, 150))
}

setupVisualViewportSync()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
