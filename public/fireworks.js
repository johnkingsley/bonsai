// =================================================================================
// Celebrate a win by drawing fireworks above each winning nest in time with the
// game's sound effects.
// =================================================================================

import { setFireworksTime } from './avatars.js'
import { fireworksDuration, startFireworks } from './sounds.js'

// Impact times in matucha's recording, relative to the excerpt start.
const bursts = [0.44, 1.12, 2.13, 2.77, 3.08, 3.29, 4.74]

// =================================================================================
// Create a timed burst near a nest, saving the largest burst for the finale.
//
// @param { center: [x, y], color } - Winning nest's center in board coordinates
//   and its player color.
// @param time - Burst time in seconds from the start of the recording.
// @param index - Zero-based position in the burst sequence.
// =================================================================================
function shell({ center: [x, y], color }, time, index) {
  const finale = index === bursts.length - 1
  const count = finale ? 76 : 48
  const sparks = Array.from({ length: count },

    // Spread sparks around a circle and vary their speed, lifetime and color.
    (_, i) => {
      const angle = (i + Math.random() * 0.5) * 2 * Math.PI / count
      const speed = (finale ? 68 : 56) * (0.32 + Math.random() * 0.68)
      return {
        dx: Math.cos(angle) * speed,
        dy: Math.sin(angle) * speed,
        life: 0.68 + Math.random() * 0.52,
        color: [color, '#ffb21a', '#fff2aa', '#ff7644', '#67e7ff', '#fff'][i % 6],
      }
    }
  )
  return { x: x + (finale ? 0 : (index % 3 - 1) * 16), y: y - 8, time, sparks }
}

// =================================================================================
// Draw one rising shell or its fading sparks at the current playback time.
//
// @param ctx - Canvas drawing context scaled to board coordinates.
// @param { x, y, time, sparks } - Burst center x and y, scheduled time in seconds
//   and spark trajectories.
// @param now - Seconds elapsed since the celebration started.
// =================================================================================
function drawShell(ctx, { x, y, time, sparks }, now) {
  const age = now - time
  if (age < -0.4 || age > 1.2) return
  if (age < 0) {
    const height = age * age * 310
    ctx.globalAlpha = Math.min(1, (age + 0.4) * 8)
    ctx.strokeStyle = '#ffcc45'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(x, y + height + 10)
    ctx.lineTo(x, y + height)
    ctx.stroke()
    return
  }

  // Drag slows the sparks as gravity bends their trails toward the board.
  const distance = 1 - Math.exp(-4.2 * age)
  const tail = Math.max(0, distance - 0.44 * (1 - age / 1.2))
  ctx.globalAlpha = Math.max(0, 1 - age * 1.6)
  const glow = ctx.createRadialGradient(x, y, 0, x, y, 34)
  glow.addColorStop(0, '#fffad0')
  glow.addColorStop(0.3, '#ffac38b0')
  glow.addColorStop(1, '#ff704000')
  ctx.fillStyle = glow
  ctx.fillRect(x - 34, y - 34, 68, 68)
  for (const { dx, dy, life, color } of sparks) {
    if (age >= life) continue
    const progress = age / life
    const px = x + dx * distance
    const py = y + dy * distance + 23 * age * age
    ctx.globalAlpha = (1 - progress ** 2) * (0.86 + 0.14 * Math.sin(dx + age * 39))
    ctx.strokeStyle = color
    ctx.lineWidth = 2.5 - progress * 1.8
    ctx.beginPath()
    ctx.moveTo(x + dx * tail, y + dy * tail + 23 * Math.max(0, age - 0.09) ** 2)
    ctx.lineTo(px, py)
    ctx.stroke()
    ctx.fillStyle = '#fff9df'
    ctx.beginPath()
    ctx.arc(px, py, 1.8 - progress, 0, Math.PI * 2)
    ctx.fill()
  }
}

// =================================================================================
// Add a temporary canvas over the board and start the celebration clock.
//
// @param stage - Board container that receives the temporary canvas.
// @param nests - Winning nests, each with a center point and player color.
// @param reducedMotion - Live media query indicating whether the viewer prefers
//   reduced motion.
// @param results - Map of seated names to whether each player won.
// =================================================================================
export function fireworks(stage, nests, reducedMotion, results) {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.width = canvas.height = 920
  const ctx = canvas.getContext('2d')
  const elapsed = startFireworks()
  if (!ctx) return
  stage.append(canvas)
  ctx.scale(2, 2)
  ctx.lineCap = 'round'
  const shells = nests.flatMap(

    // Give every winning nest the full sequence of recorded bursts.
    (nest) => bursts.map(

      // Match this shell to an impact in the soundtrack.
      (time, i) => shell(nest, time, i)
    )
  )
  const shadows = nests.map(

    // Shade the board behind the burst so the bright sparks stand out.
    ({ center: [x, y] }) => {
      const shade = ctx.createRadialGradient(x, y, 0, x, y, 91)
      shade.addColorStop(0, 'rgba(23, 17, 47, 0.24)')
      shade.addColorStop(0.45, 'rgba(45, 33, 76, 0.10)')
      shade.addColorStop(1, '#39205100')
      return shade
    }
  )

  // Paint the active bursts and remove the overlay when playback ends, the board
  // disappears or motion should stop.
  function frame() {
    const now = elapsed()
    if (now >= fireworksDuration || !canvas.isConnected || document.hidden || reducedMotion.matches) {
      setFireworksTime(null)
      canvas.remove()
      return
    }
    setFireworksTime(now, results)
    ctx.clearRect(0, 0, 460, 460)
    ctx.globalAlpha = Math.min(1, now * 4, (fireworksDuration - now) * 3)
    for (const shade of shadows) {
      ctx.fillStyle = shade
      ctx.fillRect(0, 0, 460, 460)
    }
    ctx.globalCompositeOperation = 'lighter'
    for (const burst of shells) drawShell(ctx, burst, now)
    ctx.globalCompositeOperation = 'source-over'
    requestAnimationFrame(frame)
  }
  frame()
}
