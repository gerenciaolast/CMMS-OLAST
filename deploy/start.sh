#!/bin/sh
# Arranque del contenedor: migraciones + datos base (idempotente), API interna y web pública.
set -e
cd /app/apps/api
npx prisma migrate deploy
npx ts-node --transpile-only prisma/seed/seed.ts
PORT=3001 node dist/main.js &
API_PID=$!
cd /app/apps/web/.next/standalone/apps/web
PORT="${PORT:-10000}" HOSTNAME=0.0.0.0 node server.js &
WEB_PID=$!
# Si cualquiera de los dos procesos termina, el contenedor se reinicia.
while kill -0 "$API_PID" 2>/dev/null && kill -0 "$WEB_PID" 2>/dev/null; do sleep 5; done
echo "Un proceso terminó; reiniciando el contenedor" >&2
exit 1
