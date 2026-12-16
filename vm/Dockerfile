# Portable Self-Hosted Lightweight Linux VM Container
# Runs Xvfb + Fluxbox + x11vnc + noVNC (port 6080) + xdotool + Blender 4.2 + Worker HTTP API (port 8080)
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:99 \
    RESOLUTION=1280x720x24 \
    LIBGL_ALWAYS_SOFTWARE=1 \
    BLENDER_VERSION=4.2.4 \
    BLENDER_MAJOR=4.2

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    unzip \
    wget \
    xz-utils \
    python3 \
    xvfb \
    fluxbox \
    x11vnc \
    novnc \
    websockify \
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
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN --mount=type=secret,id=host_ca \
    if [ -s /run/secrets/host_ca ]; then export SSL_CERT_FILE=/run/secrets/host_ca; fi \
    && curl -fsSL https://opencode.ai/install | bash -s -- --version 1.19.6 --no-modify-path \
    && OPENCODE_BIN="$(command -v opencode || echo /root/.opencode/bin/opencode)" \
    && cp "$OPENCODE_BIN" /usr/local/bin/opencode \
    && chmod 755 /usr/local/bin/opencode

WORKDIR /opt/blender-builder
RUN mkdir -p /tmp/exports

COPY blender_mcp_addon.py /opt/blender-builder/blender_mcp_addon.py
COPY pbr_textures.py /opt/blender-builder/pbr_textures.py
COPY mcp_cli.py /opt/blender-builder/mcp_cli.py
COPY blender_mcp_stdio.py /opt/blender-builder/blender_mcp_stdio.py
COPY opencode-workspace/AGENTS.md /opt/blender-builder/AGENTS.md
COPY docker_worker_server.py /opt/blender-builder/docker_worker_server.py
RUN chmod +x /opt/blender-builder/mcp_cli.py /opt/blender-builder/blender_mcp_stdio.py /opt/blender-builder/docker_worker_server.py

EXPOSE 6080 8080

CMD ["python3", "/opt/blender-builder/docker_worker_server.py"]
