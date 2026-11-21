# Imagen única para despliegues sencillos (p. ej. Render): API NestJS (interna, :3001) + web Next.js (pública, $PORT).
# La web reenvía /api/v1 a la API dentro del mismo contenedor, así hay una sola dirección.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
  && pnpm build \
  && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static \
  && cp -r apps/web/public apps/web/.next/standalone/apps/web/public
ENV NODE_ENV=production \
    UPLOAD_DIR=/tmp/uploads \
    NEXT_TELEMETRY_DISABLED=1
EXPOSE 10000
CMD ["sh", "deploy/start.sh"]
