#!/bin/sh
# Static source checks cannot prove runtime authorization, RLS, dynamic aliases or SQL semantics.
set -eu
cd "$(dirname "$0")/.."
exec node scripts/architecture.mjs
