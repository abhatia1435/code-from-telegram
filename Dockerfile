FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates gosu tini bubblewrap \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY *.js voice.py ./
COPY container.sh /usr/local/bin/bridge-start
RUN chmod 755 /usr/local/bin/bridge-start
ENV HOME=/data/home CFT_HOME=/data/bridge
ENTRYPOINT ["/usr/bin/tini","--","/usr/local/bin/bridge-start"]
CMD ["serve"]
