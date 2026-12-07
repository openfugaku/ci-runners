#!/bin/bash
# Start the collector and the web server. If either exits, stop the other and exit non-zero,
# so Docker's restart policy restarts the whole container.
mkdir -p "$(dirname "$DB_PATH")"
node collector/collector.mjs &
collector=$!
node server.js &
web=$!
trap 'kill $collector $web 2>/dev/null' TERM INT
wait -n
kill $collector $web 2>/dev/null
wait
exit 1
