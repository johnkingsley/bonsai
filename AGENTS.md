# Working on Bonsai

These instructions apply throughout the repository, including browser, server, and test code.

## Protect players and the server

- Treat security as a requirement for every change. Never bypass a safeguard to make a feature work or a test pass.
- Treat all client input as untrusted. Validate types, sizes, ranges, and allowed values on the server before processing a request.
- Check identity, permissions, game membership, and seat ownership as appropriate for each action. Derive the current turn and legal moves from server state. Reject unauthorized or invalid actions without changing game state.
- Use parameterized SQL and render player-supplied text safely. Preserve session protections, request limits, and rate limits.
- Keep secrets and private player data out of source control, logs, and error messages. Return only the game information the requester is allowed to see.
- When changing a security boundary, add tests for malformed input and unauthorized access, including attempts to act as another player.

## Bots must never cheat

- Give every bot the same information and legal choices as a human in its seat, at every difficulty level.
- Base decisions only on the bot's own cards, visible game state, and information a human could remember or infer from play. Never inspect hidden hands, including a teammate's, the draw order, or future random outcomes.
- Use the same rules and server validation for bots and humans. Never manipulate deals, draws, turn order, or outcomes to favor a bot.
- When changing bot strategy, test that its choices are legal. With the bot's visible information and randomness held fixed, changing hidden cards or deck order must leave its decision unchanged.

## Document every JavaScript file and function

- Start each `.js` file with a `//` comment block explaining what the file does and how it fits into Bonsai. Put matching equals-sign separators above and below the description, then leave a blank line before the rest of the file.
- Leave a blank line before each function's comment block. Put the block immediately above the function, with no blank line between the comment and the code. This applies to declarations, methods, function expressions, arrow functions, nested helpers, and callbacks.
- Write each function description using `//` lines and indent it to match the function.
- Use the same separators for **top-level functions**. This includes function declarations at file scope and functions assigned directly to file-level variables, including arrow functions.
- Inside each top-level function's comment block, document every parameter in signature order using `// @param name - description`. Explain what the caller supplies, including units, optional values, defaults and any changes the function makes to the input. For destructured inputs, explain the fields or positions. Omit the parameter list when the function takes no arguments.
- Use plain `//` comments without separators for nested helpers, methods, callbacks, event handlers and immediately invoked functions, even when the surrounding statement is at file scope.
- For an inline callback, place its comment block immediately above the callback inside the call, or extract a named helper.
- Write in plain language for someone unfamiliar with the code. Explain the function's purpose and any important inputs, return values, side effects, assumptions, or unusual game rules. Explain why tricky logic is needed and keep comments accurate as behavior changes.

```js
// =================================================================================
// This module measures distances on the Bonsai board for bot strategy.
// =================================================================================

// =================================================================================
// Count forward steps between two track positions.
// Adding the track length handles moves that cross position zero.
//
// @param from - Starting track hole, numbered 0 through 67.
// @param to - Destination track hole, numbered 0 through 67.
// =================================================================================
function distance(from, to) {
  return (to - from + 68) % 68
}
```

## Verify changes

Run `npm test` after code changes. Report any failures or checks you could not run.

After every local change, restart the local Bonsai Docker service with the latest files. Use `docker compose up -d --build --force-recreate bonsai` or the standalone `docker-compose` equivalent. If Compose is unavailable, copy changed application files into the existing local container before restarting it. Preserve the data volume and verify that `http://127.0.0.1:3000/` responds and serves the updated app.
