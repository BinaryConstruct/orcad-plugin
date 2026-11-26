import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { viewportRuntime } from '../viewport.js'
import { mm } from '../format.js'

// Z is up, always. OrbitControls fixes its orbit axis from camera.up when it is
// created, so changing camera.up later (as a Y-up top view once did) leaves the
// orbit and the camera disagreeing: orbiting away from the top then showed the
// model upside down or rolled. The top view instead looks down from a hair in
// front of the pole, which keeps +Y pointing up on screen.
const UP = [0, 0, 1]
const VIEWS = {
  iso: { dir: [1, -1.25, 0.95] },
  front: { dir: [0, -1, 0] },
  right: { dir: [1, 0, 0] },
  top: { dir: [0, -0.002, 1] },
}
const EDGE_LIMIT = 250_000

function readTheme(Color) {
  const value = (name, fallback) =>
    new Color(getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback)
  return {
    model: value('--model', '#2dd4bf'),
    edge: value('--model-edge', '#0f3d3a'),
    grid: value('--grid', '#243044'),
    gridStrong: value('--grid-strong', '#37506e'),
  }
}

// Painter's-algorithm fallback for webviews without WebGL (e.g. blocked GPU).
function drawSoftware(THREE, ctx, width, height, camera, geometry, color, wireframe) {
  const { Vector3 } = THREE
  ctx.clearRect(0, 0, width, height)
  if (!geometry) return
  const pos = geometry.getAttribute('position').array
  const idx = geometry.getIndex().array
  const count = idx.length / 3
  const stride = Math.max(1, Math.ceil(count / 60000))
  const v = new Vector3(), p = [new Vector3(), new Vector3(), new Vector3()]
  camera.updateMatrixWorld()
  const light = new Vector3(0.4, -0.6, 0.8).normalize().applyQuaternion(camera.quaternion)
  const tris = []
  for (let t = 0; t < count; t += stride) {
    for (let k = 0; k < 3; k += 1) {
      const i = idx[t * 3 + k] * 3
      p[k].set(pos[i], pos[i + 1], pos[i + 2])
    }
    const n = v.subVectors(p[1], p[0]).cross(new Vector3().subVectors(p[2], p[0])).normalize()
    const shade = 0.35 + 0.65 * Math.abs(n.dot(light))
    const screen = p.map((q) => q.clone().applyMatrix4(geometry.userData.offset).project(camera))
    tris.push([screen, (screen[0].z + screen[1].z + screen[2].z) / 3, shade])
  }
  tris.sort((a, b) => b[1] - a[1])
  for (const [s, , shade] of tris) {
    ctx.beginPath()
    ctx.moveTo((s[0].x + 1) * width / 2, (1 - s[0].y) * height / 2)
    ctx.lineTo((s[1].x + 1) * width / 2, (1 - s[1].y) * height / 2)
    ctx.lineTo((s[2].x + 1) * width / 2, (1 - s[2].y) * height / 2)
    ctx.closePath()
    const c = `rgb(${color.r * 255 * shade | 0},${color.g * 255 * shade | 0},${color.b * 255 * shade | 0})`
    if (wireframe) { ctx.strokeStyle = c; ctx.stroke() } else { ctx.fillStyle = c; ctx.strokeStyle = c; ctx.fill(); ctx.stroke() }
  }
}

// Builds the scene once the three.js runtime has arrived and returns its teardown.
function mount({ THREE, OrbitControls, MOUSE }, el, { setNote, setMeasure, onCamera }) {
  const {
    BufferAttribute, BufferGeometry, DirectionalLight, EdgesGeometry, GridHelper, Group, HemisphereLight,
    LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
    PerspectiveCamera, Raycaster, Scene, Sphere, SphereGeometry, Vector2, Vector3, WebGLRenderer,
  } = THREE
  const scene = new Scene()
  const camera = new PerspectiveCamera(35, 1, 0.1, 20000)
  camera.up.set(...UP)
  camera.position.set(120, -150, 110)
  let renderer = null
  let ctx = null
  const canvas = document.createElement('canvas')
  canvas.className = 'viewport-canvas'
  el.appendChild(canvas)
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  } catch {
    ctx = canvas.getContext('2d')
    setNote('WebGL is unavailable; showing a simplified software preview.')
  }
  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = Boolean(renderer)
  controls.dampingFactor = 0.12
  controls.screenSpacePanning = true
  // Zooming toward the cursor moved the orbit target with every wheel step, so
  // the model soon swung around empty space. Zoom keeps the target instead.
  controls.zoomToCursor = false
  // OrcaSlicer's own 3D view: left rotates, middle and right pan.
  if (MOUSE) controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN }

  const hemi = new HemisphereLight(0xffffff, 0x445066, 1.5)
  const key = new DirectionalLight(0xffffff, 1.6)
  const fill = new DirectionalLight(0xffffff, 0.6)
  key.position.set(0.5, -0.4, 1)
  fill.position.set(-1, 0.6, -0.2)
  camera.add(key, fill)
  scene.add(hemi, camera)
  const plate = new Group()
  scene.add(plate)
  const model = new Group()
  scene.add(model)
  const markers = new Group()
  markers.visible = false
  const markerGeom = new SphereGeometry(1, 10, 8)
  const markerA = new Mesh(markerGeom, new MeshBasicMaterial({ color: 0xfbbf24, depthTest: false }))
  const markerB = new Mesh(markerGeom, new MeshBasicMaterial({ color: 0x22d3ee, depthTest: false }))
  markerA.renderOrder = markerB.renderOrder = 10
  markers.add(markerA, markerB)
  scene.add(markers)

  const state = { theme: readTheme(THREE.Color), geometry: null, surface: null, lines: null, radius: 60, framed: 60,
    frame: 0, wireframe: false, edges: true, grid: true, measure: false, points: [] }

  const render = () => {
    state.frame = 0
    const moving = controls.update()
    if (renderer) renderer.render(scene, camera)
    else drawSoftware(THREE, ctx, canvas.width, canvas.height, camera, state.geometry, state.theme.model, state.wireframe)
    if (moving) request()
  }
  const request = () => { if (!state.frame) state.frame = requestAnimationFrame(render) }
  controls.addEventListener('change', request)

  const resize = () => {
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    if (renderer) renderer.setSize(w, h, false)
    else { canvas.width = w; canvas.height = h }
    request()
  }

  const plateExtent = () => Math.max(100, Math.ceil(state.radius * 3 / 10) * 10)
  const buildPlate = () => {
    plate.clear()
    state.plateExtent = plateExtent()
    if (!state.grid) return
    const extent = state.plateExtent
    const helper = new GridHelper(extent, extent / 10, state.theme.gridStrong, state.theme.grid)
    helper.rotation.x = Math.PI / 2
    helper.material.transparent = true
    helper.material.opacity = 0.8
    plate.add(helper)
  }

  const reportCamera = () => onCamera?.({ position: camera.position.toArray(), target: controls.target.toArray(),
    up: camera.up.toArray() })

  // A saved pose restores position and target only: its `up` may be the Y-up
  // vector older versions stored after a top view, which is what made the
  // model come back upside down.
  const setCamera = (saved) => {
    if (![saved?.position, saved?.target].every((v) => Array.isArray(v) && v.length === 3
      && v.every((n) => typeof n === 'number' && Number.isFinite(n)))) return false
    const position = new Vector3(...saved.position), target = new Vector3(...saved.target)
    const distance = position.distanceTo(target)
    if (!(distance > 0)) return false
    camera.up.set(...UP)
    camera.position.copy(position)
    controls.target.copy(target)
    camera.near = Math.max(0.05, distance / 1000)
    camera.far = distance * 50
    camera.updateProjectionMatrix()
    controls.update()
    request()
    reportCamera()
    return true
  }

  const clearMeasure = () => {
    state.points = []
    markers.visible = false
    setMeasure('')
  }

  const raycaster = new Raycaster()
  const pointer = new Vector2()
  let pointerStart = null
  const onPointerDown = (event) => {
    if (event.button === 0 && state.measure) pointerStart = [event.clientX, event.clientY]
  }
  const onPointerUp = (event) => {
    if (!pointerStart) return
    const moved = Math.hypot(event.clientX - pointerStart[0], event.clientY - pointerStart[1])
    pointerStart = null
    if (!state.measure || moved > 4 || !state.surface) return
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1)
    raycaster.setFromCamera(pointer, camera)
    const hit = raycaster.intersectObject(state.surface, false)[0]
    if (!hit) { setMeasure('Click a point on the model.'); return }
    const local = hit.point.clone().sub(state.surface.position)
    state.points = [...state.points, local].slice(-2)
    markers.children[state.points.length - 1].position.copy(hit.point)
    markers.visible = true
    if (state.points.length === 2) {
      setMeasure(`${mm(state.points[0].distanceTo(state.points[1]))} mm between picks · click for a new pair`)
    } else {
      setMeasure('First point set. Click a second point.')
    }
    request()
  }
  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointerup', onPointerUp)

  // name=null keeps the current viewing direction and only re-frames.
  const setView = (name, radius = state.radius) => {
    const view = VIEWS[name] || VIEWS.iso
    let dir = name ? new Vector3(...view.dir).normalize() : camera.position.clone().sub(controls.target).normalize()
    if (!(dir.lengthSq() > 0.5)) dir = new Vector3(...VIEWS.iso.dir).normalize()
    const fovV = camera.fov * Math.PI / 180
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * camera.aspect)
    const distance = radius / Math.sin(Math.min(fovV, fovH) / 2) * 1.04
    const target = new Vector3(0, 0, state.center ?? 0)
    camera.up.set(...UP)
    camera.position.copy(target).addScaledVector(dir, distance)
    controls.target.copy(target)
    camera.near = Math.max(0.05, distance / 1000)
    camera.far = distance * 50
    camera.updateProjectionMatrix()
    controls.update()
    request()
    reportCamera()
  }

  const capture = () => {
    try {
      render()
      const maxSide = 1600
      const scale = Math.min(1, maxSide / Math.max(canvas.width || 1, canvas.height || 1))
      if (scale === 1) return canvas.toDataURL('image/png')
      const out = document.createElement('canvas')
      out.width = Math.max(1, Math.round(canvas.width * scale))
      out.height = Math.max(1, Math.round(canvas.height * scale))
      out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height)
      return out.toDataURL('image/png')
    } catch {
      return null
    }
  }

  const applyMaterial = () => {
    if (state.surface) {
      state.surface.material.color.copy(state.theme.model)
      state.surface.material.wireframe = state.wireframe
    }
    if (state.lines) {
      state.lines.material.color.copy(state.theme.edge)
      state.lines.visible = state.edges && !state.wireframe
    }
    request()
  }

  const setMesh = (data, refit, savedCamera) => {
    model.clear()
    state.geometry?.dispose()
    state.lines?.geometry.dispose()
    state.geometry = state.surface = state.lines = null
    if (!data) { request(); return }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3))
    geometry.setIndex(new BufferAttribute(data.indices, 1))
    geometry.computeBoundingBox()
    const box = geometry.boundingBox
    const center = box.getCenter(new Vector3())
    // Sit the model on the plate, centered like OrcaSlicer's auto-arrange.
    const offset = new Vector3(-center.x, -center.y, -box.min.z)
    const surface = new Mesh(geometry, new MeshStandardMaterial({
      color: state.theme.model, roughness: 0.52, metalness: 0.08, flatShading: true,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }))
    surface.position.copy(offset)
    model.add(surface)
    if (data.indices.length / 3 <= EDGE_LIMIT) {
      const lines = new LineSegments(new EdgesGeometry(geometry, 28),
        new LineBasicMaterial({ color: state.theme.edge, transparent: true, opacity: 0.55 }))
      lines.position.copy(offset)
      model.add(lines)
      state.lines = lines
    }
    geometry.userData.offset = new Matrix4().makeTranslation(offset.x, offset.y, offset.z)
    state.geometry = geometry
    state.surface = surface
    const size = box.getSize(new Vector3())
    const radius = new Sphere(new Vector3(), size.length() / 2).radius || 10
    state.radius = radius
    state.center = size.z / 2
    markers.scale.setScalar(Math.max(1, radius * 0.025))
    clearMeasure()
    // The camera only moves when a different model is opened (or Fit is
    // pressed). Re-framing on every size change reset the zoom and pan while a
    // slider was being dragged. The plate still grows with the model.
    if (plateExtent() !== state.plateExtent) buildPlate()
    if (refit) {
      state.framed = radius
      if (!(savedCamera && setCamera(savedCamera))) setView('iso', radius)
    }
    applyMaterial()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(el)
  const themeObserver = new MutationObserver(() => { state.theme = readTheme(THREE.Color); buildPlate(); applyMaterial() })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-orca-theme', 'data-theme'] })
  const lost = (event) => { event.preventDefault(); setNote('The 3D view lost its graphics context. Switch tabs or reload the page to restore it.') }
  canvas.addEventListener('webglcontextlost', lost)
  resize()
  buildPlate()
  setView('iso')
  controls.addEventListener('end', reportCamera)

  return {
    api: {
      setMesh,
      setView: (name) => setView(name),
      // Fit re-frames the model from the current direction instead of jumping
      // back to the isometric view.
      fit: () => setView(null),
      snapshot: capture,
      clearMeasure,
      options: (next) => {
        const gridChanged = next.grid !== state.grid
        const measureChanged = next.measure !== state.measure
        Object.assign(state, next)
        if (gridChanged) buildPlate()
        if (measureChanged && !state.measure) clearMeasure()
        applyMaterial()
      },
    },
    dispose() {
      observer.disconnect()
      themeObserver.disconnect()
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointerup', onPointerUp)
      controls.removeEventListener('end', reportCamera)
      cancelAnimationFrame(state.frame)
      controls.dispose()
      state.geometry?.dispose()
      state.lines?.geometry.dispose()
      markerGeom.dispose()
      markerA.material.dispose()
      markerB.material.dispose()
      renderer?.dispose()
      canvas.remove()
    },
  }
}

export const Viewport = forwardRef(function Viewport({ mesh, fitKey, fitToken = 0, camera, measure, wireframe, edges, grid, dimmed, onCamera }, ref) {
  const host = useRef(null)
  const api = useRef(null)
  const latest = useRef({ mesh: null, fitKey: null, fitToken: 0, camera: null,
    options: { wireframe: false, edges: true, grid: true, measure: false } })
  const [note, setNote] = useState('')
  const [measureText, setMeasureText] = useState('')
  const onCameraRef = useRef(onCamera)
  onCameraRef.current = onCamera

  useEffect(() => {
    const el = host.current
    let stopped = false
    let teardown = null
    setNote('')
    viewportRuntime().then((runtime) => {
      if (stopped) return
      const mounted = mount(runtime, el, { setNote, setMeasure: setMeasureText,
        onCamera: (pose) => onCameraRef.current?.(pose) })
      api.current = mounted.api
      teardown = mounted.dispose
      // The props that arrived while the runtime was loading still apply.
      mounted.api.options(latest.current.options)
      mounted.api.setMesh(latest.current.mesh, true, latest.current.camera)
    }, (error) => {
      if (!stopped) setNote(error?.message || 'The 3D preview is unavailable.')
    })
    return () => {
      stopped = true
      api.current = null
      teardown?.()
    }
  }, [])

  useEffect(() => { latest.current.camera = camera }, [camera])

  // A new fitKey is a different model: frame it, from its remembered pose if it
  // has one. A new fitToken (an example or file loaded into the editor) frames
  // the next mesh from the isometric view.
  useEffect(() => {
    const newModel = latest.current.fitKey !== fitKey
    const refit = newModel || latest.current.fitToken !== fitToken
    latest.current.mesh = mesh
    if (mesh) { latest.current.fitKey = fitKey; latest.current.fitToken = fitToken }
    api.current?.setMesh(mesh, refit, newModel ? latest.current.camera : null)
  }, [mesh, fitKey, fitToken])

  useEffect(() => {
    latest.current.options = { wireframe, edges, grid, measure }
    api.current?.options(latest.current.options)
  }, [wireframe, edges, grid, measure])

  useImperativeHandle(ref, () => ({
    setView: (name) => api.current?.setView(name),
    fit: () => api.current?.fit(),
    snapshot: () => api.current?.snapshot() || null,
  }), [])

  return (
    <div className={`viewport${dimmed ? ' is-dimmed' : ''}`} ref={host} role="img"
      aria-label="3D model preview. Drag to rotate, right- or middle-drag to pan, scroll to zoom.">
      {/* never render a text node here: React would wipe the imperatively added canvas */}
      {note ? <div className="viewport-note">{note}</div> : null}
      {measure && measureText ? <div className="viewport-measure" role="status">{measureText}</div> : null}
    </div>
  )
})
