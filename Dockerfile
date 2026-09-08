FROM oven/bun:1.3.9-slim
WORKDIR /app
COPY src ./src
COPY package.json ./
ENTRYPOINT ["bun", "src/cli.ts"]
