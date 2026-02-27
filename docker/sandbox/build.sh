#!/bin/bash
# Build and start the sandbox container.
# Run from the project root: bash docker/sandbox/build.sh

set -e

IMAGE_NAME="vtuber-sandbox"
CONTAINER_NAME="vtuber-sandbox"

echo "Building sandbox image..."
docker build -t "$IMAGE_NAME" docker/sandbox/

# Remove existing container if present
docker rm -f "$CONTAINER_NAME" 2>/dev/null || true

echo "Starting sandbox container..."
docker run -d \
  --name "$CONTAINER_NAME" \
  --memory=512m \
  --cpus=1 \
  --read-only \
  --tmpfs /tmp:rw,size=100m \
  --tmpfs /home/agent:rw,size=200m \
  --network=none \
  --security-opt=no-new-privileges \
  "$IMAGE_NAME" \
  sleep infinity

echo "Sandbox ready. Test with:"
echo "  docker exec $CONTAINER_NAME bash -c 'echo hello world'"
