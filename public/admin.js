// =================================================================================
// Manage the Bonsai account directory, invitations and live activity overview in
// the administrator's browser.
// =================================================================================

// Only administrators can load this module. Each operation also checks the current role.

// =================================================================================
// Find the first matching control on the admin page.
//
// @param selector - CSS selector for the requested page element.
// =================================================================================
const $ = (selector) => document.querySelector(selector)
const dialog = $('dialog')
const roles = { admin: 'Admin', team_lead: 'Team lead' }

// =================================================================================
// Format schedule times using the administrator's local date and time settings.
//
// @param time - Meeting time in milliseconds since the Unix epoch.
// =================================================================================
const when = (time) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
let directory,
  tab = 'users'

// =================================================================================
// Create a DOM element with optional text and a CSS class.
// Insert names, addresses and game titles as text, including when editing an account.
//
// @param tag - HTML tag name to create.
// @param text - Optional text content, inserted as plain text.
// @param style - Optional CSS class names for the element.
// =================================================================================
function element(tag, text, style) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (style) node.className = style
  return node
}

// =================================================================================
// Build a button and attach its click action.
//
// @param label - Text shown on the button.
// @param action - Click handler for this control.
// @param style - CSS class names, defaulting to outline.
// =================================================================================
function button(label, action, style = 'outline') {
  const control = element('button', label, style)
  control.onclick = action
  return control
}

// =================================================================================
// Send an administrative request and return its JSON result. Redirect home if the
// session no longer has access.
//
// @param op - Administrative operation name.
// @param data - Additional request fields, empty by default.
// =================================================================================
async function api(op, data = {}) {
  const response = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, ...data }),
  })
  if (response.status === 403) location.replace('/')
  const result = await response.json()
  if (!response.ok) throw Error(result.error)
  return result
}

// =================================================================================
// Build the scheduled game list for a single account.
//
// @param user - Account with a games list that is sorted in place by meeting time.
// =================================================================================
function schedule(user) {
  const list = element('div', null, 'schedule')
  list.append(element('h3', 'Scheduled games'))
  if (!user.games.length) list.append(element('small', 'No scheduled games'))
  for (const game of user.games.sort(

    // Put the earliest meeting first.
    (a, b) => a.time - b.time
  )) {
    const item = element('div', null, 'scheduled-game')
    const details = element('div')
    details.append(
      element('strong', game.name),
      element(
        'small',
        when(game.time) +
          ' · ' +
          (game.host ? 'Host' : 'Player') +
          ' · ' +
          game.count +
          '/' +
          game.n +
          ' players'
      )
    )
    item.append(details, element('span', game.status))
    list.append(item)
  }
  return list
}

// =================================================================================
// Rebuild the visible directory using the selected tab and search text.
// =================================================================================
function render() {
  const term = $('#search').value.trim().toLowerCase()
  const list = $('#directory')
  list.replaceChildren()
  for (const id of ['users', 'invitations']) {
    const label = id === 'users' ? 'Users' : 'Pending invitations'
    $('#' + id).textContent = label + ' (' + directory[id].length + ')'
    $('#' + id).setAttribute('aria-pressed', String(id === tab))
  }
  for (const user of directory[tab]) {
    if (![user.name, user.email].some(

      // Match the search term against either the name or email, ignoring case.
      (value) => value?.toLowerCase().includes(term)
    )) continue
    const card = element('article', null, 'account')
    const header = element('div', null, 'account-head')
    const info = element('div')
    const role = element('span', roles[user.role], 'role ' + user.role)
    if (tab === 'users') {
      const name = element('strong', user.name + (user.email === directory.me ? ' (you)' : ''))
      info.append(name, element('small', user.email))
      header.append(
        info,
        role,
        button('Edit',

          // Open the editor for the account in this row.
          () => edit(user)
        )
      )
      card.append(header, schedule(user))
    } else {
      info.append(element('strong', user.email), element('small', 'Expires ' + when(user.expires)))
      header.append(
        info,
        role,
        button('Revoke',

          // Ask for confirmation before revoking this invitation.
          () => revoke(user)
        )
      )
      card.append(header)
    }
    list.append(card)
  }
  if (!list.childElementCount)
    list.append(
      element('p', term ? 'No matches.' : tab === 'users' ? 'No users.' : 'No pending invitations.')
    )
}

// =================================================================================
// Display activity counts and recent games from the latest server snapshot.
//
// @param { stats, games } - Activity counts in stats and the list of games to sort
//   in place and display.
// =================================================================================
function overview({ stats, games }) {
  for (const [id, count] of Object.entries(stats)) {
    $('#' + id).textContent = count.toLocaleString()
  }
  const total = stats.playing + stats.waiting + stats.upcoming + stats.finished
  $('#game-total').textContent = total.toLocaleString() + ' total'
  $('#stats-update').textContent = 'Updated ' + new Date().toLocaleTimeString() + ' · Refreshes every 10 seconds'
  const list = $('#activity-list')
  list.replaceChildren()
  if (!games.length) list.append(element('small', 'No games in progress.'))
  games.sort(

    // List active games first, then order by most recent move.
    (a, b) => Number(b.active) - Number(a.active) || b.lastMove - a.lastMove
  )
  for (const game of games) {
    const row = element('div', null, 'scheduled-game')
    const players = game.players + (game.players === 1 ? ' player online' : ' players online')
    const viewers = game.viewers + (game.viewers === 1 ? ' viewer' : ' viewers')
    const details = element('div')
    details.append(
      element('strong', game.name),
      element('small', when(game.time) + ' · ' + players + ' · ' + viewers),
      element('small', game.lastMove ? 'Last move ' + when(game.lastMove) : 'No recorded move')
    )
    const status = game.botTurn ? 'Active · Bot turn' : game.active ? 'Active' : 'Inactive'
    row.append(details, element('span', status, game.active ? 'role admin' : 'role'))
    list.append(row)
  }
}

// =================================================================================
// Fetch a fresh directory and overview and display any confirmation message.
//
// @param message - Optional notice to show after loading, empty by default.
// =================================================================================
async function refresh(message = '') {
  directory = await api('adminList')
  overview(directory)
  render()
  $('#notice').textContent = message
  $('#invite').disabled = false
}

// =================================================================================
// Populate the shared dialog with a title and the supplied controls.
//
// @param title - Heading for the shared dialog.
// @param ...nodes - Content elements to append in the supplied order.
// =================================================================================
function show(title, ...nodes) {
  $('#title').textContent = title
  $('#error').textContent = ''
  $('#fields').replaceChildren(...nodes)
  if (!dialog.open) dialog.showModal()
}

// =================================================================================
// Create a form that runs the supplied asynchronous action on submission.
//
// @param label - Text for the submit button.
// @param action - Asynchronous function to run on submission.
// =================================================================================
function form(label, action) {
  const node = element('form')
  const submit = element('button', label)
  node.append(submit)

  // Handle submission in place and show any failure in the dialog.
  node.onsubmit = async (event) => {
    event.preventDefault()
    submit.disabled = true
    try {
      await action()
    } catch (error) {
      $('#error').textContent = error.message
    } finally {
      submit.disabled = false
    }
  }
  return node
}

// =================================================================================
// Pair a control with its visible label.
//
// @param label - Visible description of the control.
// @param control - Form element to pair with the label.
// =================================================================================
function field(label, control) {
  const node = element('label', label)
  control.required = true
  node.append(control)
  return node
}

// =================================================================================
// Open the account editor with the selected user's current details.
//
// @param user - Account whose details populate the editor.
// =================================================================================
function edit(user) {
  const name = element('input')
  name.value = user.name
  name.maxLength = 24
  const role = element('select')
  for (const [value, label] of Object.entries(roles)) role.add(new Option(label, value))
  role.value = user.role
  const editor = form('Save changes',

    // Submit the edited fields and reload the directory after saving.
    async () => {
      const result = await api('adminEdit', { email: user.email, name: name.value, role: role.value })
      if (result.lostAccess) return location.replace('/')
      await refresh('Account updated.')
      dialog.close()
    }
  )
  editor.prepend(
    field('Display name', name),
    field('Role', role),
    element(
      'small',
      'Admins can manage users and invitations. Team leads can schedule and host games.'
    )
  )
  show('Edit user', element('p', user.email), editor)
}

// =================================================================================
// Collect the email address for a new invitation.
// =================================================================================
function invite() {
  const email = element('input')
  email.type = 'email'
  email.maxLength = 254
  const editor = form('Create invitation',

    // Request an invitation and present its private link for copying.
    async () => {
      const { invite } = await api('adminInvite', { email: email.value })
      const link = element('input')
      link.readOnly = true
      link.value = location.origin + '/#register=' + invite
      link.setAttribute('aria-label', 'Registration link')
      const copy = button('Copy link',

        // Copy the invitation link to the clipboard and report the result.
        async () => {
          try {
            await navigator.clipboard.writeText(link.value)
            copy.textContent = 'Copied'
          } catch {
            link.select()
            $('#error').textContent = 'Copy the selected link manually.'
          }
        }
      )
      const mail = element('a', 'Email link', 'btn outline')
      mail.href =
        'mailto:' +
        encodeURIComponent(email.value) +
        '?subject=Bonsai%20invitation&body=' +
        encodeURIComponent(
          'Create your Bonsai team lead account within seven days using this private link.\n\n' +
            link.value
        )
      const actions = element('div', null, 'actions')
      actions.append(copy, mail)
      show(
        'Invitation created',
        element(
          'p',
          'Share this single-use link privately with ' +
            email.value +
            '. It expires in seven days. Copy it before closing.'
        ),
        link,
        actions
      )
      $('#search').value = ''
      tab = 'invitations'
      await refresh()
    }
  )
  editor.prepend(field('Email address', email))
  show(
    'Invite user',
    element(
      'p',
      'New users join as team leads. Creating a new link replaces any pending invitation for this email.'
    ),
    editor
  )
}

// =================================================================================
// Show the address whose invitation is about to be revoked.
//
// @param user - Pending invitation containing the email address to revoke.
// =================================================================================
function revoke(user) {
  show(
    'Revoke invitation',
    element('p', 'Cancel the invitation for ' + user.email + '?'),
    form('Revoke invitation',

      // Revoke the confirmed invitation and refresh the directory.
      async () => {
        await api('adminRevoke', { email: user.email })
        await refresh('Invitation revoked.')
        dialog.close()
      }
    )
  )
}

// Dismiss the active dialog.
$('.close').onclick = () => dialog.close()

// Remove old controls and values when the dialog closes.
dialog.onclose = () => $('#fields').replaceChildren()

// Disable manual refresh while the request is pending and report any failure.
$('#refresh').onclick = async () => {
  const control = $('#refresh')
  control.disabled = true
  try {
    await refresh('Overview and directory updated.')
  } catch (error) {
    $('#notice').textContent = error.message
  } finally {
    control.disabled = false
  }
}
$('#invite').onclick = invite

// Apply the search text as the administrator types.
$('#search').oninput = () => {
  if (directory) render()
}
for (const id of ['users', 'invitations']) {

  // Switch directory tabs and clear the previous search.
  $('#' + id).onclick = () => {
    tab = id
    $('#search').value = ''
    if (directory) render()
  }
}
// Update just the overview so the directory keeps focus and open dialogs stay intact.
let polling = false
setInterval(

  // Refresh visible statistics without overwriting a newer manual refresh.
  async () => {
    if (document.hidden || polling || !directory) return
    polling = true
    const previous = directory
    try {
      const result = await api('adminList', { statsOnly: true })
      if (directory === previous) overview(result)
    } catch {
      if (directory === previous) $('#stats-update').textContent = 'Update failed. Retrying in 10 seconds.'
    } finally {
      polling = false
    }
  }, 10000)

// =================================================================================
// Refresh membership after returning to the tab, including after a role change.
// =================================================================================
function load() {
  refresh().catch(

    // Display the refresh error in the page notice.
    (error) => ($('#notice').textContent = error.message)
  )
}
document.addEventListener('visibilitychange',

  // Reload the directory when the tab becomes visible.
  () => {
    if (!document.hidden) load()
  }
)
window.addEventListener('pageshow',

  // Recheck access when the browser restores a cached page.
  (event) => {
    if (event.persisted) load()
  }
)
load()
