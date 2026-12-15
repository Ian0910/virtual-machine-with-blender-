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

WORKDIR /opt/blender-builder
RUN mkdir -p /tmp/exports

COPY blender_mcp_addon.py /opt/blender-builder/blender_mcp_addon.py
COPY mcp_cli.py /opt/blender-builder/mcp_cli.py
COPY docker_worker_server.py /opt/blender-builder/docker_worker_server.py
RUN chmod +x /opt/blender-builder/mcp_cli.py /opt/blender-builder/docker_worker_server.py

EXPOSE 6080 8080

CMD ["python3", "/opt/blender-builder/docker_worker_server.py"]
