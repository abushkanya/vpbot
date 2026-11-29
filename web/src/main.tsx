import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

/**
 * Keep the root container synced with the visible viewport without fighting
 * browsers that already resize the layout viewport natively (Android Chrome /
 * Firefox with interactive-widget=resizes-content).
 */
function setupVisualViewportSync() {
  const root = document.documentElement
  let maxHeight = window.innerHeight

  const sync = () => {
    const vv = window.visualViewport
    const winH = window.innerHeight
    if (winH > maxHeight) maxHeight = winH

    if (!vv) {
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--app-offset-top')
      root.classList.toggle('kb-open', maxHeight - winH > 120)
      return
    }

    const vvH = Math.round(vv.height)
    const vvTop = Math.max(0, Math.round(vv.offsetTop))
    const visualDiff = winH - vvH

    // If layout viewport ALREADY resized natively (e.g. Android resizes-content),
    // let CSS height: 100% drive layout synchronously with zero JS lag.
    if (Math.abs(visualDiff) <= 2 && vvTop === 0) {
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--app-offset-top')
    } else {
      // Visual-only resize (iOS Safari / older browsers): lock #root to visualViewport
      root.style.setProperty('--app-height', `${vvH}px`)
      root.style.setProperty('--app-offset-top', `${vvTop}px`)
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0)
      }
    }

    const kbOpen = visualDiff > 120 || maxHeight - winH > 120
    root.classList.toggle('kb-open', kbOpen)
  }

  sync()
  window.visualViewport?.addEventListener('resize', sync)
  window.visualViewport?.addEventListener('scroll', sync)
  window.addEventListener('resize', sync)
  window.addEventListener('orientationchange', () => {
    maxHeight = 0
    setTimeout(sync, 150)
  })
}

setupVisualViewportSync()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
