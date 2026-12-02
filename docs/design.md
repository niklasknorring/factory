# UI design notes

Subject: a dispatcher's control board for one developer's agent loop. Issues
are trains, statuses are signal lamps.

## Tokens (`ui/src/styles.css`)

- Surfaces, light / dark: paper `#E4E9ED` / `#0D1216`, trough (lane
  background) `#D8DFE5` / `#10171C`, panel `#F3F6F8` / `#151D23`, raised
  (cards) `#FFFFFF` / `#1B252D`, rail `#DBE2E8` / `#0A0F13`. Ink, soft ink,
  rule, focus redefine in dark mode under the same names.
- **Lamps carry status meaning only**, never decoration:
  ready (green) · running (amber) · stop/escalated (red) ·
  human/your turn (indigo) · done (grey) · idle.
  Lit lamps glow; running lamps breathe. The same colours edge the cards
  (the ticket's stub) and top the lanes.
- A lamp is never the only signal: text always sits beside it.
- Type: Big Shoulders Display (signage condensed) for the wordmark, target
  title, section headings and big numerals; IBM Plex Sans for everything else,
  tabular figures. No monospace labels, no all-caps labels.
- Radii differ by role: controls 5px, cards 6px, panels and lanes 10px.

## The one memorable thing

The tower light beside the wordmark mirrors the factory: green ready, amber
running or reconnecting, red server unreachable. On load it does a lamp test
(all lit, then each settles). A running card gets moving hazard tape on top.
Both honour `prefers-reduced-motion`. Nothing else animates on its own.

## Layout

Left rail: targets, run control and agent limits. Main: board, with the selected
target's run-agent selector and profile editor beside its title. Model and
effort are agent-specific dropdowns; tool rules can be copied from an agent's
recommended preset, with individual rules under an advanced disclosure. Below
40rem the rail stacks above the board.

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

## Skills tab and the chat skill picker

Skills the owner added sit first, on raised cards; built-in ones follow, quieter. Installing is two
steps (look up a GitHub link, then pick and install) and says plainly that skills carry instructions and
scripts. In a chat, a "Use a skill" select under the message box applies to the next message only; the
transcript shows it as `/folder text`.

## Run app tab

A readout, then the address. The state is set in the condensed display face beside its lamp (green running,
amber starting or stopping, red crashed or didn't start, idle stopped), with uptime in soft ink. The address
is the loud thing: the link set like a station sign on a raised plate, the whole plate a link that opens in a
new tab; before the app has a port it is a dashed, quiet line saying so. Start is the one filled button;
Restart is outlined; Stop is outlined in the stop colour. Output is a plain trough, monospace, following the
newest line unless the reader scrolls up. A failure says what happened (exit code, or no port in N s) and
points to the output.
