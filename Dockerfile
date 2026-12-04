# Scout on a server: the chat bot plus the daily search (src/serve.ts).
# Mount a persistent disk at /data: the database and chat memory live there.
FROM oven/bun:1.4
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src
COPY tsconfig.json ./
ENV SCOUT_DB=/data/radar.db
CMD ["bun", "src/serve.ts"]
