// =================================================================================
// Browser client. The startup code at the end loads the homepage or a room.
// lobby() renders the waiting room and table() renders a game in progress.
// The server supplies legal moves. This file previews them and sends the choice back.
// =================================================================================

import { animals, avatar, animateAvatars, react, scheduleDance } from './avatars.js'
import { danceDuration, replaySteps, travelMs } from './timing.js'
import {
  homeDance, captureClips, prepareSounds, setupSounds, soundMove, soundCapture, waitForSounds,
} from './sounds.js'
import { fireworks } from './fireworks.js'
import { setupVoice, voiceLevel } from './voice.js'

// =================================================================================
// Find the first page element matching a CSS selector.
//
// @param q - CSS selector for the requested page element.
// =================================================================================
const $ = (q) => document.querySelector(q)
const main = $('main'),
  modal = $('dialog')
const icons = {
  admin: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 11l3 3 5-5',
  logout: 'M11 4H4v16h7M9 12h12m-5-5 5 5-5 5',
  book: 'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  calendar: 'M5 5h14q2 0 2 2v13H3V7q0-2 2-2M7 3v4m10-4v4M3 10h18M8 15h2m4 0h2',
  people:
    'M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M2 20v-1a7 5 0 0 1 14 0v1M16 4a4 4 0 0 1 0 8m2 3q4 1 4 5',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  play: 'M6 4v16l13-8z',
  join: 'M10 4h10v16H10M2 12h13m-5-5 5 5-5 5',
  copy: 'M8 8h13v13H8zM4 16H3V3h13v1',
  cards: 'M8 5h12v16H8zM5 18 2 4l11-2m1 9-2 2 2 2 2-2z',
}

// =================================================================================
// Build a decorative SVG from the named icon, or return empty markup.
//
// @param i - Key in the icon table. An empty key omits the icon.
// =================================================================================
function icon(i) {
  return i
    ? /* HTML */ `
        <svg
          class="icon"
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="${i === 'play' ? 'currentColor' : 'none'}"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="1.8"
        >
          <path d="${icons[i]}" />
        </svg>
      `
    : ''
}

// =================================================================================
// Escape user-supplied text before inserting it into HTML templates.
//
// @param s - Value to convert to text and escape for HTML.
// =================================================================================
const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

// =================================================================================
// Build a button whose data attribute routes clicks to the shared action handler.
//
// @param action - Action identifier read by the shared click handler.
// @param label - Button content as HTML. Escape user text before passing it in.
// @param ico - Optional icon key, empty by default.
// @param cls - Optional CSS class names, empty by default.
// =================================================================================
const button = (action, label, ico = '', cls = '') =>
  `<button type="button" class="${cls}" data-do="${action}">${icon(ico)}${label}</button>`

// =================================================================================
// Show a game time in the browser's local time zone.
//
// @param t - Game time in milliseconds since the Unix epoch.
// =================================================================================
const when = (t) =>
  new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// home holds account and game summaries. room holds the latest server view.
// selected contains card IDs and prefix contains the move steps chosen so far.
let home,
  room,
  timer,
  selected = [],
  prefix = [],
  busy = false
let code = new URLSearchParams(location.search).get('game')
// History state survives refresh without adding guest credentials to shared links.
let guestKey = history.state?.code === code ? history.state.guestKey : undefined
// Keep registration secrets out of HTTP request URLs and remove them from browser history.
let invite = location.hash.match(/^#register=([\w-]{32})$/)?.[1]
if (invite) history.replaceState(null, '', location.pathname + location.search)
const recovery = location.hash.match(/^#recover=([0-3])\.([a-f0-9]{64})$/)

// =================================================================================
// Build a shareable room URL containing only the game code.
//
// @param c - Room code to include in the link.
// =================================================================================
const url = (c) => location.origin + '/?game=' + c

// =================================================================================
// Show a temporary notice and restart its dismissal timer.
//
// @param msg - Plain text to display in the temporary notice.
// =================================================================================
function toast(msg) {
  $('#toast').textContent = msg
  $('#toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(

    // Hide the notice once its display time runs out.
    () => ($('#toast').hidden = true), 3600)
}

// =================================================================================
// Post an operation and return the parsed result. Borrowed tabs use a guest key
// and omit account cookies.
// Include the room code and last known revision when available.
//
// @param op - Server operation name.
// @param data - Extra request fields, empty by default. These can override the
//   room code or revision.
// @param signal - Optional AbortSignal for cancelling the request.
// =================================================================================
async function api(op, data = {}, signal) {
  const response = await fetch('/api', {
    method: 'POST',
    credentials: guestKey ? 'omit' : 'same-origin',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, code, rev: room?.rev, ...data, guestKey }),
  })
  const result = await response.json()
  if (result.error) throw Error(result.error)
  return result
}

// =================================================================================
// Render navigation and the list of games this player can resume.
//
// @param watching - True for a joined viewer. Defaults to false on initial load.
// =================================================================================
function welcome(watching = false) {
  if (guestKey) {
    $('.brand').removeAttribute('href')
    $('#nav').innerHTML = button('rules', 'How to play', 'book', 'plain')
    return
  }
  $('#nav').innerHTML =
    (home.user?.role === 'admin' ? '<a class="admin-link" href="/admin">Admin</a>' : '') +
    button('rules', 'How to play', 'book', 'plain') +
    (home.user
      ? '<i></i>' + button('logout', 'Sign out', '', 'outline')
      : watching ? '' : '<i></i>' + button('login', 'Sign in', '', 'plain') + button('register', 'Use invitation'))
  if (code) {
    for (const item of document.querySelectorAll('#nav .admin-link, #nav button')) {
      const action = item.dataset.do
      if (action === 'register') continue
      const label = item.textContent.trim()
      item.title = label
      item.setAttribute('aria-label', label)
      const symbol = { rules: 'book', login: 'join', logout: 'logout' }[action] || 'admin'
      item.innerHTML = icon(symbol) + '<span>' + label + '</span>'
    }
    return
  }

  const rows = home.rooms
    .sort(

      // Put games in progress first, then show later times before earlier ones.
      (a, b) => Number(b.status === 'Playing') - Number(a.status === 'Playing') || b.time - a.time
    )
    .map(

      // Render a game summary with its status and resume link.
      (r) => /* HTML */ `
        <a class="row" href="${url(r.code)}" data-resume>
          <div>
            <strong>${esc(r.name)}</strong>
            <small>${when(r.time)} · ${r.count}/${r.n} players</small>
          </div>
          <span class="resume">
            ${r.status === 'Playing'
              ? 'Resume game'
              : r.status === 'Waiting'
                ? 'Open lobby'
                : 'Finished'}
            →
          </span>
        </a>
      `
    )
    .join('')

  main.innerHTML = /* HTML */ `
    <section class="hero">
      <div class="intro">
        <div class="suits">
          ♠
          <em>♥</em>
          ♣
          <em>♦</em>
        </div>
        <h1>Bonsai</h1>
        <p>Play your cards, move your pawns, and race your opponents home.</p>
        <div class="meta">
          ${icon('people')} 2–4 players
          <b></b>
          ${icon('globe')} Online multiplayer
        </div>
        <div class="actions">
          ${home.user
            ? button('new', 'Play now', 'play') +
              button('schedule', 'Schedule a game', 'calendar', 'outline')
            : button('join', 'Join with code', 'join') +
              button('login', 'Sign in to host', '', 'outline')}
        </div>
      </div>
      <img class="art" src="/tree.webp" alt="Bonsai tree with playing cards and two wooden pawns" />
    </section>
    <section class="games">
      <div class="heading">
        <h2>Your games</h2>
        ${home.user ? button('join', 'Join with code', 'join', 'plain') : ''}
      </div>
      ${rows ||
      /* HTML */ `
        <div class="empty">
          <span>${icon('calendar')}</span>
          <div>
            <strong>${home.user ? 'No games scheduled' : 'Have a game invitation?'}</strong>
            <small>
              ${home.user
                ? 'Schedule a game and invite your friends.'
                : 'Open the link from your host or enter the game code. No account needed.'}
            </small>
          </div>
          ${home.user
            ? button('schedule', 'Schedule a game', '', 'outline')
            : ''}
        </div>
      `}
    </section>
  `
}

// =================================================================================
// Replace the shared dialog content and open it if needed.
//
// @param title - Heading inserted as HTML.
// @param html - Dialog body markup with any user text already escaped.
// =================================================================================
function show(title, html) {
  $('#content').innerHTML = '<h2>' + title + '</h2>' + html + '<p id="error" role="alert"></p>'
  if (!modal.open) modal.showModal()
}

// =================================================================================
// Build a required input with its label and any extra field attributes.
//
// @param label - Visible label for the required field.
// @param name - Field name submitted with the form.
// @param type - HTML input type, defaulting to text.
// @param extra - Additional HTML attributes, empty by default.
// =================================================================================
const input = (label, name, type = 'text', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" required ${extra}></label>`

// =================================================================================
// Prefill the display name from the signed-in account when available.
// =================================================================================
const nameInput = () =>
  input('Display name', 'name', 'text', 'maxlength="24" value="' + esc(home.user?.name || '') + '"')

// =================================================================================
// Group the fields and submit button under the operation the server expects.
//
// @param op - Operation identifier used when the form is submitted.
// @param fields - Markup for the form controls.
// @param label - Text for the submit button.
// =================================================================================
const form = (op, fields, label) =>
  `<form data-op="${op}">${fields}<button>${label}</button></form>`
let scheduling = false

// =================================================================================
// Let the account holder join an invitation or lend this tab to a guest.
// =================================================================================
function chooseIdentity() {
  show('Who’s joining?', `
    <p>Join <strong>${esc(home.invitation.name)}</strong> with your account or let someone else use this tab.</p>
    <div class="identity-options">
      ${button('account', 'Join as ' + esc(home.user.name), 'join')}
      ${button('different', 'Join as a different person', 'people', 'outline')}
    </div>
  `)
}

// =================================================================================
// Ask for a guest display name without signing out the account holder.
// =================================================================================
function guestName() {
  show('Join as a guest', `
    <p>Enter a name for <strong>${esc(home.invitation.name)}</strong>. Refreshing this tab keeps the guest in the game.</p>
    <p>Your account stays signed in elsewhere in this browser. Use a separate browser profile if you’re lending the whole device.</p>
    ${form('guest', input('Display name', 'name', 'text', 'maxlength="24" autocomplete="off"'), 'Join game')}
    ${button('identity', 'Back', '', 'plain')}
  `)
  $('#content input').focus()
}

// =================================================================================
// Show the sign-in form or collect the extra details for an invited account.
//
// @param register - True for registration. A false or omitted value opens sign-in.
// =================================================================================
function auth(register) {
  const title = register ? 'Create account' : 'Sign in'
  show(
    title,
    (register
      ? '<p>Accounts are invitation only. Enter the email address your server administrator invited. You can join a game without an account.</p>'
      : scheduling
        ? '<p>Sign in to schedule a game. Guests only need a game link.</p>'
        : '') +
      form(
        register ? 'register' : 'login',
        (register
          ? input(
              'Account invitation code',
              'invite',
              'text',
              'autocomplete="off" autocapitalize="none" spellcheck="false" value="' + (invite || '') + '"'
            ) +
            nameInput()
          : '') +
          input('Email', 'email', 'email') +
          input(
            'Password',
            'password',
            'password',
            'minlength="8" placeholder="At least 8 characters"'
          ),
        title
      ) +
      button(
        register ? 'login' : 'register',
        register ? 'Already registered? Sign in' : 'Use an account invitation',
        '',
        'plain'
      )
  )
}

// =================================================================================
// Prepare a local date and time field for a scheduled game.
//
// @param time - Optional meeting timestamp in milliseconds since the Unix epoch.
//   Leave it out for a blank field.
// =================================================================================
function meetingInput(time) {
  const local = time && new Date(time - new Date(time).getTimezoneOffset() * 60000)
  return input('Date and time · ' + Intl.DateTimeFormat().resolvedOptions().timeZone,
    'time', 'datetime-local', local ? 'value="' + local.toISOString().slice(0, 16) + '"' : '')
}

// =================================================================================
// Open the scheduling dialog so the host can choose a meeting time.
// =================================================================================
function schedule() {
  scheduling = true
  if (!home.user) return auth(false)
  show('Schedule a game', form('create', meetingInput(), 'Open lobby'))
}

// =================================================================================
// Prefill the lobby editor with the current game details.
// =================================================================================
function editDetails() {
  const name = room.players[room.me] ?? room.viewers[room.viewer]
  show('Game details', form('configure',
    input('Game name', 'title', 'text', 'maxlength="24" value="' + esc(room.name) + '"') +
    input('Your display name', 'name', 'text', 'maxlength="24" value="' + esc(name) + '"') +
    (room.scheduled ? meetingInput(room.time) : ''), 'Save changes'))
}

// =================================================================================
// Display the rules, card actions and media credits.
// =================================================================================
function rules() {
  const licenses = {
    'CC BY-NC 4.0': 'licenses/by-nc/4.0',
    CC0: 'publicdomain/zero/1.0',
    'CC BY 3.0': 'licenses/by/3.0',
    'CC BY 4.0': 'licenses/by/4.0',
  }
  const credits = [
    { id: 339369, label: 'Gate closing', title: 'big-gate-close.wav', by: 'newagesoup', license: 'CC BY 4.0' },
    { id: 804776, label: 'Home bell', title: 'BELLHand-Samsung Galaxy Smartphone, CU_Desk, Winning Signal_Nicholas Judy_TDC', by: 'designerschoice', license: 'CC BY 4.0' },
    { id: 332148, label: 'Fireworks', title: 'fireworks_city-periphery_2016.wav', by: 'matucha', license: 'CC BY 4.0' },
    { id: 743442, label: 'Home dance', title: 'Happy Song (loop ver.1)', by: 'AudioCoffee', license: 'CC BY-NC 4.0' },
    ...captureClips,
  ]
  show(
    'How to play',
    /* HTML */ `
      <article tabindex="0" aria-label="Game rules and sound credits">
        <h3>Race home</h3>
        <p>
          Get all four pawns home. With four players, opposite seats are partners and both must
          finish. Once you finish, play your partner’s pawns. With two or three players, race
          individually.
        </p>
        <h3>Deal and exchange</h3>
        <p>
          Low cut deals. Play starts on the dealer’s left. Pass one card face down to your partner,
          or to the left with three players. First deal is five cards, then four until the deck runs
          short and the deal rotates. With two players, deal six and exchange two, except the final
          three-card hand with no exchange.
        </p>
        <h3>On your turn</h3>
        <p>
          Pick a card and a move. An Ace, King or Joker can leave the nest for your start. Otherwise
          move clockwise by value (A = 1, J = 11, Q = 12, K = 13). A Joker can only get out. If you
          can move, you must. If no card can move, discard one card (Jokers last) or discard all
          remaining cards and sit out until the next deal.
        </p>
        <p>
          A black gate marks a blocked start. Skip empty starts when counting. Landing on any pawn sends
          it back to its nest. Enter your own home by exact count. Home pawns are safe and cannot be
          jumped.
        </p>
        <h3>Special cards</h3>
        <p>
          <b>4</b>
          moves backward four. You can back out of start but cannot cross a start backward.
        </p>
        <p>
          <b>7</b>
          sends every pawn passed or landed on back to its nest. Split seven forward spaces among
          pawns, including your partner’s after filling your home. Use all seven.
        </p>
        <p>
          <b>Jack</b>
          moves eleven or swaps with a different color on the track. Starts and homes are protected.
        </p>
        <details class="sound-credits">
          <summary><span aria-hidden="true">♫</span> Sound credits</summary>
          <p>
            Recordings from <a href="https://freesound.org/" target="_blank" rel="noopener">Freesound.org</a>
            were converted to 16 kHz mono. Some clips were trimmed, faded or adjusted for volume.
          </p>
          <p>Home dance music by <a href="https://www.audiocoffee.net/" target="_blank" rel="noopener">AudioCoffee</a>.
            First five seconds, faded and lowered in volume. Noncommercial use only.</p>
          <ul>
            ${credits.map(

              // Keep the original title available alongside the shorter game label.
              ({ id, label, title, by, license }) => `
                <li>
                  <a href="https://freesound.org/s/${id}/" title="${esc(title)}" target="_blank" rel="noopener">${esc(label)}</a>
                  <span>${esc(by)}</span>
                  <a href="https://creativecommons.org/${licenses[license]}/" target="_blank" rel="noopener">${license}</a>
                </li>
              `
            ).join('')}
          </ul>
        </details>
      </article>
    `
  )
}

// Seat colors and card labels. Keep the suit order consistent with the card IDs.
const colors = ['#b01038', '#245d9b', '#247450', '#8223b7']
const names = ['Red', 'Blue', 'Green', 'Purple']

// =================================================================================
// Map seats to board sides. Two players sit opposite each other.
//
// @param i - Zero-based player seat in server order.
// =================================================================================
const side = (i) => (room.n === 2 ? i * 2 : i)

// =================================================================================
// Look up the display color for a seat.
//
// @param i - Zero-based player seat in server order.
// =================================================================================
const color = (i) => colors[side(i)]

// =================================================================================
// Label the four pawns of each color A through D.
//
// @param id - Pawn ID whose position within its group of four determines the
//   letter.
// =================================================================================
const pawnLetter = (id) => 'ABCD'[id % 4]

// =================================================================================
// Combine the color and letter so a move identifies one pawn unambiguously.
//
// @param id - Pawn ID combining the owner's seat and the pawn's index within that
//   seat.
// =================================================================================
const pawn = (id) => names[side(id >> 2)] + ' ' + pawnLetter(id)

// =================================================================================
// Decode the rank and suit for a card ID, treating both Jokers alike.
//
// @param c - Card ID from 0 to 53, including both Jokers.
// =================================================================================
const cardName = (c) =>
  c >= 52
    ? 'Joker'
    : 'A 2 3 4 5 6 7 8 9 10 J Q K'.split(' ')[c % 13] + '♠♥♣♦'[Math.floor(c / 13)]

// =================================================================================
// Choose the red text style for hearts and diamonds.
//
// @param c - Card ID whose suit determines the text color.
// =================================================================================
const suitClass = (c) => ([1, 3].includes(Math.floor(c / 13)) ? 'red' : '')

// =================================================================================
// Draw in local coordinates. Reversing direction puts the two swap arrows
// on opposite sides. Adjacent holes need a higher arc to fit the arrowhead.
//
// @param [x, y] - Starting point in SVG board coordinates.
// @param [tx, ty] - Destination point in the same coordinate system.
// =================================================================================
function curvedArrow([x, y], [tx, ty]) {
  const distance = Math.hypot(tx - x, ty - y)
  const angle = Math.atan2(ty - y, tx - x) * 180 / Math.PI
  const path = distance < 42
    ? `M4 -10 C4 -28 ${distance - 4} -28 ${distance - 4} -12`
    : `M9 -7 C${distance / 3} -23 ${distance * 2 / 3} -23 ${distance - 10} -8`
  return `transform="translate(${x} ${y}) rotate(${angle})" d="${path}"`
}

// =================================================================================
// Build a path through the track holes and shorten both ends.
// Leave room for the pawn and arrowhead, even for a single 20-unit step.
//
// @param points - Ordered SVG points along the path, including both endpoints.
// =================================================================================
function trackArrow(points) {

  // Move an endpoint toward the next point along the track.
  const inset = ([x, y], [tx, ty], amount) => [
    x + Math.sign(tx - x) * amount,
    y + Math.sign(ty - y) * amount,
  ]
  const start = inset(points[0], points[1], 10)
  const end = inset(points.at(-1), points.at(-2), points.length === 2 ? 1 : 9)
  return `d="M${[start, ...points.slice(1, -1), end].join(' L')}"`
}

// =================================================================================
// Draw the preview path and mark its destination in the moving pawn's color.
//
// @param path - SVG path attributes produced by curvedArrow or trackArrow.
// @param [tx, ty] - Destination coordinates for the highlight circle.
// @param side - Board side selecting the matching arrowhead marker.
// @param ink - Stroke color for the arrow and destination.
// =================================================================================
function moveArrow(path, [tx, ty], side, ink) {
  return `
    <g class="move-arrow" stroke="${ink}">
      <circle class="destination" cx="${tx}" cy="${ty}" r="12" stroke-dasharray="4 3"/>
      <path ${path} marker-end="url(#arrow-${side})"/>
    </g>`
}

// =================================================================================
// Rotate a point clockwise in quarter turns. A zero span rotates a displacement
// about the origin.
// Rotating the top side lets all four sides share one layout on the 460 × 460
// board. Track indices match the positions in game.js.
//
// @param [x, y] - Point or displacement in board coordinates.
// @param s - Clockwise quarter turns, from 0 to 3.
// @param span - Side length in SVG units, normally 460. Use zero for a
//   displacement.
// =================================================================================
const rotate = ([x, y], s, span = 460) =>
  [
    [x, y],
    [span - y, x],
    [span - x, span - y],
    [y, span - x],
  ][s]
const track = []
for (let i = 0; i < 4; i++) {
  for (let k = 1; k <= 7; k++) track.push(rotate([290, 30 + k * 20], i))
  // Holes 14–17 end on the home lane's centerline at 230.
  for (let k = 0; k < 7; k++) track.push(rotate([310 + 20 * k, 170], i))
  for (let k = 1; k <= 3; k++) track.push(rotate([430, 170 + 20 * k], i))
}

// =================================================================================
// Calculate the rotation needed to put the local player at the bottom.
// Side 2 has the bottom-left nest. Rotate only display coordinates, keeping
// seat colors and move indices in server order. Spectators keep the default view.
// =================================================================================
const quarterTurns = () => room.me < 0 ? 0 : (2 - side(room.me) + 4) % 4

// =================================================================================
// Translate a board side to its position in the rotated view.
//
// @param i - Original board side from 0 to 3 before rotating for the viewer.
// =================================================================================
const viewSide = (i) => (i + quarterTurns()) % 4

// =================================================================================
// Shift a track index by 17 holes per quarter turn and wrap at the end.
//
// @param pos - Shared track index in server order, from 0 to 67.
// =================================================================================
const viewHole = (pos) => (pos + 17 * quarterTurns() + track.length) % track.length

// =================================================================================
// Locate one of the four resting pawns in a nest.
//
// @param side - Original board side containing the nest.
// @param k - Slot within that nest, from 0 to 3.
// =================================================================================
function nestPoint(side, k) {
  const [x, y] = rotate([365, 95], viewSide(side))
  return [x + (k % 2 ? 20 : -20), y + (k < 2 ? -20 : 20)]
}

// =================================================================================
// Resolve a pawn's nest, start, track or home position to screen coordinates.
//
// @param id - Pawn ID used to identify the correct nest and home lane.
// @param pos - Position code from the game engine, including -2 for nest and -1
//   for start.
// =================================================================================
function pawnPoint(id, pos) {
  const i = side(id >> 2)
  if (pos === -2) return nestPoint(i, id % 4)
  if (pos === -1) return rotate([290, 30], viewSide(i))
  if (pos >= 68) return rotate([230, 62 + 28 * (pos - 68)], viewSide(i))
  return track[viewHole(pos)]
}

// =================================================================================
// Build the SVG board from pawn positions, preview steps and the most recent
// play.
//
// @param p - Pawn positions indexed by ID for the frame being drawn.
// @param preview - Ordered move steps to highlight, empty when no move is
//   selected.
// @param last - Play to show in the center, defaulting to the most recent history
//   entry.
// =================================================================================
function board(p, preview, last = room.game.history[0]) {

  // Trace a move through the displayed holes, including turns into the home lane.
  // A start is an uncounted corner between two sides of the track.
  function trackPath(from, to, steps, leavingStart, side, lane) {
    const points = [from]
    const direction = Math.sign(steps)
    for (let left = Math.abs(steps) - 1; left >= 0; left--) {
      let pos = to - left * direction
      if (to >= track.length) {
        // Home follows hole 17 of the preceding side, bypassing the start star.
        if (pos >= track.length) {
          points.push(lane(pos - track.length))
          continue
        }
        pos += side * 17
      }
      const index = viewHole(pos)
      // A four can back out of a start but cannot cross one.
      if (direction > 0 && index % 17 === 0 && !(leavingStart && points.length === 1)) {
        points.push(rotate([290, 30], index / 17))
      }
      points.push(track[index])
    }
    return trackArrow(points)
  }

  let svg = '<svg class="board" viewBox="0 0 460 460" role="img" aria-label="Bonsai game board">'

  // Draw a circular hole or marker at the given board coordinates.
  const dot = ([x, y], c = '#967c58', r = 6) =>
    `<circle cx="${x}" cy="${y}" r="${r}" stroke="${c}" fill="${c}" fill-opacity=".18"/>`
  let highlights = ''
  let pieces = ''

  // Center an escaped text label on a board point.
  const label = ([x, y], txt, c, size = 11) =>
    `<text x="${x}" y="${y + size * 0.33}" text-anchor="middle" fill="${c}" font-size="${size}" font-weight="bold">${esc(txt)}</text>`
  // Rotate the offsets with each side while keeping the numbers upright.
  track.forEach(

    // Draw and number each track hole, restarting the count on each side.
    ([x, y], index) => {
      const hole = (index % 17) + 1
      const offset = hole <= 7 ? [-18, 0] : hole <= 13 ? [0, 18] : [18, 0]
      const [dx, dy] = rotate(offset, Math.floor(index / 17), 0)
      svg += dot([x, y]) + label([x + dx, y + dy], hole, '#735b3d', 8)
    }
  )

  // The center shows the most recent card played or discarded.
  svg +=
    '<image href="/logo.svg" x="209" y="190" width="42" height="42"/>' +
    label(
      [230, 251],
      last ? cardName(last.card) : 'Bonsai',
      last && suitClass(last.card) ? '#af3725' : '#194835',
      19
    )
  for (let i = 0; i < 4; i++) {

    // Place a feature defined on the top edge onto the current side.
    const xy = (x, y) => rotate([x, y], viewSide(i)),
      j = room.n === 2 ? i / 2 : i
    const active = Number.isInteger(j) && j < room.n,
      c = active ? color(j) : '#a59072'
    svg += dot(xy(290, 30), c, 9) + label(xy(290, 30), '★', c)
    if (!active) continue

    // The approach from hole 17 to the start runs from (230,30) to (290,30).
    const blocked = p.slice(j * 4, j * 4 + 4).includes(-1)
    svg += `<rect data-gate="${j}" x="257" y="17" width="6" height="26" rx="2"
      fill="black" transform="rotate(${viewSide(i) * 90} 230 230)"
      visibility="${blocked ? 'visible' : 'hidden'}"/>`

    if (preview.length) {
      svg += `<defs><marker id="arrow-${i}" markerUnits="userSpaceOnUse" orient="auto"
        markerWidth="9" markerHeight="9" refX="9" refY="4.5">
        <path d="M0 0 L9 4.5 L0 9 Z" fill="${c}"/>
      </marker></defs>`
    }

    // Rotate the nest center, keeping slots A–D in reading order on every side.
    const [nestX, nestY] = xy(365, 95)

    // Locate a nest slot on the side being drawn.
    const nest = (k) => nestPoint(i, k)

    // Space home holes evenly along the side's centerline.
    const lane = (k) => xy(230, 62 + 28 * k)

    // Use the seat's display name even when the board rotates. Long names
    // share two lines above the pawns so they stay clear of the track.
    const name = room.players[j]
    const x = nestX < 230 ? 6 : 400
    svg += avatar(room.avatars[j], esc(name), `x="${x}" y="${nestY-32}" width="54" height="66"`)
    const letters = Array.from(name)
    const size = Math.min(13, 112 / Math.min(letters.length, 12))
    if (letters.length <= 12) {
      svg += label([nestX, nestY - 43], name, c, size)
    } else {
      const space = letters.lastIndexOf(' ', 12)
      const split = space >= letters.length - 12 ? space : Math.ceil(letters.length / 2)
      svg += label([nestX, nestY - 55], letters.slice(0, split).join(''), c, size)
      svg += label([nestX, nestY - 43], letters.slice(split).join('').trimStart(), c, size)
    }
    for (let k = 0; k < 4; k++) svg += dot(nest(k), c, 12) + dot(lane(k), c, 9)
    for (let k = 0; k < 4; k++) {
      const id = j * 4 + k

      // Resolve preview positions for this particular pawn.
      const position = (pos) => pawnPoint(id, pos)
      const loc = position(p[id])
      // Chain the arrows for split sevens without changing the pawn's location.
      let from = p[id]
      for (const step of preview) {
        const to = step.p[id]
        if (from === to) continue
        const path = id === step.id && step.steps && to >= 0
          ? trackPath(position(from), to, step.steps, from === -1, i, lane)
          : curvedArrow(position(from), position(to))
        highlights += moveArrow(path, position(to), i, c)
        from = to
      }
      pieces += `<g data-pawn="${id}" transform="translate(${loc})">
        ${dot([0, 0], c, 10)}<circle r="9.5" fill="${c}"/>
        ${label([0, 0], pawnLetter(id), 'white', 12)}
      </g>`
    }
  }
  return svg + pieces + highlights + '</svg>'
}

// =================================================================================
// Move the whole labeled pawn above the other pieces. The shadow stays on
// the board while the disc rises, grows slightly and settles into its hole.
//
// @param svg - Board SVG containing the pawn to animate.
// @param id - Moving pawn's ID.
// @param from - Starting position code.
// @param to - Destination position code.
// @param duration - Travel time in milliseconds.
// @param swap - Use an arc for an exchange, defaulting to false.
// =================================================================================
function flight(svg, id, from, to, duration, swap = false) {
  const piece = svg.querySelector(`[data-pawn="${id}"]`)
  svg.append(piece)
  const [x, y] = pawnPoint(id, from)
  const [endX, endY] = pawnPoint(id, to)
  const dx = endX - x
  const dy = endY - y
  const distance = Math.hypot(dx, dy)
  // Reversing direction reverses the normal, so a swap follows two arcs.
  const bend = swap ? Math.min(65, 16 + distance * 0.16) : dx === 0 ? 5 : 0
  const height = swap ? 16 : distance > 45 ? 20 : 9

  // Keep the center of the flying pawn inside the board margins.
  const clamp = (v) => Math.max(15, Math.min(445, v))
  const frames = Array.from({ length: 33 },

    // Sample the pawn's arc, scale and shadow at one point during the hop.
    (_, i) => {
      const t = i / 32
      const lift = 4 * t * (1 - t)
      const u = t * t * (3 - 2 * t)
      const px = clamp(x + dx * u - dy / distance * bend * lift)
      const py = clamp(y + dy * u + dx / distance * bend * lift - height * lift)
      return {
        transform: `translate(${px}px, ${py}px) scale(${1 + lift * 0.23})`,
        filter: `drop-shadow(0px ${lift * height}px ${lift * 2}px rgba(35, 24, 10, ${lift * 0.32}))`,
      }
    }
  )
  piece.setAttribute('transform', `translate(${endX} ${endY})`)
  return piece.animate(frames, { duration, fill: 'backwards' }).finished
}

// =================================================================================
// Animate plays in order and synchronize landings with sound. Apply any queued
// room update when playback ends.
//
// @param view - Room snapshot that must remain current during playback.
// @param plays - Plays with motion data, oldest first.
// @param pawns - Copy of the previous board, updated in place after each hop.
// =================================================================================
async function replayMoves(view, plays, pawns) {

  // Leaving the live replay cancels the remaining flights and their sounds.
  function interrupted() {
    return document.hidden || room !== view || reducedMotion.matches
  }

  try {
    for (const play of plays) {
      table({ play, pawns })
      const svg = $('.board')
      // On phones, confirming below the hand can leave the board off screen.
      if (play.i === view.me && svg.clientHeight <= innerHeight) {
        svg.scrollIntoView({ block: 'nearest' })
      }
      // A poll can include earlier cards as well as the card that won the game.
      const winning = view.game.winner != null && play === view.game.history[0]
      for (const { index, hop, continuing, celebrate } of replaySteps(play.motion, winning)) {
        if (interrupted()) return
        const { id, to, hit, swap, duration } = hop
        const from = pawns[id]
        pawns[id] = to
        if (swap != null) {
          // A swap is one simultaneous movement of two pawns.
          pawns[swap] = from
          soundMove(hop, index)
          await Promise.all([
            flight(svg, id, from, to, duration, true),
            flight(svg, swap, to, from, duration, true),
            waitForSounds(),
          ])
          continue
        }

        const counted = to >= 0
        const gate = (from === -1 || to === -1) && svg.querySelector(`[data-gate="${id >> 2}"]`)
        if (from === -1) gate.setAttribute('visibility', 'hidden')
        const interval = counted && hit == null ? new Promise(

          // Keep the original minimum cadence even when counting is muted.
          (resolve) => setTimeout(resolve, duration)
        ) : null
        await flight(svg, id, from, to, counted ? travelMs : duration)
        if (interrupted()) return
        if (from === -2 && to === -1) gate.setAttribute('visibility', 'visible')
        if (hit != null) react(view.players[hit >> 2], 'sad')
        if (counted || from === -2) soundMove(hop, index)
        await Promise.all([interval, waitForSounds(continuing)])

        if (hit != null) {
          if (interrupted()) return
          await flight(svg, hit, to, -2, duration - travelMs)
          pawns[hit] = -2
          if (interrupted()) return
          soundCapture()
          await waitForSounds()
        }
        if (celebrate) {
          if (interrupted()) return
          const start = homeDance()
          scheduleDance(view.players[id >> 2], start)
          // A silent dance still gets its full five seconds before a split continues.
          const finished = new Promise(

            // Use the same clock as the avatar, even when music is muted.
            (resolve) => setTimeout(resolve, start + danceDuration * 1000 - performance.now())
          )
          await Promise.all([finished, waitForSounds()])
        }
      }
      if (interrupted()) return
    }
  } finally {
    if (room === view) {
      const next = playback.pending
      playback = null
      if (next) update(next)
      else table()
      const winner = view.game.winner
      if (winner != null && !document.hidden && !reducedMotion.matches) {
        const winners = view.n === 4 ? [winner, (winner + 2) % 4] : [winner]
        const nests = winners.map(

          // Locate each winning nest and choose its firework color.
          (seat) => ({
            center: rotate([365, 95], viewSide(side(seat))),
            color: color(seat),
          })
        )
        const results = new Map()
        for (const [seat, name] of view.players.entries()) results.set(name, winners.includes(seat))
        fireworks($('.board-stage'), nests, reducedMotion, results)
      }
    }
  }
}

// =================================================================================
// Build the room link and invitation message for sharing.
// The invitation can be shared with the group. Recovery links belong to one seat.
// =================================================================================
function invitation() {
  const link = url(room.code)
  const time = new Date(room.time).toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
  const message = [
    room.game ? `Watch ${room.name}!` : `Join me for ${room.name}!`,
    time,
    '',
    'Join the game here:',
    link,
    '',
    `Or use game code ${room.code}`,
    'No account needed.',
  ].join('\r\n')
  return { link, message }
}

// =================================================================================
// Show sharing options immediately and add the QR code if its module loads.
// =================================================================================
async function showInvitation() {
  const local = /^(localhost|127\..*|\[::1\]|0\.0\.0\.0)$/.test(location.hostname)
  const { link, message } = invitation()
  show(room.game ? 'Invite viewers' : 'Invite players and viewers', `
    <figure class="invite-qr">
      <figcaption>${room.game ? 'Scan to watch' : 'Scan to join'}</figcaption>
    </figure>
    ${local ? '<small>This link only works on this device. To invite a phone or tablet, open Bonsai using a web address both devices can reach.</small>' : ''}
    <p>Game code <b>${room.code}</b> · No account needed</p>
    <input class="invite-link" readonly aria-label="Invitation link" value="${link}" />
    <div class="actions">
      ${button('copy', 'Copy invite', 'copy', 'outline')}
      <a class="btn outline" href="mailto:?subject=Bonsai%20invitation&body=${encodeURIComponent(message)}">Email invite</a>
      ${navigator.share ? button('share', 'Share') : ''}
    </div>
  `)
  const figure = $('.invite-qr')
  try {
    const { renderSVG } = await import('./uqr.js')
    figure.insertAdjacentHTML('afterbegin', renderSVG(link, { border: 4, ecc: 'M' }))
  } catch {
    // The link and sharing actions still work if the QR module fails to load.
    figure.remove()
  }
}

// =================================================================================
// Offer host assistance only when at least one guest seat is recoverable.
// =================================================================================
function recoveryControl() {
  return room.recoverable?.some(Boolean)
    ? button('help', 'Help a guest rejoin', 'join', 'plain guest-help')
    : ''
}

// =================================================================================
// Ask for confirmation before transferring a guest seat from a recovery link.
// =================================================================================
function offerRecovery() {
  if (!recovery) return
  const seat = Number(recovery[1])
  if (room.me >= 0) {
    if (room.me !== seat) toast('You already have a different seat in this game.')
    return
  }
  show(
    'Resume game',
    /* HTML */ `
      <p>
        Continue as
        <strong>${esc(room.players[seat])}</strong>
        in ${esc(room.name)}? This will transfer the seat to
        ${home.user ? 'your signed-in account' : 'this browser'} and disconnect the previous
        session.
      </p>
      ${button('recover', 'Resume game', 'join')}
    `
  )
}

// =================================================================================
// Request a private transfer link for the chosen seat and show it to the host.
//
// @param seat - Zero-based guest seat selected by the host.
// =================================================================================
async function issueRecovery(seat) {
  const { key } = await api('recovery', { seat })
  const link = url(room.code) + '#recover=' + seat + '.' + key
  show(
    'Private recovery link',
    /* HTML */ `
      <p>
        Send this only to <strong>${esc(room.players[seat])}</strong>.
        Anyone with it can take their seat. It works once, expires in 15 minutes and
        replaces any earlier link for this seat.
      </p>
      <input aria-label="Private recovery link" id="recoveryLink" readonly value="${link}" />
      <div class="actions">
        ${button('copyRecovery', 'Copy link', 'copy')}${navigator.share
          ? button('sendRecovery', 'Share', '', 'outline')
          : ''}
      </div>
    `
  )
}

// =================================================================================
// Build the host's assignment menu for one seat.
//
// @param r - Lobby snapshot containing players, bots and viewers.
// @param seat - Zero-based seat being assigned.
// =================================================================================
function seatPicker(r, seat) {
  const current = r.bots[seat] ? 'bot' : r.players[seat] ? 'player:' + seat : 'open'

  // Render an option and select it when it matches the current assignment.
  const option = (value, label) =>
    `<option value="${value}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`
  const people = r.players.map(

    // Offer human players as seat choices while omitting bots and open seats.
    (name, i) => name && !r.bots[i]
      ? option('player:' + i, (i === r.me ? 'You' : name) +
        (i === seat ? '' : ' · ' + names[side(i)]))
      : ''
  ).join('')
  const viewers = r.viewers.map(

    // Add spectators as candidates using their indices in the current room.
    (name, i) =>
      option('viewer:' + i, name + (i === r.viewer ? ' (you)' : ''))
  ).join('')
  return `
    <label>
      <span class="seat-heading">
        <span class="seat-portrait">${avatar(r.avatars[seat], esc(r.players[seat]))}</span>
        <span><span style="color:${color(seat)}">● ${names[side(seat)]}</span>${r.n === 4 ? ' · Team ' + (seat % 2 + 1) : ''}</span>
      </span>
      <select data-seat="${seat}">
        ${option('open', 'Open seat')}
        ${option('bot', r.bots[seat] ? r.players[seat] : 'Bot')}
        ${people ? '<optgroup label="Players">' + people + '</optgroup>' : ''}
        ${viewers ? '<optgroup label="Viewers">' + viewers + '</optgroup>' : ''}
      </select>
    </label>`
}

// =================================================================================
// Show guests the invitation before the seating chart. Keep the form in place
// while the host edits the game so polling never interrupts typing.
// =================================================================================
function guestWelcome() {
  const firstVisit = !$('.guest-welcome')
  if (firstVisit) {
    main.innerHTML = /* HTML */ `
      <section class="panel guest-welcome">
        <div>You’ve been invited to</div>
        <h2></h2>
        <div>Created by <strong class="creator"></strong></div>
        <div class="meeting-time"></div>
        <p class="join-instructions"></p>
        ${form('join', input('Your name', 'name', 'text', 'maxlength="24" autocomplete="nickname"'), 'Join game')}
        <small>No account or sign-in required.</small>
        <div class="brand"><img src="/logo.svg" alt="">Bonsai</div>
      </section>
    `
  }
  const panel = $('.guest-welcome')
  const waiting = room.status === 'Waiting'
  panel.querySelector('h2').textContent = room.name
  panel.querySelector('.creator').textContent = room.creatorName
  panel.querySelector('.meeting-time').textContent = when(room.time)
  panel.querySelector('.join-instructions').textContent = waiting
    ? 'Enter your name to join the game.'
    : room.status === 'Finished' ? 'This game has ended. Enter your name to see the final board.'
      : 'The game has started. Enter your name to watch.'
  panel.querySelector('button').textContent = waiting ? 'Join game' : 'Watch game'
  if (firstVisit && !recovery && !modal.open) panel.querySelector('input').focus()
}

// =================================================================================
// Render waiting room controls and preserve a guest's unfinished name across
// updates.
// =================================================================================
function lobby() {
  const r = room
  const welcoming = !r.joined && !home.user && !guestKey
  $('header').hidden = welcoming
  if (welcoming) return guestWelcome()
  if (r.game) return table()
  if (guestKey && !r.joined) {
    main.innerHTML = '<section class="panel">This guest seat has been transferred. Ask the host for a new invitation.</section>'
    return
  }
  if (r.host && !home.user) {
    main.innerHTML = '<section class="panel"><a href="/">← Back to games</a><p>This guest lobby can no longer start. Sign in and create a new game.</p></section>'
    return
  }
  const joined = r.joined
  const viewers = r.viewers ?? []
  const open = r.n - r.count
  const missing = []
  if (joined) {
    for (const [i, name] of r.players.entries()) {
      if (name && r.avatars[i] == null) missing.push(esc(name))
    }
  }
  const mine = joined && (r.me >= 0 ? r.avatars[r.me] : r.viewerAvatars[r.viewer])
  const oldName = $('form[data-op="join"] input')
  const typing = oldName && oldName === document.activeElement
  main.innerHTML = /* HTML */ `
    <section class="panel lobby">
      <div class="heading">
        ${guestKey ? '<strong>Guest</strong>' : '<a href="/">← Back to games</a>'}
        ${joined ? button('invite', 'Invite', 'people', 'outline') : ''}
      </div>
      <div class="lobby-title">
        <h2>${esc(r.name)}</h2>
        ${r.host ? button('details', 'Edit details', '', 'plain') : ''}
      </div>
      <p>${when(r.time)} · ${r.status === 'Waiting' ? r.count + ' of ' + r.n + ' seats filled' : r.status}</p>
      ${joined ? button('pickAvatar', mine == null ? 'Choose your avatar' : 'Change avatar', '', 'outline') : ''}
      ${!home.user && r.viewer >= 0
        ? '<p class="guest-waiting"><strong>You’re in!</strong> The host can now give you a seat. You can chat while you wait.</p>'
        : ''}
      ${r.host ? `
        <label>Players
          <select name="n">
            ${[4, 3, 2].map(

              // Offer each supported table size and mark the current one.
              n => `<option value="${n}" ${n === r.n ? 'selected' : ''}>
              ${n} players · ${n === 4 ? 'Two teams' : 'Solo'}
            </option>`
            ).join('')}
          </select>
        </label>
        <div class="seat-picker">${r.players.map(

          // Build an assignment control for every seat in the host's view.
          (_, i) => seatPicker(r, i)
        ).join('')}</div>
        <p class="seat-note">Choose a viewer to seat them or a player to swap places. Choosing Open seat or Bot moves the current player to Viewers.</p>
      ` : r.players.map(

        // Show the current seating to participants without editing controls.
        (name, i) => `
        <div class="row">
          ${joined ? `<span class="seat-portrait">${avatar(r.avatars[i], esc(name))}</span>` : ''}
          <strong style="color:${color(i)}">● ${esc(name || 'Open seat')}${i === r.me ? ' (you)' : ''}</strong>
          ${r.n === 4 ? 'Team ' + (i % 2 + 1) : names[side(i)]}
        </div>`
      ).join('')}
      ${joined ? `
        ${missing.length ? '<p class="avatar-wait">Waiting for avatar choices from ' + missing.join(', ') + '.</p>' : ''}
        <div class="viewer-list">
          <strong>Viewers (${viewers.length})</strong>
          ${viewers.map(

            // Mark the local viewer and escape names before inserting them into the lobby.
            (name, i) => avatar(r.viewerAvatars[i] ?? 0, esc(name)) + esc(name) + (i === r.viewer ? ' (you)' : '')
          ).join(', ') ||
            'New guests join here until the host gives them a seat.'}
        </div>
        ${r.host ? `
          <button class="lock-game" data-do="start" ${open || missing.length ? 'disabled' : ''}>${icon('play')}Lock and start</button>
          <small>${open ? 'Fill ' + open + ' open seat' + (open === 1 ? '' : 's') + ' to start.' :
            missing.length ? 'Each seated player must choose an avatar.' : 'Locks the seats and deals the cards immediately.'}</small>` :
          '<p>Waiting for the host to lock and start the game…</p>'}
        ${recoveryControl()}
      ` : `
        <p>${r.status === 'Waiting' ? 'Join as a viewer. The host can give you a seat before play starts.' :
          'Seats are locked. You can watch the board. Returning players can sign in or ask the host for a recovery link.'}</p>
        ${form('join', nameInput(), r.status === 'Waiting' ? 'Join lobby' : 'Watch game')}
      `}
    </section>
  `
  const newName = $('form[data-op="join"] input')
  if (oldName && newName) {
    newName.value = oldName.value
    if (typing) {
      newName.focus({ preventScroll: true })
      newName.setSelectionRange(oldName.selectionStart, oldName.selectionEnd)
    }
  }
}

main.addEventListener('change',

  // Translate a lobby selection into a table size or seat assignment.
  ({ target }) => {
    if (!target.matches('.lobby select')) return
    if (busy) return lobby()
    const [role, index] = target.value.split(':')
    const change = target.name === 'n' ? { n: +target.value } :
      { seat: +target.dataset.seat, role, index: index === undefined ? undefined : +index }
    run(

      // Submit the change and restore the last known lobby if the server rejects it.
      async () => {
        try {
          update(await api('configure', change))
        } catch (error) {
          lobby()
          throw error
        }
      }
    )
  }
)

// =================================================================================
// Describe one step as a swap, a start or a signed number of spaces.
//
// @param s - One legal path step with a pawn ID and a distance or swap target.
// =================================================================================
function describe(s) {
  return (
    pawn(s.id) +
    (s.swap != null
      ? ' ↔ ' + pawn(s.swap)
      : !s.steps
        ? ' → Start'
        : s.steps > 0
          ? ' +' + s.steps
          : ' −4')
  )
}

// =================================================================================
// Filter complete paths by the steps already chosen. Keep each original index
// so the server can identify the path when the player confirms it.
// =================================================================================
function paths() {
  const all = room.game.options[selected[0]] || []
  return all
    .map(

      // Pair every complete path with its original server index before filtering.
      (steps, index) => ({ steps, index })
    )
    .filter(

      // Keep paths that agree with all steps already chosen.
      (o) => prefix.every(

        // Match this part of the preview against the same position in the path.
        (d, i) => o.steps[i] && describe(o.steps[i]) === d
      )
    )
}

// Player portraits use board coordinates. Apply the same scale to the viewer
// list when the board changes size or moves above the controls on phones.
const viewerSize = new ResizeObserver(

  // Read the board's SVG scale after layout, including the space used by its border.
  ([{ target }]) => {
    const scale = target.querySelector('.board').getScreenCTM()?.a
    if (scale) target.closest('.table').style.setProperty('--board-unit', scale + 'px')
  }
)

// =================================================================================
// Show the active audience without exposing room identities in the markup.
//
// @param viewers - Public spectator records from the latest room poll.
// =================================================================================
function viewerSummary(viewers) {
  if (!viewers.length) return 'No viewers yet'
  let html = 'Watching (' + viewers.length + ')'
  for (const person of viewers) {
    const name = esc(person.name)
    html += `<div>${avatar(person.avatar, name)}${name}${person.self ? ' (you)' : ''}</div>`
  }
  return html
}

// =================================================================================
// Render the board, hand and controls for the current phase of play.
//
// @param replay - Optional playback frame with pawns and a play. Omit to show the
//   live table.
// =================================================================================
function table(replay) {
  const r = room,
    g = r.game,
    me = r.me,
    won = g.winner != null
  const playing = !replay && !won && !g.exchange && me === g.turn
  // A blocked hand has only empty paths, even when just one card remains.
  const discarding = playing && Object.values(g.options)[0]?.[0]?.length === 0
  const passing = !replay && me >= 0 && !won && g.exchange && !g.passed[me]
  const prompt = playing ? 'Your turn' : passing ? 'Pass cards' : ''
  const dealerStatus = g.dealsLeft === 0
    ? 'Last deal'
    : g.dealsLeft + (g.dealsLeft === 1 ? ' more deal' : ' more deals')
  document.title = prompt ? prompt + ' · Bonsai' : 'Bonsai · Online card game'
  const title = won
    ? (r.n === 4 ? 'Team ' + ((g.winner % 2) + 1) : esc(r.players[g.winner])) + ' wins!'
    : g.exchange
      ? passing
        ? 'Pass ' +
          g.exchange +
          ' card' +
          (g.exchange === 2 ? 's' : '') +
          ' to ' +
          esc(r.players[(me + (r.n === 4 ? 2 : 1)) % r.n])
        : 'Waiting for exchanges…'
      : playing
        ? prompt
        : esc(r.players[g.turn]) + '’s turn'
  const opts = paths(),
    steps = opts[0]?.steps || [],
    at = prefix.length
  // Multiple seven paths can share the same next step.
  const choices = new Map()
  opts.forEach(

    // Offer each distinct next step once, even if several paths begin with it.
    ({ steps }, index) => {
      const step = steps[at]
      if (!step) return
      const label = describe(step)
      if (!choices.has(label)) choices.set(label, { label, index, step })
    }
  )
  const next = [...choices.values()]
  const ready = playing && opts.length && at === steps.length

  // Keep selected arrows pinned until Play, Undo or a card change.
  const preview = steps.slice(0, at)
  const seats = r.players.map(

    // Use the original seat index for colors and status before grouping partners.
    (name, i) => /* HTML */ `
      <div style="color:${color(i)}">
        ${!replay && !g.exchange && g.turn === i ? '▶ ' : ''}${esc(name)}${me === i ? ' (you)' : ''}
        · ${g.counts[i]}${g.exchange && g.passed[i] ? ' ✓' : ''}
      </div>
    `
  )

  main.innerHTML = /* HTML */ `
    <div class="table">
      <div>
        <div class="board-stage">${board(replay?.pawns ?? g.pawns, preview, replay?.play)}</div>
        <div class="card-rules">
          <div>King (13), Ace (1), or Joker (0) = get out or move</div>
          <div>Jack = 11 or switch</div>
          <div>7 = split &amp; remove all jumped</div>
          <div>4 = move backwards</div>
        </div>
      </div>
      <div class="controls">
        ${guestKey ? 'Guest' : '<a href="/">← Games</a>'}
        · Hand ${g.round} · Dealer ${esc(r.players[g.dealer])}
        ${won || g.dealsLeft == null ? '' : `<span class="dealer-status">· ${dealerStatus}</span>`}
        <div class="seats">
          ${r.n === 4 ? `
            <fieldset><legend>Team 1</legend>${seats[0]}${seats[2]}</fieldset>
            <fieldset><legend>Team 2</legend>${seats[1]}${seats[3]}</fieldset>
          ` : seats.join('')}
        </div>
        ${me < 0 ? '<small>' + (r.host ? 'Watching as host' : 'Watching as viewer') + '</small>' : ''}
        <h2 class="${prompt ? 'turn-highlight' : ''}">${replay
          ? esc(r.players[replay.play.i]) + ' · ' + cardName(replay.play.card)
          : title}</h2>
        ${discarding ? '<p>No moves available. Choose a card to discard.</p>' : ''}
        <div class="hand">
          ${g.hand
            .map(

              // Render a hand card with the selection and availability for this phase.
              (c) => /* HTML */ `
                <button
                  class="card ${discarding && g.options[c] ? 'confirm-play' : ''} ${suitClass(c)} ${selected.includes(c) ? 'selected' : ''}"
                  data-do="card-${c}"
                  ${passing || (playing && g.options[c]) ? '' : 'disabled'}
                >${cardName(c)}${discarding && g.options[c] ? '<span>Discard</span>' : ''}</button>
              `
            )
            .join('')}
        </div>
        ${passing
          ? `<button class="confirm-play" data-do="pass" ${selected.length === g.exchange ? '' : 'disabled'}>Pass cards</button>`
          : ''}
        ${discarding && g.canDiscardAll
          ? /* HTML */ `
              <div class="actions discard-options">
                ${button('discardAll', 'Discard all ' + g.hand.length + ' cards', '', 'outline')}
                <span>You’ll sit out until the next deal.</span>
              </div>
            `
          : ''}
        ${me >= 0 && !won && !g.hand.length
          ? '<p>You’re out of cards. You’ll rejoin on the next deal.</p>'
          : ''}
        ${playing && !discarding && !selected.length
          ? '<p>Select a highlighted card to move.</p>'
          : ''}
        ${at ? '<p>Preview · ' + prefix.join(', ') + '</p>' : ''}
        ${next.length
          ? '<p>Choose a move</p><div class="choices">' +
            next
              .map(

                // Link each next-step label to its choice index.
                ({ label, index }) => button('step-' + index, label, '', 'outline')
              )
              .join('') +
            '</div>'
          : ''}
        ${ready
          ? button('commit', 'Play ' + cardName(selected[0]), '', 'confirm-play')
          : ''}
        ${at ? button('undo', 'Undo', '', 'plain') : ''}
        ${!guestKey && !replay && won ? '<a class="btn" href="/">Back to games</a>' : ''}
        <h3>Recent plays</h3>
        ${g.history
          .slice(0, 4)
          .map(

            // Summarize a recent play or discard with the player's name and cards.
            (o) => /* HTML */ `
              <small>
                <span style="color:${color(o.i)}">${esc(r.players[o.i])}</span> ·
                ${o.discarded
                  ? 'Discarded all · ' + o.discarded.map(cardName).join(' ')
                  : cardName(o.card) + ' · ' + (o.steps.map(describe).join(', ') || 'Discard')}
              </small>
            `
          )
          .join('') || '<small>No cards played yet</small>'}
        ${r.host && !won ? button('invite', 'Invite viewers', 'people', 'plain guest-help') : ''}
        ${r.activeViewers ? `<div class="watching">${viewerSummary(r.activeViewers)}</div>` : ''}
        ${me < 0 && !won ? `<div class="viewer-actions">
          ${button('react-dance', 'Dance')}
          ${button('react-sad', 'Sad face')}
        </div>` : ''}
        ${recoveryControl()}
      </div>
    </div>
  `

  viewerSize.disconnect()
  viewerSize.observe($('.board-stage'))

  // Preview an optional next step after the choices already pinned.
  // Only redraw the board so the move buttons keep their focus and position.
  const show = (step) => {
    $('.board').outerHTML = board(g.pawns, step ? [...preview, step] : preview)
  }
  for (const [i, move] of main.querySelectorAll('.choices button').entries()) {
    const { step } = next[i]

    // Preview the step under the pointer.
    move.onmouseenter = () => show(step)

    // Restore just the pinned steps when the pointer leaves.
    move.onmouseleave = () => show()

    // Show the preview for keyboard focus without duplicating a pointer click.
    move.onfocus = () => {
      if (move.matches(':focus-visible')) show(step)
    }

    // Clear the temporary preview when keyboard focus leaves the button.
    move.onblur = () => show()
  }
}

const chat = $('#chat')
const messageInput = $('#chat input')
const messages = $('#messages')
let lastMessage = 0
let lastLaunch = -Infinity

// =================================================================================
// Keep the overlay independent of board redraws. Space messages by their
// rendered height so a wrapped message has room behind the previous one.
//
// @param items - Optional list of room messages in delivery order, each with an
//   ID, seat, name and text.
// =================================================================================
function displayChat(items) {
  if (chat.hidden || !items?.length) return
  messages.style.top = Math.max(0, chat.getBoundingClientRect().bottom + 6) + 'px'
  for (const item of items) {
    if (item.id <= lastMessage) continue
    lastMessage = item.id
    const bubble = document.createElement('div')
    if (item.seat >= 0) bubble.style.setProperty('--seat-color', color(item.seat))
    const author = document.createElement('strong')
    author.textContent = item.name
    bubble.append(author, '  ' + item.text)
    messages.append(bubble)
    const now = performance.now()
    const gap = (bubble.offsetHeight + 10) * 8000 / Math.max(1, messages.clientHeight)
    const delay = Math.max(0, lastLaunch + gap - now)
    if (delay > 8000) {
      bubble.remove()
      continue
    }
    lastLaunch = now + delay
    bubble.style.animationDelay = delay + 'ms'

    // Remove the message from the page when its animation ends.
    bubble.onanimationend = () => bubble.remove()
  }
}

chat.addEventListener('submit',

  // Send a table message without navigating away from the current game.
  async (event) => {
    event.preventDefault()
    event.stopPropagation()
    const text = messageInput.value.trim()
    if (!text) return
    messageInput.value = ''
    messageInput.focus()
    try {
      const result = await api('chat', { text, after: lastMessage })
      displayChat(result.chat)
    } catch (error) {
      if (!messageInput.value) messageInput.value = text
      toast(error.message)
    }
  }
)

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
animateAvatars(voiceLevel, reducedMotion)
let playback = null

// =================================================================================
// Apply a new room revision. Keep selected exchange cards while others pass.
//
// @param r - Server response containing a room snapshot or an unchanged revision
//   with presence and chat updates.
// =================================================================================
function update(r) {
  if (!r.same) {
    // Guests can move between the audience and a seat while the lobby is open.
    if (code && !home.user && !guestKey && (room?.me !== r.me || room?.joined !== r.joined)) {
      welcome(r.joined && r.me < 0)
    }
    // A confirmation applies only to the hand that opened it.
    if (modal.open && $('[data-do=confirmDiscardAll]')) modal.close()
    // A viewer may still have the lobby picker open when the host starts play.
    if (r.game && modal.open && $('.avatar-grid')) modal.close()
    if (!r.game) document.title = 'Bonsai · Online card game'
    chat.hidden = !r.joined
    if (chat.hidden) messages.replaceChildren()
  }
  displayChat(r.chat)
  for (const person of r.activeViewers ?? []) {
    if (person.reaction) react(person.name, person.reaction, performance.now() + person.remaining - 5000)
  }
  if (r.same) {
    if (r.activeViewers) {
      const previous = room.activeViewers
      room.activeViewers = r.activeViewers
      const list = $('.watching')
      const changed = previous?.length !== r.activeViewers.length || r.activeViewers.some(

        // Reactions animate existing portraits without rebuilding the list.
        (p, i) => p.name !== previous[i].name || p.avatar !== previous[i].avatar
      )
      if (list && changed) list.innerHTML = viewerSummary(r.activeViewers)
    }
    return
  }
  setupVoice(r, api, toast)
  if (r.joined || r.game) setupSounds()
  // Keep polling chat and the room while a play runs. Only the latest view
  // is needed because its history contains the intervening moves.
  if (playback && r.game) {
    playback.pending = r
    return
  }
  playback = null
  const previous = room?.game
  if (
    previous?.exchange && r.game?.exchange &&
    previous.round === r.game.round && !r.game.passed[r.me]
  ) {
    room = r
    table()
    return
  }
  room = r
  selected = []
  prefix = []
  // Skip initial loads and gaps longer than the retained history. Always
  // start from the last confirmed positions, never the local card preview.
  if (previous && r.game && !document.hidden) {
    const count = r.game.playCount - (previous.playCount ?? 0)
    if (count > 0 && count <= r.game.history.length) {
      const plays = r.game.history.slice(0, count).reverse().filter(

        // Replay only plays with visible motion, skipping discards.
        (play) => play.motion?.length
      )
      if (reducedMotion.matches || !Element.prototype.animate) {
        // Keep the static sad face and home sparkles without animating the pawns.
        for (const play of plays) {
          const winning = r.game.winner != null && play === r.game.history[0]
          for (const { hop, celebrate } of replaySteps(play.motion, winning)) {
            if (hop.hit != null) react(r.players[hop.hit >> 2], 'sad')
            if (celebrate) scheduleDance(r.players[hop.id >> 2], performance.now())
          }
        }
      } else if (plays.length) {
        playback = {}
        replayMoves(r, plays, previous.pawns.slice())
        return
      }
    }
  }
  lobby()
}

// =================================================================================
// Serialize user actions and show errors in the active dialog or a toast.
//
// @param fn - Function to invoke and await while other user actions are blocked.
// =================================================================================
async function run(fn) {
  if (busy) return
  busy = true
  try {
    await fn()
  } catch (e) {
    if (modal.open) $('#error').textContent = e.message
    else toast(e.message)
  } finally {
    busy = false
  }
}

// =================================================================================
// Enter the room, keep its guest key in tab history and begin polling.
// Keep the audio context unlocked by Start game or Resume game alive.
// A host watching bots may never interact with the page again.
//
// @param r - Room response with the game code and optional guest key for this tab.
// =================================================================================
function enterGame(r) {
  modal.close()
  const samePage = code === r.code
  code = r.code
  guestKey = r.guestKey
  if (guestKey) home = {}
  const state = { code, guestKey }
  if (samePage) history.replaceState(state, '', url(code))
  else history.pushState(state, '', url(code))
  window.addEventListener('popstate',

    // Reload when browser navigation leaves the current room.
    () => {
      if (new URLSearchParams(location.search).get('game') !== code) location.reload()
    }
  )
  welcome()
  update(r)
  window.scrollTo(0, 0)
  setTimeout(poll, 1100)
}

main.addEventListener('click',

  // Handle ordinary resume clicks while preserving modified clicks for new tabs.
  (e) => {
    const link = e.target.closest('a[data-resume]')
    if (!link || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    run(

      // Unlock sound during the click and load the selected room.
      async () => {
        prepareSounds()
        const game = new URL(link.href).searchParams.get('game')
        enterGame(await api('view', { code: game }))
      }
    )
  }
)

// Listen on document because rendering replaces the forms and buttons.
document.addEventListener('submit',

  // Handle forms from the page and dialogs without a full page submission.
  (e) => {
    e.preventDefault()
    run(

      // Read the form operation, normalize its fields and apply the server response.
      async () => {
        const op = e.target.dataset.op,
          fields = new FormData(e.target),
          data = Object.fromEntries(fields)
        if (op === 'code') {
          const c = data.code.trim().split('game=').at(-1).toLowerCase()
          const invitation = await api('invitation', { code: c })
          if (!home.user) return location.assign(url(invitation.code))
          home.invitation = invitation
          chooseIdentity()
        } else if (op === 'guest') {
          enterGame(await api('join', { code: home.invitation.code, name: data.name, asGuest: true }))
        } else if (op === 'create') {
          enterGame(await api(op, { time: new Date(data.time).getTime() }))
        } else if (op === 'configure') {
          if (data.time === e.target.elements.time?.defaultValue) delete data.time
          else if (data.time) data.time = new Date(data.time).getTime()
          update(await api(op, data))
          modal.close()
        } else if (op === 'join') {
          prepareSounds()
          update(await api(op, data))
        } else {
          if (op === 'register') data.invite = data.invite.trim().split('#register=').at(-1)
          home = await api(op, data)
          invite = undefined
          if (code) return location.reload()
          welcome()
          if (scheduling) schedule()
          else modal.close()
        }
      }
    )
  }
)

// Button actions use data-do. For example, card-12 selects card ID 12.
document.addEventListener('click',

  // Find the action button even when the user clicks its icon.
  (e) => {
    const action = e.target.closest('[data-do]')?.dataset.do
    if (!action) return
    run(

      // Route the action and optional argument to the account, lobby or game controls.
      async () => {
        const [op, v] = action.split('-')
        switch (op) {
          case 'identity':
            chooseIdentity()
            break
          case 'different':
            guestName()
            break
          case 'account': {
            const r = await api('join', { code: home.invitation.code, asAccount: true })
            enterGame(r)
            if (!r.joined) toast('That name is taken. Choose a different display name.')
            break
          }
          case 'close':
            modal.close()
            break
          case 'rules':
            rules()
            break
          case 'register':
          case 'login':
            auth(op === 'register')
            break
          case 'logout':
            await api('logout')
            location.href = '/'
            break
          case 'new':
            enterGame(await api('create'))
            break
          case 'details':
            editDetails()
            break
          case 'schedule':
            schedule()
            break
          case 'join':
            show('Join a game', form('code', input('Game code or invite link', 'code'), 'Join game'))
            break
          case 'invite':
            showInvitation()
            break
          case 'copy':
            try {
              await navigator.clipboard.writeText(invitation().message)
              $('[data-do=copy]').textContent = 'Copied'
            } catch {
              show('Copy invitation', '<textarea readonly>' + esc(invitation().message) + '</textarea>')
              $('textarea').select()
            }
            break
          case 'share':
            await navigator.share({ text: invitation().message })
            break
          case 'help':
            show(
              'Help a guest rejoin',
              /* HTML */ `
            <p>
              Choose a guest to create a private recovery link. Players who joined with an account
              can sign back in.
            </p>
            <div class="actions">
              ${room.players
                    .map(

                      // Offer a recovery button only for seats the server marked as eligible.
                      (name, i) =>
                        room.recoverable[i] ? button('issue-' + i, esc(name), 'join', 'outline') : ''
                    )
                    .join('')}
            </div>
          `
            )
            break
          case 'issue':
            await issueRecovery(+v)
            break
          case 'copyRecovery':
            try {
              await navigator.clipboard.writeText($('#recoveryLink').value)
              $('[data-do=copyRecovery]').textContent = 'Copied'
            } catch {
              $('#recoveryLink').select()
              $('#error').textContent = 'Copy the selected link and send it privately.'
            }
            break
          case 'sendRecovery':
            await navigator.share({ url: $('#recoveryLink').value })
            break
          case 'recover':
            update(await api('recover', { seat: +recovery[1], key: recovery[2] }))
            history.replaceState(null, '', url(room.code))
            modal.close()
            break
          case 'pickAvatar': {
            let html = '<div class="avatar-grid">'
            for (const [index, [name,,,wash,species]] of animals.entries()) {
              html += `<button data-do="avatar-${index}" style="background:${wash}">
                ${avatar(index)}<strong>${name}</strong><small>${species}</small></button>`
            }
            show('Choose your avatar', html + '</div>')
            break
          }
          case 'avatar':
            update(await api('avatar', { avatar: Number(v) }))
            modal.close()
            break
          case 'react':
            update(await api('react', { kind: v }))
            break
          case 'start':
            prepareSounds()
            update(await api('start'))
            break
          case 'pass':
            update(await api('play', { cards: selected, round: room.game.round }))
            break
          case 'discardAll':
            show(
              'Discard all ' + room.game.hand.length + ' cards?',
              /* HTML */ `
                <p>You’ll sit out until the next deal. You can discard just one card instead.</p>
                <div class="actions">
                  <button type="button" data-do="close" autofocus>Go back</button>
                  ${button('confirmDiscardAll', 'Discard all', '', 'danger')}
                </div>
              `
            )
            break
          case 'confirmDiscardAll':
            if (!modal.open || !room.game.canDiscardAll) break
            update(await api('play', { discardAll: true }))
            break
          case 'commit':
            update(await api('play', { card: selected[0], path: paths()[0].index }))
            break
          case 'card':
            // The only legal path for a discard is the empty path at index zero.
            if (room.game.options[v]?.[0]?.length === 0) {
              update(await api('play', { card: +v, path: 0 }))
              break
            }
            if (selected.includes(+v)) selected = selected.filter(

              // Deselect the clicked card while keeping the other exchange choices.
              (c) => c !== +v
            )
            else selected = [...selected, +v].slice(-(room.game.exchange || 1))
            prefix = []
            table()
            break
          case 'step':
            prefix.push(describe(paths()[v].steps[prefix.length]))
            table()
            break
          case 'undo':
            prefix.pop()
            table()
            break
        }
      }
    )
  }
)

// Clear dialog state and leave an invitation if the identity prompt was
// dismissed.
modal.onclose = () => {
  if (code && !room && home?.invitation) location.replace('/')
  scheduling = false
  $('#content').replaceChildren()
}

// =================================================================================
// Poll visible rooms. Ignore a late response if a user action updated the room.
// =================================================================================
async function poll() {
  if (!busy && !document.hidden) {
    const old = room
    try {
      const r = await api('view', { after: lastMessage })
      if (!busy && room === old) update(r)
    } catch (e) {
      toast('Reconnecting…')
    }
  }
  setTimeout(poll, 1100)
}

run(

  // Load the session and home page, then handle any invitation, recovery link or
  // room in the address bar.
  async () => {
    // Start by establishing the session, including for guests following a link.
    home = guestKey ? {} : await api('home')
    if (code && !home.user && !guestKey) $('header').hidden = true
    welcome()
    if (invite && !home.user) auth(true)
    if (invite && home.user) {
      show('Already signed in', '<p>To create another account, sign out and reopen your private invitation link.</p>')
    }
    if (code) {
      try {
        if (home.user && !recovery && !invite && history.state?.code !== code) {
          home.invitation = await api('invitation')
          return chooseIdentity()
        }
        update(await api('view'))
        offerRecovery()
        poll()
      } catch (e) {
        $('header').hidden = false
        main.innerHTML = guestKey
          ? '<section class="panel">Guest session unavailable. Open the invitation again.</section>'
          : '<section class="panel">Game unavailable. <a href="/">Return home</a></section>'
        throw e
      }
    }
  }
)
