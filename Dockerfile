FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates gosu tini bubblewrap \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
# Install only the Linux binary. Avoid the CLI wrapper's postinstall and keep the
# provider's own data under the persistent HOME configured by bridge-start.
RUN set -eu; arch="$(node -p process.arch)"; \
    case "$arch" in \
      x64) digest='pho2iWSpTXJkGqN8Ink1x5U3s2nQ7e1sMNoLEvB7N/KgmFYuoBPkRsu/oj6w5QvzwlRjuBmAymRef/fxQzJWhA==' ;; \
      arm64) digest='ObRYCdjD93fJYO51qOqPdOs621i1m9nHqDdJT6fONqtzhGz77JQmIEjkHB6dypQj2YL9Fcnnf5pRBtFZKIusPQ==' ;; \
      *) exit 1 ;; \
    esac; \
    file="$(npm pack --ignore-scripts --silent "@opencode/cli-linux-$arch@2.6.3")"; \
    echo "$(echo "$digest" | base64 -d | od -An -tx1 -v | tr -d ' \n')  $file" | sha512sum -c -; \
    tar -xOzf "$file" package/bin/opencode > /usr/local/bin/opencode; \
    chmod 755 /usr/local/bin/opencode; rm "$file"; \
    opencode --version
ARG INSTALL_NATIVE_AGENTS=1
RUN set -eu; [ "$INSTALL_NATIVE_AGENTS" = 1 ] || exit 0; \
    arch="$(node -p process.arch)"; \
    case "$arch" in \
      x64) agy='linux-x64/cli_linux_x64.tar.gz'; \
        sum='ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272' ;; \
      arm64) agy='linux-arm/cli_linux_arm64.tar.gz'; \
        sum='4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265' ;; \
      *) exit 1 ;; \
    esac; \
    node --input-type=module -e "import {pipeline} from 'node:stream/promises'; import {createWriteStream} from 'node:fs'; const r=await fetch(process.argv[1]); if(!r.ok) throw Error(r.statusText); await pipeline(r.body,createWriteStream('agy.tgz'))" "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/$agy"; \
    echo "$sum  agy.tgz" | sha512sum -c -; \
    tar -xOzf agy.tgz antigravity > /usr/local/bin/agy; \
    chmod 755 /usr/local/bin/agy; rm agy.tgz; \
    agy --version
RUN set -eu; [ "$INSTALL_NATIVE_AGENTS" = 1 ] || exit 0; \
    arch="$(node -p process.arch)"; \
    case "$arch" in \
      x64) digest='vQxyky4iTGbBPk9U8I4LGM7TR7M2pqfxhuMtGp5naZCjBB6nPeCOs61EgMmPrcGwq89/Q9EjNnOV9U1rCVWzBQ==' ;; \
      arm64) digest='O81z5EDWzCrJ6dHF53qDSODrD3Y2wnX2LkNanvryS9e3kkXXYQHiX4kdUQEgDz5ajDT/+sL1XZSpiw7nBIt7EQ==' ;; \
      *) exit 1 ;; \
    esac; \
    file="$(npm pack --ignore-scripts --silent "@anthropic-ai/claude-code-linux-$arch@2.1.352")"; \
    echo "$(echo "$digest" | base64 -d | od -An -tx1 -v | tr -d ' \n')  $file" | sha512sum -c -; \
    tar -xOzf "$file" package/claude > /usr/local/bin/claude; \
    chmod 755 /usr/local/bin/claude; rm "$file"; \
    claude --version
COPY *.js voice.py ./
COPY src ./src
COPY container.sh /usr/local/bin/bridge-start
RUN chmod 755 /usr/local/bin/bridge-start
ENV HOME=/data/home CFT_HOME=/data/bridge
ENTRYPOINT ["/usr/bin/tini","--","/usr/local/bin/bridge-start"]
CMD ["serve"]
