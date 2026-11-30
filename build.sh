#!/bin/sh
# Minifies the juggling scripts into assets/min/. Run after editing assets/juggle*.js,
# and commit the result. The layout uses them when its `js` is '/assets/min/'.
set -e
cd "$(dirname "$0")"
npx --yes esbuild@0.25.0 assets/juggle*.js --minify --target=es2022 --outdir=assets/min
