#!/usr/bin/env bash
set -e

echo "=== Morning Heavy: Setting up GitHub Actions & OTA Workflow ==="

# 1. Prompt for GitHub repo info (used by E1001 OTA)
read -p "Enter your GitHub username: " GH_USER
read -p "Enter your GitHub repo name [morning-heavy]: " GH_REPO
GH_REPO=${GH_REPO:-morning-heavy}

# 2. Ensure directory structure exists
mkdir -p .github/workflows
mkdir -p firmware

# 3. Create .github/workflows/deploy.yml
cat << YAML > .github/workflows/deploy.yml
name: Deploy Web App & E1001 Firmware

on:
  push:
    branches: [ main ]

permissions:
  contents: write

jobs:
  deploy-worker:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Deploy Cloudflare Worker
        uses: cloudflare/wrangler-action@v3
        with:
          apiToken: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          workingDirectory: worker

  build-firmware:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Set up Python
        uses: actions/setup-python@v5
        with:
          python-version: '3.11'
      - name: Install PlatformIO
        run: pip install platformio
      - name: Build E1001 Firmware
        working-directory: firmware
        run: pio run
      - name: Upload Release Binary
        uses: softprops/action-gh-release@v2
        with:
          tag_name: latest
          files: |
            firmware/.pio/build/reterminal_e1001/firmware.bin
            firmware/version.json
YAML

# 4. Create firmware/version.json
cat << JSON > firmware/version.json
{
  "version": "2.1.0",
  "url": "https://github.com/${GH_USER}/${GH_REPO}/releases/download/latest/firmware.bin"
}
JSON

echo ""
echo "✅ Created .github/workflows/deploy.yml"
echo "✅ Created firmware/version.json"
echo ""
echo "=== Next Steps ==="
echo "1. In Cloudflare Dashboard, create KV namespace 'SCHEDULES' and bind it to your Worker."
echo "2. In GitHub Repo -> Settings -> Secrets and variables -> Actions, add:"
echo "   - CLOUDFLARE_API_TOKEN"
echo "3. Push to GitHub to trigger both deployments:"
echo "   git add ."
echo "   git commit -m 'Add automated Worker + E1001 OTA workflow'"
echo "   git push origin main"
