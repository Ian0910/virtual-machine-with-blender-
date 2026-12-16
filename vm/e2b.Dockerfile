# Custom E2B Desktop microVM template pre-baked with Blender 4.2 LTS + Blender MCP Addon
FROM e2bdev/desktop:latest

USER root

ENV DEBIAN_FRONTEND=noninteractive \
    LIBGL_ALWAYS_SOFTWARE=1 \
    BLENDER_VERSION=4.2.4 \
    BLENDER_MAJOR=4.2

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    unzip \
    wget \
    xz-utils \
    ca-certificates \
    python3 \
    xdotool \
    scrot \
    libgl1 \
    libgl1-mesa-dri \
    libglu1-mesa \
    libxi6 \
    libxkbcommon0 \
    libxrender1 \
    libxxf86vm1 \
    libxfixes3 \
    libsm6 \
    libice6 \
    && wget -q "https://download.blender.org/release/Blender${BLENDER_MAJOR}/blender-${BLENDER_VERSION}-linux-x64.tar.xz" -O /tmp/blender.tar.xz \
    && mkdir -p /opt/blender \
    && tar -xf /tmp/blender.tar.xz -C /opt/blender --strip-components=1 \
    && ln -sf /opt/blender/blender /usr/local/bin/blender \
    && rm -f /tmp/blender.tar.xz \
    && curl -fsSL https://opencode.ai/install | bash -s -- --version 1.19.6 --no-modify-path \
    && OPENCODE_BIN="$(command -v opencode || echo /root/.opencode/bin/opencode)" \
    && cp "$OPENCODE_BIN" /usr/local/bin/opencode \
    && chmod 755 /usr/local/bin/opencode \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /opt/blender-builder /tmp/exports && chmod 777 /tmp/exports

COPY blender_mcp_addon.py /opt/blender-builder/blender_mcp_addon.py
COPY pbr_textures.py /opt/blender-builder/pbr_textures.py
COPY mcp_cli.py /opt/blender-builder/mcp_cli.py
COPY blender_mcp_stdio.py /opt/blender-builder/blender_mcp_stdio.py
COPY opencode-workspace/AGENTS.md /opt/blender-builder/AGENTS.md
RUN chmod +x /opt/blender-builder/mcp_cli.py /opt/blender-builder/blender_mcp_stdio.py

USER user
