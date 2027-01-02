Before / after check of the whole app (Jan 2027). Made-up data only.
1. `python3 seed.py` makes seed.json. 2. `node snap.js <old app folder> A.json all`, `node snap.js <new app folder> B.json all`, `node diff.js A.json B.json`: every screen of every login and every PDF.
`flow.js` does real work (save, edit, delete, live changes, lost internet), `perf.js` measures speed, `pix.js` compares pictures, `audit.js` / `undef.js` list unused code, copies and missing names.
Needs playwright, acorn, acorn-walk and eslint-scope on NODE_PATH.
