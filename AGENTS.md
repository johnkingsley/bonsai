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

- Start each `.js` file with a comment block explaining what the file does and how it fits into Bonsai. Place it before imports or executable code.
- Leave a blank line before each function's comment block. Put the block immediately above the function, with no blank line between the comment and the code. This applies to declarations, methods, function expressions, arrow functions, nested helpers, and callbacks.
- Write each function description using `//` lines. Frame it with matching `//` separator lines made of equals signs, as shown below. Indent the entire block to match the function.
- For an inline callback, place its comment block immediately above the callback inside the call, or extract a named helper.
- Write in plain language for someone unfamiliar with the code. Explain the function's purpose and any important inputs, return values, side effects, assumptions, or unusual game rules. Explain why tricky logic is needed and keep comments accurate as behavior changes.

```js
// This module measures distances on the Bonsai board for bot strategy.

// =================================================================================
// Count forward steps between two track positions.
// Adding the track length handles moves that cross position zero.
// =================================================================================
function distance(from, to) {
  return (to - from + 68) % 68
}
```

## Verify changes

Run `npm test` after code changes. Report any failures or checks you could not run.
