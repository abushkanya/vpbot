import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { I18nProvider } from './lib/i18n.tsx'

/**
 * Keep the root container synced with the visible viewport across all engines:
 * 1. Chromium Android: opt into VirtualKeyboard API (overlaysContent = true) so
 *    CSS env(keyboard-inset-height) drives smooth keyboard layout without jumps.
 * 2. Firefox Android: interactive-widget=resizes-content resizes height: 100% natively.
 * 3. iOS Safari / standalone PWA: fallback to visualViewport.height & offsetTop.
 */
function setupVisualViewportSync() {
  const root = document.documentElement
  let maxHeight = window.innerHeight

  // Chromium VirtualKeyboard API (smooth env(keyboard-inset-height) on Android Chrome/Edge PWA)
  const vk = (navigator as Navigator & { virtualKeyboard?: { overlaysContent: boolean; addEventListener?: (t: string, cb: () => void) => void; boundingRect?: { height: number } } }).virtualKeyboard
  if (vk) {
    try {
      vk.overlaysContent = true
      vk.addEventListener?.('geometrychange', () => {
        const kbH = vk.boundingRect?.height ?? 0
        root.classList.toggle('kb-open', kbH > 0)
      })
    } catch {
      // ignore if unsupported in current context
    }
  }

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

    // If VirtualKeyboard API is active OR layout viewport already resized natively,
    // let CSS drive height synchronously with zero JS lag.
    if (vk || (Math.abs(visualDiff) <= 2 && vvTop === 0)) {
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--app-offset-top')
    } else {
      // Visual-only resize (iOS Safari): lock #root to visualViewport
      root.style.setProperty('--app-height', `${vvH}px`)
      root.style.setProperty('--app-offset-top', `${vvTop}px`)
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0)
      }
    }

    const kbOpen =
      (vk?.boundingRect?.height ?? 0) > 0 ||
      visualDiff > 120 ||
      maxHeight - winH > 120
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
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
)
