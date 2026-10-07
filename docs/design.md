# UI design notes

Subject: a dispatcher's control board for one developer's agent loop. Issues
are trains, statuses are signal lamps.

## Tokens (`ui/src/styles.css`)

- Paper `#E9EDF0`, panel `#F8FAFB`, ink `#1C2730`, soft ink `#52616D`,
  rule `#C9D1D7`. Dark mode redefines the same tokens.
- **Lamps carry status meaning only**, never decoration:
  ready (green) · running (amber) · stop/escalated (red) ·
  human/your turn (indigo) · done (grey) · idle.
- A lamp is never the only signal: text always sits beside it.
- Type: Instrument Sans throughout, tabular figures. Wordmark uses the
  condensed width. No monospace labels, no all-caps labels.

## Layout

Left rail: targets and run control. Main: board. Below 40rem the rail stacks
above the board.

## Copy

Sentence case, plain verbs, say what happens. Errors say what is wrong and
how to fix it.
