# Sandboxed terminal environment for the VTuber agent.
# Restricted: no network egress (except via host), read-only root FS,
# limited memory, no sudo.

FROM node:20-slim

# Install useful CLI tools the agent might want
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    wget \
    jq \
    git \
    python3 \
    python3-pip \
    htop \
    tree \
    neofetch \
    figlet \
    cowsay \
    fortune-mod \
    sl \
    bc \
    file \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# Create agent user (no sudo)
RUN useradd -m -s /bin/bash agent

# Set up a workspace
WORKDIR /home/agent
RUN mkdir -p /home/agent/projects && chown -R agent:agent /home/agent

# Add cowsay and fortune to PATH
ENV PATH="/usr/games:${PATH}"

# Drop to unprivileged user
USER agent

# Keep container running
CMD ["bash"]
