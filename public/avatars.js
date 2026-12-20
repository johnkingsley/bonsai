// =================================================================================
// Draw Bonsai's animal and robot avatars and animate speech and table reactions.
// The server uses the same animal list to validate human choices.
// =================================================================================

export const animals = [
  ['Maple','#f39248','#206c60','#f9e5ce','Fox'],
  ['Clover','#93ca70','#dc643d','#e2efd6','Frog'],
  ['Mochi','#fff4de','#b25778','#fae1dc','Rabbit'],
  ['Cedar','#b87c57','#436a99','#dae9ee','Bear'],
  ['Pip','#b9aabc','#b84b3c','#f1e4ef','Cat'],
  ['Biscuit','#ffda98','#227b85','#f9e5ce','Dog'],
  ['Birch','#a86a48','#b53d3d','#e2efd6','Moose'],
  ['River','#87b8ab','#356087','#dae9ee','Trout'],
  ['Sky','#65b8ed','#bd4d43','#f9e5ce','Bluebird'],
  ['Sunny','#ffbe50','#227b85','#fae1dc','Lion'],
  ['Acacia','#ffca65','#437348','#e2efd6','Giraffe'],
  ['Ziggy','#fffaf1','#e26c32','#dae9ee','Zebra'],
  ['Bubbles','#b6a1c7','#267b84','#f1e4ef','Hippo'],
  ['Rocky','#9cabb6','#b55137','#f9e5ce','Rhino'],
  ['Dash','#ffbc50','#36618f','#fae1dc','Cheetah'],
  ['Bamboo','#fffaf1','#427a49','#e2efd6','Panda'],
  ['Frost','#3f5267','#cc433b','#dae9ee','Penguin'],
  ['Hazel','#ae7149','#4d7047','#f9e5ce','Owl'],
  ['Bandit','#a1a1a9','#af483b','#f1e4ef','Raccoon'],
  ['Kip','#abbec9','#307667','#fae1dc','Koala']
]

// ================================================================================
// Draw a symmetrical pair of ears, paws or markings from one side.
//
// @param shape - Trusted SVG markup for the left side of an animal.
// ================================================================================
function pair(shape) {
  return shape + '<g transform="scale(-1 1)">' + shape + '</g>'
}

// ================================================================================
// Build an animal from fixed artwork with a separate head, mouth and limbs.
//
// @param index - Zero-based animal index or the reserved robot identifier.
// ================================================================================
function portrait(index) {
  if (index === 'robot') return robot()
  const [,fur,scarf,,species] = animals[index]
  const frog = species === 'Frog'
  const fish = species === 'Trout'
  const bird = ['Bluebird','Owl','Penguin'].includes(species)
  const eyeY = frog ? -65 : -31
  const eyeX = frog ? -49 : -39
  const round = '<circle cx="-70" cy="-77" r="32"/><circle cx="-70" cy="-77" r="17" fill="#804532" stroke="none"/>'
  const point = '<path d="M-83-35Q-100-145-70-115L-22-75"/><path fill="#f69e94" stroke="none" d="M-72-56L-78-103L-42-72Z"/>'
  const leaf = '<path d="M-45-54Q-104-46-105-101Q-49-106-45-54Z"/><path d="M-63-66L-91-87" stroke="#ad6753" stroke-width="10"/>'
  const muzzle = '<ellipse cy="9" rx="43" ry="32" fill="#fff0cf"/>'
  const snout = '<ellipse cy="4" rx="57" ry="37" fill="#edbc99"/>'+pair('<ellipse cx="-21" cy="-10" rx="6" ry="8" fill="#633f39"/>')
  const whiskers = pair('<path stroke="#493129" stroke-width="3" d="M-64 1l-39-5M-62 9l-36 10"/>')
  const bib = pair('<ellipse cx="-32" cy="-15" rx="44" ry="51" fill="#fff6da"/>')+'<ellipse cy="13" rx="50" ry="28" fill="#fff6da"/>'
  const spots = pair('<g fill="#584135"><circle cx="-53" cy="-57" r="6"/><circle cx="-26" cy="-69" r="5"/><circle cx="-70" cy="-32" r="5"/><circle cx="-16" cy="-49" r="4"/></g>')
  const ears = {
    Fox:'<path d="M-80-51Q-99-145-79-137Q-40-119-22-82"/><path fill="#793f34" stroke="none" d="M-71-70L-77-118Q-56-103-43-78"/>',
    Frog:'<circle cx="-49" cy="-68" r="36"/>',
    Rabbit:'<path d="M-62-61C-135-202-35-228-24-76"/><path d="M-49-80Q-96-202-39-84" fill="#f6b0a1" stroke="none"/>',
    Bear:round, Cat:point, Raccoon:point, Owl:point,
    Dog:'<path fill="#915537" d="M-22-75C-115-133-142 23-92 12Q-72 10-68-41Z"/>',
    Moose:'<path fill="#e4b46b" d="M-39-62C-146-104-133-194-113-144L-92-114Q-99-190-79-151L-61-111Q-52-157-42-132L-37-87Z"/>'+leaf,
    Trout:'<path fill="#d68e78" d="M-48-75Q-28-115 34-129L24-77Z"/>',
    Bluebird:'<path d="M0-74Q-68-127-8-108L0-102Z"/>',
    Lion:round, Cheetah:round, Hippo:'<circle cx="-57" cy="-83" r="18"/>',
    Giraffe:leaf+'<path d="M-32-68L-42-127" stroke-width="16" stroke="#955532"/><circle fill="#a1552a" cx="-42" cy="-131" r="13"/>',
    Zebra:leaf+'<path fill="#393539" d="M0-77L-43-124L-20-120L-17-151L0-134Z"/>',
    Rhino:leaf,
    Panda:'<circle cx="-65" cy="-79" r="32" fill="#393539"/>',
    Koala:'<circle cx="-88" cy="-57" r="43"/><circle cx="-89" cy="-57" r="30" fill="#ffcfbf" stroke="none"/>'
  }[species] || ''
  const mask = {
    Fox:'<path fill="#fff1ce" d="M-91-14Q-45-30 0 1Q45-30 91-14Q88 45 0 43Q-88 45-91-14"/>',
    Frog:'<ellipse cy="14" rx="59" ry="27" fill="#daf1a5"/>',
    Bear:muzzle, Lion:muzzle,
    Cat:muzzle+pair('<path fill="#655263" d="M-87-26l30 7-34 4M-24-84L-12-53L-6-86Z"/>')+whiskers,
    Dog:muzzle+'<ellipse cx="-42" cy="-33" rx="31" ry="35" fill="#bc7849"/>',
    Moose:snout,
    Trout:'<path fill="#ec9890" d="M-88-29Q0-6 88-29L91-6Q0 20-91-6Z"/><ellipse cy="16" rx="65" ry="25" fill="#f8eacd"/>'+spots,
    Bluebird:'<ellipse cy="9" rx="52" ry="32" fill="#ffd58b"/>',
    Giraffe:snout+pair('<path fill="#b96632" d="M-59-70l25-11 14 15-15 16-21-4ZM-81-42l15 7 2 17-26 4Z"/>'),
    Zebra:pair('<path fill="#403942" d="M-86-36L-54-25L-90-17M-62-67L-31-47L-45-77M-18-86L-5-42L0-87"/>')+'<ellipse cy="8" rx="50" ry="33" fill="#b7a3a1"/>',
    Hippo:snout+pair('<rect x="-33" y="25" width="14" height="21" rx="4" fill="ivory" stroke="#392d29" stroke-width="3"/>'),
    Rhino:snout+'<path fill="#fff2cc" stroke="#392d29" stroke-width="4" d="M-16-16Q-4-25 1-60Q12-42 16-16Q0-6-16-16Z"/>',
    Cheetah:muzzle+spots+pair('<path fill="#45362b" d="M-45-26Q-30-12-34 12Q-47-7-45-26"/>')+whiskers,
    Panda:pair('<ellipse cx="-39" cy="-31" rx="23" ry="29" transform="rotate(33 -39 -31)" fill="#49404a"/>'),
    Raccoon:pair('<path fill="#403e46" d="M-90-18Q-47-72-11-36L-6-9Q-43 6-90-18"/>')+muzzle,
    Owl:bib+pair('<circle cx="-39" cy="-31" r="24" fill="#f5be56"/>'),
    Penguin:bib,
    Koala:'<ellipse cy="-17" rx="16" ry="21" fill="#433538"/>'
  }[species] || ''
  let nose = '<path fill="#382921" d="M-10-10Q-14-19 0-18Q14-19 10-10Q0 3-10-10"/>'
  if (bird) nose = '<path fill="#ff9e25" stroke="#733719" stroke-width="3" d="M-16-12Q0-26 16-12L0 2Z"/>'
  if (frog || species==='Zebra') nose = pair('<circle cx="-11" cy="-13" r="3" fill="#473a32"/>')
  if (fish || ['Hippo','Moose','Rhino','Giraffe','Koala'].includes(species)) nose = ''
  const mane = species==='Lion' ? '<path fill="#b55227" d="M0-121Q37-154 59-114Q114-120 112-67Q154-38 118-4Q128 42 81 42Q55 79 0 54Q-55 79-81 42Q-128 42-118-4Q-154-38-112-67Q-114-120-59-114Q-37-154 0-121Z"/>' : ''
  const feet = fish ? '<path fill="#e79b79" d="M0 100Q-53 106-65 154Q-27 156 0 135Q27 156 65 154Q53 106 0 100Z"/>' :
    pair(`<ellipse cx="-33" cy="134" rx="24" ry="17" fill="${bird?'#ffa432':fur}"/>`)
  const arm = fish || bird ? `<path class="arm" fill="${fish?'#e79b79':fur}" d="M-47 55Q-98 42-88 109Q-43 98-47 55Z"/>` :
    `<rect class="arm" fill="${species==='Panda'?'#393539':fur}" x="-79" y="54" width="34" height="62" rx="17" transform="rotate(18 -62 58)"/>`
  return `<g stroke="#392d29" stroke-width="5" stroke-linejoin="round" stroke-linecap="round" fill="${fur}">
    ${species==='Fox'?'<path d="M46 123Q134 154 129 37Q51 45 46 123"/><path fill="#fff2d7" d="M85 55Q100 42 129 37Q131 67 119 88L108 68L99 75Z"/>':''}
    ${feet}
    <path d="M-42 23Q-107 141 0 134Q107 141 42 23Z"/>
    <ellipse cy="94" rx="33" ry="32" stroke="none" fill="#fff4db"/>
    ${pair(arm)}
    <path fill="${scarf}" d="M19 47L52 39L70 89L40 97Z"/>
    <rect x="-66" y="23" width="132" height="39" rx="19" fill="${scarf}"/>
    <g class="head">
      ${mane}
      ${fish ? ears : pair(ears)}
      <path d="M-92-13Q-88-90 0-89Q88-90 92-13C100 62-100 62-92-13Z"/>
      <g stroke="none">
        ${mask}
        ${pair(`<g transform="translate(${eyeX} ${eyeY})"><g class="eye">
          ${frog?'<circle r="24" fill="#fffae5"/>':''}
          <ellipse rx="9" ry="13" fill="#332920"/><circle cx="-3" cy="-5" r="3.5" fill="white"/>
        </g></g><ellipse cx="-60" cy="${frog?-26:-7}" rx="13" ry="7" fill="#f47f71" opacity=".75"/>`)}
        ${nose}
      </g>
      <g class="grief" transform="translate(0 ${eyeY})">
        ${pair(`<path d="M${eyeX-12} -16q16 0 23 -10" stroke="#392d29" fill="none"/>`)}
        <g transform="translate(${13-eyeX} 11)">
          <path d="M0 0C-3 7-11 14-8 21A9 9 0 0 0 8 21C11 14 3 7 0 0Z" fill="#83d7fa" stroke="#377598" stroke-width="2"/>
          <circle cx="-3" cy="17" r="3" fill="white" stroke="none"/>
        </g>
      </g>
      <path class="mouth" fill="#582530" stroke-width="4" d="M-15 7Q0 17 15 7"/>
      <path class="tongue" fill="#ff9587" stroke="none"/>
    </g></g>`
}

// =================================================================================
// Build a robot with a mint enamel case, antenna and illuminated face panel.
// =================================================================================
function robot() {
  return `<g stroke="#203849" stroke-width="6" stroke-linejoin="round" fill="#88d7ce">
    ${pair('<rect x="-56" y="120" width="45" height="30" rx="12" fill="#476a80"/>')}
    <rect x="-56" y="29" width="112" height="103" rx="26"/>
    <rect x="-33" y="68" width="66" height="35" rx="9" fill="#203849"/>
    <path d="M-19 80v11M-1 80v11M17 80v11" stroke="#ffce53" stroke-width="10"/>
    ${pair('<g class="arm"><rect x="-84" y="49" width="32" height="63" rx="16" fill="#476a80"/><circle cx="-68" cy="106" r="18" fill="#ffce53"/></g>')}
    <g class="head">
      <path d="M0-83v-48"/><circle cy="-132" r="16" fill="#ffce53"/>
      ${pair('<rect x="-117" y="-51" width="32" height="58" rx="11" fill="#ffce53"/>')}
      <rect x="-100" y="-94" width="200" height="142" rx="43"/>
      <rect x="-79" y="-73" width="158" height="105" rx="29" fill="#203849"/>
      ${pair('<g transform="translate(-39 -27)"><rect class="eye" x="-11" y="-17" width="22" height="34" rx="9" stroke="none" fill="#9fffee"/></g>')}
      <g class="grief" stroke="#9fffee">
        ${pair('<path d="M-53-46l24-11"/>')}
        <path fill="#69bcff" stroke="none" d="M56-11Q34 20 56 20Q78 20 56-11"/>
      </g>
      <path class="mouth" stroke="#ffce53" fill="#ffce53" d="M-15 7Q0 17 15 7"/>
      <path class="tongue"/>
    </g></g>`
}

// A shadow must follow its own actor even when two people choose the same animal.
let nextActor = 0

// =================================================================================
// Return an upright SVG. Only live portraits carry a participant name.
//
// @param id - Animal index or robot identifier, or null for a pending choice.
// @param escapedName - HTML-escaped participant name, omitted for picker thumbnails.
// @param position - Trusted SVG position attributes for a board nest, empty elsewhere.
// =================================================================================
export function avatar(id, escapedName = '', position = '') {
  if (id == null) return ''
  const actor = 'avatar-actor-' + ++nextActor
  const label = id === 'robot' ? 'Robot' : animals[id][4]
  return `<svg class="avatar" role="img" aria-label="${label}" viewBox="-165 -205 330 400"
    ${position} ${escapedName ? `data-person="${escapedName}"` : ''}>
    ${escapedName ? `<use class="avatar-shadow" href="#${actor}" filter="url(#avatar-shadow)" aria-hidden="true"/>` : ''}
    <g class="actor" id="${actor}">${portrait(id)}</g>
    <path class="sparkle" fill="#ffcd36" stroke="#995611" stroke-width="3"
      d="M-133-112l7 20 15 7-15 6-7 20-7-20-15-6 15-7Z M125 25l8 22 18 8-18 7-8 22-8-22-18-7 18-8Z"/>
  </svg>`
}

const reactions = new Map()
const dances = new Map()
let finale = null

// =================================================================================
// Use the fireworks clock for seated players only. Viewers keep their own reactions.
//
// @param seconds - Elapsed fireworks time in seconds, or null when the show ends.
// @param results - Map of player names to win status, omitted when the show ends.
// =================================================================================
export function setFireworksTime(seconds, results) {
  finale = seconds == null ? null : { age: seconds * 1000, results }
}

// =================================================================================
// Hold future home dances separately so a queued track cannot erase an active
// expression or another home entry during a split seven.
//
// @param name - Display name of the owner of the pawn that reached home.
// @param start - Browser timestamp in milliseconds when the music begins.
// =================================================================================
export function scheduleDance(name, start) {
  if (!dances.has(name)) dances.set(name, [])
  dances.get(name).push(start)
}

// =================================================================================
// Keep five-second expressions independent of board redraws and polling.
//
// @param name - Unique room display name of the affected participant.
// @param kind - Either sad or dance.
// @param start - Browser timestamp in milliseconds, defaulting to now.
// =================================================================================
export function react(name, kind, start = performance.now()) {
  reactions.set(name, { kind, start })
}

// =================================================================================
// Refresh visible portraits at most thirty times a second. Idle faces only blink.
//
// @param level - Function returning a participant's voice level from zero to one.
// @param reduced - Live reduced-motion media query.
// =================================================================================
export function animateAvatars(level, reduced) {
  let last = 0
  document.addEventListener('visibilitychange',

    // Discard missed dances when the game sound queue is silenced in the background.
    () => {
      if (document.hidden) dances.clear()
    }
  )

  // Sample the call and apply reactions to the current board and viewer list.
  function frame(now) {
    requestAnimationFrame(frame)
    if (now - last < 33 || document.hidden) return
    last = now
    for (const [name, starts] of dances) {
      while (starts.length && starts[0] + 5000 <= now) starts.shift()
      if (!starts.length) dances.delete(name)
    }
    for (const [name, reaction] of reactions) {
      if (now >= reaction.start + 5000) reactions.delete(name)
    }
    for (const svg of document.querySelectorAll('.avatar[data-person]')) {
      const name = svg.dataset.person
      const reaction = reactions.get(name)
      // An absent result keeps ordinary reactions independent of the fireworks.
      const won = finale?.results.get(name)
      const sad = won === undefined ? reaction?.kind === 'sad' : !won
      const start = reaction?.kind === 'dance' ? reaction.start : dances.get(name)?.[0]
      const age = won ? finale.age : now - start
      const dance = won ?? (age >= 0)
      const blink = !reduced.matches && now % 3700 < 115
      const target = level(name)
      const v = target < .02 ? 0 : target
      const state = [sad, dance, blink, v].join()
      if (svg.faceState === state && !dance && !v) continue
      svg.faceState = state
      svg.classList.toggle('speaking', v > 0)
      svg.classList.toggle('sad', sad)
      svg.classList.toggle('dancing', dance)
      const hop = dance && !reduced.matches ? Math.sin(age * Math.PI * .003) : 0
      const lift = Math.abs(hop)
      const nod = reduced.matches ? 0 : v * 7
      const width = 15 - 4 * v
      const height = 12 + 18 * v
      svg.querySelector('.mouth').setAttribute('d', sad ?
        `M-${width} 18Q0 ${1-10*v} ${width} 18Q0 ${1+36*v} -${width} 18Z` :
        `M-${width} 7Q0 ${17-19*v} ${width} 7C${width} ${height+6*v} -${width} ${height+6*v} -${width} 7`)
      svg.querySelector('.tongue').setAttribute('d', !sad && v>.34 ?
        `M-6 ${height-3}q6 -6 12 0q-6 ${5*v} -12 0` : '')
      svg.querySelector('.head').setAttribute('transform',
        `translate(0 ${nod+(sad?9:0)}) rotate(${nod*Math.sin(now*.004)-hop*9+(sad?6:0)})`)
      svg.querySelector('.actor').setAttribute('transform', `translate(${hop*25} ${-lift*24}) rotate(${hop*7})`)
      for (const eye of svg.querySelectorAll('.eye')) eye.setAttribute('transform', blink ? 'scale(1 .09)' : '')
      for (const arm of svg.querySelectorAll('.arm')) arm.setAttribute('transform', `rotate(${18+lift*112} -62 58)`)
    }
  }
  requestAnimationFrame(frame)
}
