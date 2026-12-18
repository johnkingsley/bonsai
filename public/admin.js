// Only administrators can load this module. Each operation also checks the current role.
const $ = (selector) => document.querySelector(selector)
const dialog = $('dialog')
const roles = { admin: 'Admin', team_lead: 'Team lead' }
const when = (time) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
let directory,
  tab = 'users'

// Insert names, addresses and game titles as text, including when editing an account.
function element(tag, text, style) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (style) node.className = style
  return node
}

function button(label, action, style = 'outline') {
  const control = element('button', label, style)
  control.onclick = action
  return control
}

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

function schedule(user) {
  const list = element('div', null, 'schedule')
  list.append(element('h3', 'Scheduled games'))
  if (!user.games.length) list.append(element('small', 'No scheduled games'))
  for (const game of user.games.sort((a, b) => a.time - b.time)) {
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
    if (![user.name, user.email].some((value) => value?.toLowerCase().includes(term))) continue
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
        button('Edit', () => edit(user))
      )
      card.append(header, schedule(user))
    } else {
      info.append(element('strong', user.email), element('small', 'Expires ' + when(user.expires)))
      header.append(
        info,
        role,
        button('Revoke', () => revoke(user))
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
  games.sort((a, b) => Number(b.active) - Number(a.active) || b.lastMove - a.lastMove)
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

async function refresh(message = '') {
  directory = await api('adminList')
  overview(directory)
  render()
  $('#notice').textContent = message
  $('#invite').disabled = false
}

function show(title, ...nodes) {
  $('#title').textContent = title
  $('#error').textContent = ''
  $('#fields').replaceChildren(...nodes)
  if (!dialog.open) dialog.showModal()
}

function form(label, action) {
  const node = element('form')
  const submit = element('button', label)
  node.append(submit)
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

function field(label, control) {
  const node = element('label', label)
  control.required = true
  node.append(control)
  return node
}

function edit(user) {
  const name = element('input')
  name.value = user.name
  name.maxLength = 24
  const role = element('select')
  for (const [value, label] of Object.entries(roles)) role.add(new Option(label, value))
  role.value = user.role
  const editor = form('Save changes', async () => {
    const result = await api('adminEdit', { email: user.email, name: name.value, role: role.value })
    if (result.lostAccess) return location.replace('/')
    await refresh('Account updated.')
    dialog.close()
  })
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

function invite() {
  const email = element('input')
  email.type = 'email'
  email.maxLength = 254
  const editor = form('Create invitation', async () => {
    const { invite } = await api('adminInvite', { email: email.value })
    const link = element('input')
    link.readOnly = true
    link.value = location.origin + '/#register=' + invite
    link.setAttribute('aria-label', 'Registration link')
    const copy = button('Copy link', async () => {
      try {
        await navigator.clipboard.writeText(link.value)
        copy.textContent = 'Copied'
      } catch {
        link.select()
        $('#error').textContent = 'Copy the selected link manually.'
      }
    })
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
  })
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

function revoke(user) {
  show(
    'Revoke invitation',
    element('p', 'Cancel the invitation for ' + user.email + '?'),
    form('Revoke invitation', async () => {
      await api('adminRevoke', { email: user.email })
      await refresh('Invitation revoked.')
      dialog.close()
    })
  )
}

$('.close').onclick = () => dialog.close()
dialog.onclose = () => $('#fields').replaceChildren()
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
$('#search').oninput = () => {
  if (directory) render()
}
for (const id of ['users', 'invitations']) {
  $('#' + id).onclick = () => {
    tab = id
    $('#search').value = ''
    if (directory) render()
  }
}
// Update just the overview so the directory keeps focus and open dialogs stay intact.
let polling = false
setInterval(async () => {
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

// Refresh membership after returning to the tab, including after a role change.
function load() {
  refresh().catch((error) => ($('#notice').textContent = error.message))
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) load()
})
window.addEventListener('pageshow', (event) => {
  if (event.persisted) load()
})
load()
