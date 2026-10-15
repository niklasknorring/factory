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

Left rail: targets, run control and agent limits. Main: board. Below 40rem
the rail stacks above the board.

## Agent limits (rail)

An instrument readout, not a card: one 20-cell segmented gauge per quota
window (a cell is 5 %), the percentage in the condensed width, and a thin tick
where the window's clock stands, so cells past the tick mean usage is ahead of
time. The gauge takes the lamp colours as status: green within pace, amber
near the limit or ahead of pace, red at the limit, idle once the window has
reset since the reading. Readouts sit in a key/value grid with a fixed label
column, so every block lines up.

## Copy

Sentence case, plain verbs, say what happens. Errors say what is wrong and
how to fix it.
