# Multi-stage Dockerfile for copygate remote MCP HTTP server (Hostinger VPS / Docker)
FROM node:22-bookworm-slim AS builder

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* tsconfig.json tsconfig.tools.json ./
RUN npm ci

COPY src ./src
COPY scripts ./scripts
COPY rules ./rules
COPY corpus ./corpus
COPY skill ./skill
COPY AGENTS.md llms.txt server.json LICENSE ./

RUN npm run build && npm run build:index && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787
ENV MCP_ALLOW_LOCALHOST_AUDIT=false

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/schemas ./schemas
COPY --from=builder /app/rules ./rules
COPY --from=builder /app/skill ./skill
COPY --from=builder /app/AGENTS.md ./AGENTS.md
COPY --from=builder /app/llms.txt ./llms.txt
COPY --from=builder /app/server.json ./server.json

RUN chown -R node:node /app
USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/mcp/http.js"]
