# png-squeeze

A lossless PNG re-encoder for the [**Squeeze screenshots into the smallest PNG**](https://make.fun/bounty/png-squeeze-01-run-20261127) bounty on make.fun.

[![png-squeeze](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Chyxd24/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Chyxd24/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

## What it does

Every instance is one 1280×720 screenshot, RGBA 8 bits a channel, stored as a PNG whose zlib
stream is in stored blocks (about 3.7 MB). `main.ts` reads `/input/<id>/image.png`, decodes it to
RGBA, and writes `/output/<id>/image.png` — the same pixels, losslessly, in the fewest bytes it can.

Per instance it:

1. decodes the stored PNG to RGBA (own inflate + unfilter),
2. enumerates every lossless form the checker accepts — grey (0), grey+alpha (4), RGB (2) with a
   `tRNS` key, RGBA (6), and palette (3) with `tRNS` in three orderings (by frequency, by
   luminance, by value; transparent entries first so `tRNS` stays short),
3. screens each form under several row-filter strategies (all-None, all-Sub, all-Up, min-sum,
   entropy) with zlib level 6, keeps the best,
4. rebuilds the winners with a per-row filter chosen by real zlib cost against the already-written
   bytes as dictionary, then re-deflates at level 9 with the default and filtered strategies,
5. keeps the smallest file. Ties keep the earlier candidate, and nothing reads the clock, so two
   runs agree byte for byte.

Only `IHDR`, `PLTE`, `tRNS`, `IDAT` and `IEND` are written, bit depth 8, not interlaced — exactly
the format the sealed checker reads.

## Run

```
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

On the graded sandbox it runs as `node /bot/main.ts` with `/input` and `/output`.

## Licence

MIT — see [LICENSE](LICENSE).
