# Custom E2B Desktop microVM template pre-baked with Blender 4.2 LTS + GIMP + Inkscape + FFmpeg + ImageMagick + Python Creative Stack
FROM e2bdev/desktop:latest

USER root

ENV DEBIAN_FRONTEND=noninteractive \
    LIBGL_ALWAYS_SOFTWARE=1 \
    BLENDER_VERSION=4.2.4 \
    BLENDER_MAJOR=4.2 \
    WORKSPACE_DIR=/workspace

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    wget \
    jq \
    xz-utils \
    ca-certificates \
    python3 \
    python3-pip \
    xdotool \
    scrot \
    ffmpeg \
    sox \
    nodejs \
    npm \
    chromium-browser \
    imagemagick \
    webp \
    librsvg2-bin \
    gimp \
    inkscape \
    mpv \
    feh \
    fonts-dejavu-core \
    fonts-liberation \
    fonts-noto-cjk \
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
    && pip3 install --no-cache-dir \
       pillow \
       opencv-python-headless \
       moviepy \
       numpy \
       trimesh \
       rembg \
       onnxruntime \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /opt/blender-builder /tmp/exports /workspace/uploads /workspace/work /workspace/exports \
    && chmod -R 777 /tmp/exports /workspace

COPY blender_mcp_addon.py /opt/blender-builder/blender_mcp_addon.py
COPY mcp_cli.py /opt/blender-builder/mcp_cli.py
COPY media_inspector.py /opt/blender-builder/media_inspector.py
COPY image_extractor.py /opt/blender-builder/image_extractor.py
RUN chmod +x /opt/blender-builder/mcp_cli.py /opt/blender-builder/media_inspector.py /opt/blender-builder/image_extractor.py

USER user
