# Bonsai

Bonsai is a browser game for two to four players. The server deals the cards, validates moves, runs practice opponents and stores games and accounts in SQLite. It uses Node.js 24 or newer with no external packages.

## Linode deployment

For Apache, HTTPS, Fail2ban, per-player IP throttling, container limits and daily backups, follow the [production deployment guide](deployment/README.md). Run `deployment/compose` on the VPS to include the production settings. Keep port 3000 bound to localhost.

For a fresh VPS checkout, clone `https://github.com/johnkingsley/bonsai.git` as described in the guide. To update an existing production installation after pushing to `master`, run `sudo /opt/bonsai/deployment/update.sh` on the VPS. It backs up the database, rebuilds the image and restarts Bonsai.

## Run with Docker

From this directory, use the command that matches your Compose installation.

- Standalone Compose (installed on this workstation) — `docker-compose up -d --build`
- Docker Compose plugin — `docker compose up -d --build`

If Docker reports `unknown shorthand flag: 'd'`, check `docker-compose version` and use the hyphenated command if available. Open http://127.0.0.1:3000 on the host.

For Internet play, point a domain at your server, enable HTTPS on your web server, and proxy the entire site to the loopback port. Use a dedicated hostname. For example, with Caddy running on the host, replace the example domain in this Caddyfile.

```
bonsai.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Set `SECURE_COOKIE=1` in a file called `.env` beside compose.yaml for HTTPS and rerun the startup command above. Open the public HTTPS URL before copying invitations. Each invite uses the origin in the address bar. The game polls over HTTP and requires no additional ports.

Without Compose, use the following commands for a server behind HTTPS.

```sh
docker build -t bonsai .
docker run -d --name bonsai --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v bonsai-data:/data \
  -e SECURE_COOKIE=1 bonsai
```

Run a single instance with a persistent volume mounted at /data. Back up that volume with the container stopped. Compose keeps the named volume when you update the image. Removing the volume deletes accounts and games. The application stores email addresses, salted scrypt password hashes, session identifiers and match state. It has no password reset or email verification service. For a public deployment, configure request limits at the web proxy. The default configuration limits requests by immediate peer IP. The production Apache configuration passes a validated client IP through the trusted Docker gateway.

## Table chat

In the lobby or during play, type up to 160 characters below the header and press Enter or tap the send icon. Each message shows the sender’s name on a bubble matching their board color. Viewers, including hosts who watch, have black bubbles. Messages drift down the screen and fade after eight seconds. With reduced motion enabled, they fade in place. The server keeps recent messages in memory for delivery for ten seconds and saves no chat history.

## Game sounds

Use **123** in the header to turn spoken counting on or off while keeping the sound effects. The music-note button mutes all game audio independently of voice chat. Your browser remembers both settings.

The game says each number when the pawn lands, counting up from one even on backward moves. Ordinary hops are 560 ms apart, with a little extra time for captures. Split sevens count through all seven hops. A gate closes when a pawn lands on its starting block after leaving the nest. A bell rings when a pawn enters its home lane. The fourth pawn plays a victory sound instead, even if its teammate is still playing. Fireworks burst for six seconds over the winner’s nest or both winning teammates’ nests in four-player games. Muting the game silences the fireworks while keeping the display. A rising chime signals a swap and a falling chime follows a captured pawn back to its nest.

Some browsers require a tap or keypress before sound can play. Hidden tabs and reduced-motion mode skip move animations and their sounds. The spoken numbers use locally stored clips generated with Kokoro’s Heart voice. No speech service or microphone access is needed.

## Voice chat

Players and viewers can select the headphones icon in the header to join audio with their microphone off. The microphone icon controls what others hear and releases the microphone when switched off. The speaker icon mutes or restores incoming voices. Select the people icon to see who’s connected or the red handset to leave audio without leaving the game. Joining from another tab takes over your audio session.

For one-way audio, join voice on both devices and open **People → Audio diagnostics** on each. Speak on one device and compare **Your microphone** with the meter under your name on the other device. The incoming meter measures audio before speaker mute. Levels below −60 dB are very quiet. Use the live meters to check for speech. Chrome can report zero incoming energy even during successful playback through Web Audio. If the incoming meter moves but you hear nothing, check the speaker toggle, audio engine state and device output.

Packet counts, packet loss and incoming energy are cumulative for the current streams. “Lost at peer” comes from the other browser’s feedback. A dash means the browser has no reading available. “Direct” and “TURN relay” describe the selected connection. Diagnostics run locally only while the panel is visible.

Use HTTPS or localhost for microphone access. Browsers exchange audio directly over WebRTC, which can reveal network addresses to other participants. Bonsai keeps connection details temporarily in server memory and does not record audio.

For the [production Coturn setup](deployment/turn.md), Bonsai issues ten-minute relay credentials to players and viewers while another participant is in voice chat. The signing secret stays on the server.

By default clients use Google's STUN server for network discovery. Some networks require a TURN relay. To configure your own servers, export `ICE_SERVERS` as a JSON array before starting Node or Compose. For example, `export ICE_SERVERS='[{"urls":"stun:stun.example.org:3478"}]'`. Use `[]` for local-only discovery. TURN entries can include `username` and `credential`. Anyone who joins a call receives these values, so use scoped credentials and keep relay administration secrets private.

## Create the first admin

With the service running, replace the email below with your own. Use the public HTTPS site URL instead of localhost for a remote server.

```sh
docker-compose exec bonsai node server.js invite-admin you@example.com http://localhost:3000
```

Open the printed private link in a signed-out browser and complete registration with the invited address. The account receives the admin role when you register. Omit the URL to print a code for **Use invitation** instead. Only someone with console access can issue an admin invitation. Do not share the link or code.

## Manage accounts

Sign in as an admin and select **Admin** in the navigation bar, or open `/admin`. Both the page and the API check the role on the server. Team leads can schedule and host games. Admins can do everything a team lead can do and manage accounts.

- **Game overview** counts every game once, including instant games and games with bots. **In progress** means started and unfinished, even when nobody is online. **Upcoming** counts unstarted games scheduled for the future. Other unstarted games appear under **Waiting to start**. The overview refreshes every ten seconds while the tab is visible. Select **Refresh** to update both the overview and directory.
- An in-progress game is **Active** while a bot is taking a turn or if a seated human has viewed the board in the past 15 seconds. Viewers alone do not make a game active. Bots never count as players online. Online counts include only in-progress games and count each identity once per role across tables. Viewers expire after ten seconds.
- Expand **Games in progress** to see each table’s online counts and last recorded card play or discard, including bot moves. Older games show no recorded move until another card is played or discarded.
- Search users by name or email. Each registered account lists scheduled games hosted or joined, including the local start time, seat count and status. Instant and practice games are excluded. Older versions did not distinguish instant games from scheduled games, so older multiplayer rooms may also appear.
- Select **Edit** to change a display name or switch between **Admin** and **Team lead**. At least one admin must remain. Existing game seat names stay as originally entered. Email addresses are permanent sign-in identifiers.
- Select **Invite user** to create a team lead invitation. Copy the private link or open your email app. Use **Pending invitations** to see expiry dates or revoke a link. To add an admin, invite a team lead and promote them after registration.

## Invite a team lead from the console

Existing accounts keep working after an upgrade and default to team lead. Only signed-in admins and team leads can create or start games, including practice games. Guests can join using a game link or code. A game invitation does not grant hosting privileges.

For a local development installation using standalone Compose 1.29, rebuild and replace the service before using the new commands. Keep the named data volume. The server adds the invitations table automatically.

```sh
docker-compose build
docker-compose stop bonsai
docker-compose rm -f bonsai
docker-compose up -d
```

With the service running, replace the sample address and site URL below. For the first admin use the invite-admin command above.

```sh
docker-compose exec bonsai node server.js invite friend@example.com https://bonsai.example.org
```

Send the printed link privately to the invited address. Bonsai does not send email. Opening it fills in the account invitation code. The recipient enters their display name, invited email address and a password. The account is signed in after successful registration.

Omit the site URL to print just a code. The recipient can select **Sign in** and then **Use an account invitation** to enter the code or paste the link. This also works on phones.

```sh
docker-compose exec bonsai node server.js invite friend@example.com
```

Invitations expire after seven days and work once. Issuing another for the same email replaces the previous one. To cancel a pending invitation, run the following command. This leaves existing accounts unchanged.

```sh
docker-compose exec bonsai node server.js revoke friend@example.com
```

Treat the invitation like a password. Anyone with both the link and the invited email address can register before the recipient. An account invitation is separate from a game code or a guest seat recovery link.

For the Docker Compose plugin use `docker compose` in place of `docker-compose`. When running directly with Node, run `node server.js invite EMAIL [SITE_URL]` or `node server.js revoke EMAIL` in the project directory with the server's DATA_DIR.

## Play

- Sign in and choose **Play now** to open a four-seat lobby. **Schedule a game** asks for a date and time, then opens the same lobby. Use **Edit details** to change the game name, your display name or the scheduled time. Times appear in each visitor’s local time zone.
- Choose **Invite** in the lobby or **Invite viewers** at the table. Guests can scan the QR code with a phone or tablet camera. The browser generates it locally from the invitation link. Open Bonsai at an address both devices can reach, since localhost only works on the host device. You can also use **Copy invite**, **Email invite** or the device share sheet to invite people. The link and game code stay the same when you edit the lobby. Send updated details yourself if plans change. There are no automatic reminders.
- If you open an invitation or enter a game code while signed in, choose your account or **Join as a different person**. The second option creates a separate guest in that tab. Enter their name, then hand over the tab. Refreshing keeps the guest in the game. Opening a game from **Your games** skips this choice.
- Your account stays signed in elsewhere in the browser. Anyone who can navigate away from the guest tab could still use your account. Use a separate browser profile when lending the whole device.
- Guests open the link or choose **Join with code**, then enter a display name. Everyone joins as a viewer. Any number of viewers can watch the board, including after play starts. Keep the invitation private. Viewers can send and receive text messages and join voice chat in the lobby and during play. They cannot see private hands or make moves.
- During play, viewers see the current viewer count and names below **Recent plays**, with their own name marked **(you)**. The host sees the list below **Invite viewers**. A viewer disappears from the list about ten seconds after closing or hiding the game tab and reappears when they return.
- Only the host can change the player count or assign seats. Choose a viewer in a color’s menu to give them that seat. Choose another seated player to swap places. Choosing **Bot** or **Open seat** moves the person to Viewers. You can do this with your own seat too. Red and green play blue and purple in a four-player game. Two or three players play individually. Reducing the player count moves people in removed seats to Viewers.
- Fill every seat with a player or bot and choose **Lock and start**. This locks the lineup and deals immediately, even for all-bot games. The scheduled time is a meeting time. Only the host starts the game.
- Select cards and confirm the exchange. On your turn select a playable card and choose a move for a pawn labeled A, B, C, or D. Selecting a move keeps its arrow on the board. Pawns stay in place until you press **Play**. For sevens, choose moves until all seven steps are allocated.
- After confirmation, pawns hop one space at a time and swaps move both pawns together. The next player’s controls become available when the move finishes. Turn on reduced motion in your device settings to skip animations.

## Rejoin a game

Open the homepage and select **Resume game** under **Your games**. Waiting games have an **Open lobby** link. The original invitation also works. Players who joined while signed in can sign back into the same account on another device. Guests who joined while signed out need their original browser profile and its 90-day cookie. Guests using **Join as a different person** should keep their original tab open. Their separate session expires after 90 days.

If a guest loses that cookie or changes devices, the host can select **Help a guest rejoin** in the lobby or at the table. Select the guest and privately send them the recovery link. Anyone with this link can take that seat, so verify the recipient. It expires after 15 minutes, works once and supersedes the previous link for that seat.

Opening the link prompts the guest to confirm **Resume game**. Confirmation transfers that seat and hand to the receiving browser or signed-in account. The old session loses access to that seat. Other games are unaffected. A person already seated in the same game cannot claim another seat. Hosts cannot transfer registered players, computer players or their own seat. Sign in before hosting to retain access across devices.

## Rule interpretations

If no card can be played, choose one card to discard (Jokers last) or use **Discard all** to sit out until the next deal. Even if a block clears, a player who discarded their hand waits for the next deal. Computer players discard all when all their pawns are in the nest and no card can get them out. The photo gives 17 track spaces per quarter plus an uncounted start. Four moves back from start onto the fourth preceding hole. Coming forward, a pawn enters home after the last hole before its own start. Finished homes stay protected. A Jack swaps two track pawns of different colors. A split seven moves each selected pawn once. A tied low cut uses the first tied seat.

Two players sit opposite. Three use consecutive sides and rotate the dealer after the last complete four-card deal. Both variants are individual races. In four-player games both partners must finish.

## Computer players

Bots use their own cards, the board, public hand sizes and the ranks played or discarded since the last shuffle. They weigh progress toward home, captures, threats and starting blocks. In four-player games they score both partners' positions and pass cards that can help their partner.

The server compares up to six promising moves and projects up to two more plays from the same hand. Opponents can interrupt these plans. The search targets 8 ms per turn and uses the last completed comparison if time runs short. Move validation and replay generation take additional time. Existing games saved before card tracking was added start counting with the next play.

## Development

Run `npm start` to listen on port 3000 with local data in ./data. HOST, PORT and DATA_DIR override these defaults. Run `npm test` for the engine and security tests. For the network tests, use a separate test database. Run these commands in one shell with port 31973 available.

```sh
export DATA_DIR=$(mktemp -d) HOST=127.0.0.1 PORT=31973
node server.js &
server_pid=$!
sleep 1
node test/network.mjs http://127.0.0.1:31973
kill "$server_pid"
```

The network tests use the local invitation command and check registration, expiration, revocation, scheduling, mixed tables, spectator hosts, guest seats, privacy, exchange, play and seat recovery.

## License

Bonsai’s code is licensed under the [MIT License](LICENSE).

The browser includes [uqr](https://github.com/unjs/uqr) 0.1.2 under the MIT license. See [the bundled license](public/uqr.js).

### Sound credits

big-gate-close.wav by newagesoup -- https://freesound.org/s/339369/ -- License: Attribution 4.0

The [original recording](sounds/339369__newagesoup__big-gate-close.wav) and its use in `public/moves.wav` are covered by [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). The game copy removes 160 ms of leading silence, reduces the level and converts the recording to 16 kHz mono.

BELLHand-Samsung Galaxy Smartphone, CU_Desk, Winning Signal_Nicholas Judy_TDC by designerschoice -- https://freesound.org/s/804776/ -- License: Attribution 4.0

The [original bell recording](sounds/804776__designerschoice__bellhand-samsung-galaxy-smartphone-cu_desk-winning-signal_nicholas-judy_tdc.wav) is licensed under [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). The game copy in `public/moves.wav` is converted to 16 kHz mono.

win.mp3 by David819 -- https://freesound.org/s/668436/ -- License: Creative Commons 0

The [original victory sound](sounds/668436__david819__win.mp3) is available under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). The game copy in `public/moves.wav` is quieter and converted to 16 kHz mono.

fireworks_city-periphery_2016.wav by matucha -- https://freesound.org/s/332148/ -- License: Attribution 4.0

The [fireworks recording](https://freesound.org/s/332148/) is licensed under [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). The game uses a six-second excerpt starting at 59.65 seconds, converted to 16 kHz mono with short fades.
