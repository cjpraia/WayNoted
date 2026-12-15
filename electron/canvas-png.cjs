const { loadAgentRuntime } = require('./agent-runtime.cjs')
const MAX_EDGE = 4096
const MAX_PIXELS = 8_000_000
const MAX_SVG_BYTES = 16 * 1024 * 1024

function renderError(status, message, code = 'CANVAS_RENDER_ERROR') {
  return Object.assign(new Error(message), { status, code })
}

async function renderCanvasPng(objects, input, rasterize) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw renderError(400, 'Expected whiteboard render options')
  const { region = 'fit', scale = 1 } = input
  if (!Number.isFinite(scale) || scale < 0.05 || scale > 4) throw renderError(400, 'Render scale must be between 0.05 and 4')
  if (region !== 'fit' && (!region || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(region[key]) && Math.abs(region[key]) <= 4_000_000) || region.w < 1 || region.h < 1)) {
    throw renderError(400, 'Render region must be fit or {x,y,w,h} with positive dimensions')
  }
  if (!rasterize) throw renderError(503, 'The desktop app is needed to render whiteboard PNGs')
  const { canvasToSvg, LIGHT_PALETTE, canvasRenderBounds, normalizeCanvasRenderObjects } = await loadAgentRuntime()
  const scene = normalizeCanvasRenderObjects(objects)
  const frame = region === 'fit' ? canvasRenderBounds(scene) : region
  const bounds = { x: frame.x, y: frame.y, w: frame.w, h: frame.h }
  const fitScale = Math.min(scale, MAX_EDGE / bounds.w, MAX_EDGE / bounds.h, Math.sqrt(MAX_PIXELS / (bounds.w * bounds.h)))
  const width = Math.max(1, Math.floor(bounds.w * fitScale)), height = Math.max(1, Math.floor(bounds.h * fitScale))
  // Only embed raster data stored in the scene. References and SVG attachments use their normal placeholders.
  const safe = scene.map(object => object.type === 'image' && !/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=\r\n]+$/i.test(object.src ?? '')
    ? { ...object, src: 'unavailable:' } : object)
  const svg = canvasToSvg(safe, { palette: LIGHT_PALETTE, padding: 0, bounds, width, height })
  if (Buffer.byteLength(svg) > MAX_SVG_BYTES) throw renderError(413, 'The whiteboard render exceeds the image size limit')
  const data = await rasterize({ svg, width, height })
  return { mimeType: 'image/png', data, width, height, bounds }
}

const documentUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent([
  '<!doctype html><meta charset="utf-8">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; base-uri \'none\'; form-action \'none\'">',
].join(''))

function createCanvasRasterizer(BrowserWindow) {
  let active = false
  return async ({ svg, width, height }) => {
    if (active) throw renderError(429, 'A whiteboard render is already running. Retry shortly.')
    active = true
    let window, timer
    try {
      window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'canvas-rasterizer' } })
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', event => event.preventDefault())
      const render = async () => {
        await window.loadURL(documentUrl)
        const source = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
        const png = await window.webContents.executeJavaScript([
          '(async () => {',
          'const image = new Image(); image.src = ' + JSON.stringify(source) + '; await image.decode();',
          'const canvas = document.createElement("canvas"); canvas.width = ' + width + '; canvas.height = ' + height + ';',
          'canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);',
          'return canvas.toDataURL("image/png").split(",")[1]; })()',
        ].join('\n'))
        if (typeof png !== 'string' || !png.startsWith('iVBORw0KGgo')) throw renderError(500, 'Could not encode whiteboard PNG')
        return png
      }
      return await Promise.race([render(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(renderError(504, 'Whiteboard rendering timed out')), 10_000)
      })])
    } finally {
      clearTimeout(timer)
      if (window && !window.isDestroyed()) window.destroy()
      active = false
    }
  }
}

module.exports = { renderCanvasPng, createCanvasRasterizer }
