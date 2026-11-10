#!/usr/bin/env bash
# Sets up a fresh Ubuntu server to run Ensemble privately.
#
# When it finishes, the server accepts nothing from the internet. The app is
# reachable only from the devices on your Tailscale network, at
# http://ensemble:4317, and the server cannot start connections to those
# devices.
#
# Run once, as root, on first boot. It expects three values in the
# environment (see deploy/README.md for the five lines that supply them):
#   TAILSCALE_AUTH_KEY  joins this server to your Tailscale network
#   GITHUB_TOKEN        read-only access to the Ensemble repository
#   OLLAMA_API_KEY      the model key the team uses
set -euo pipefail
exec > >(tee -a /var/log/ensemble-setup.log) 2>&1

: "${TAILSCALE_AUTH_KEY:?missing}" "${GITHUB_TOKEN:?missing}" "${OLLAMA_API_KEY:?missing}"
REPO="${ENSEMBLE_REPO:-0vertrained/Ensemble}"
PORT=4317
export DEBIAN_FRONTEND=noninteractive

echo "== 1/7 Close the server to the internet"
apt-get update -y
apt-get install -y git curl ufw unattended-upgrades ca-certificates
ufw default deny incoming
ufw default allow outgoing
ufw --force enable

echo "== 2/7 Join the private network"
curl -fsSL https://tailscale.com/install.sh | sh
# --accept-dns=false keeps the server on its provider's DNS, so the rule below, which stops the server from
# starting connections into your network, does not also cut off its own name lookups.
tailscale up --auth-key="${TAILSCALE_AUTH_KEY}" --hostname=ensemble --ssh --accept-dns=false
ufw allow in on tailscale0
ufw deny out on tailscale0
TS_IP="$(tailscale ip -4 | head -n 1)"
TS_NAME="$(tailscale status --json | python3 -c 'import json, sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"

echo "== 3/7 Install Node"
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

echo "== 4/7 Fetch and build Ensemble"
# The token is passed as a header and never written into the checkout, which the service can read.
git_auth() {
  git -c "http.extraHeader=Authorization: Basic $(printf 'x-access-token:%s' "${GITHUB_TOKEN}" | base64 -w0)" "$@"
}
rm -rf /opt/ensemble
git_auth clone --depth 1 "https://github.com/${REPO}.git" /opt/ensemble
cd /opt/ensemble
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run build:web
chown -R root:root /opt/ensemble
chmod -R go-w /opt/ensemble

echo "== 5/7 Create the service account and its settings"
id ensemble >/dev/null 2>&1 || useradd --system --home-dir /var/lib/ensemble --create-home --shell /usr/sbin/nologin ensemble
install -d -o ensemble -g ensemble -m 0700 /var/lib/ensemble /var/lib/ensemble/data
install -d -m 0755 /etc/ensemble
(
  umask 077
  cat > /etc/ensemble/env <<SETTINGS
OLLAMA_API_KEY=${OLLAMA_API_KEY}
ENSEMBLE_LISTEN=${TS_IP}
ENSEMBLE_ALLOW_HOSTS=ensemble:${PORT},${TS_NAME}:${PORT}
SETTINGS
  printf 'GITHUB_TOKEN=%s\nENSEMBLE_REPO=%s\n' "${GITHUB_TOKEN}" "${REPO}" > /etc/ensemble/update.env
)

echo "== 6/7 Install the service"
cat > /etc/systemd/system/ensemble.service <<'UNIT'
[Unit]
Description=Ensemble, a team of agents with a web app
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
User=ensemble
Group=ensemble
EnvironmentFile=/etc/ensemble/env
Environment=HOME=/var/lib/ensemble
WorkingDirectory=/opt/ensemble
ExecStart=/usr/bin/node /opt/ensemble/packages/cli/dist/main.js ui --port 4317 --data /var/lib/ensemble/data
# The private network address may not be ready the moment the server boots; try again until it is.
Restart=on-failure
RestartSec=5

# The team runs tests a model wrote. Keep what they can touch small.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/ensemble
# The provider's metadata address can hand out the values this server was created with.
IPAddressDeny=169.254.0.0/16

[Install]
WantedBy=multi-user.target
UNIT

cat > /usr/local/sbin/ensemble-update <<'UPDATE'
#!/usr/bin/env bash
# Brings the server up to date with the main branch and restarts the app if anything changed.
set -euo pipefail
. /etc/ensemble/update.env
cd /opt/ensemble
git_auth() {
  git -c "http.extraHeader=Authorization: Basic $(printf 'x-access-token:%s' "${GITHUB_TOKEN}" | base64 -w0)" "$@"
}
before="$(git rev-parse HEAD)"
git_auth fetch --depth 1 origin main
git reset --hard --quiet FETCH_HEAD
if [ "${before}" = "$(git rev-parse HEAD)" ]; then
  echo "Already up to date."
  exit 0
fi
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run build:web
chown -R root:root /opt/ensemble
chmod -R go-w /opt/ensemble
systemctl restart ensemble
echo "Updated to $(git rev-parse --short HEAD)."
UPDATE
chmod 0700 /usr/local/sbin/ensemble-update

cat > /etc/systemd/system/ensemble-update.service <<'UNIT'
[Unit]
Description=Update Ensemble from the main branch
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/ensemble-update
UNIT

cat > /etc/systemd/system/ensemble-update.timer <<'UNIT'
[Unit]
Description=Check for a newer Ensemble every hour

[Timer]
OnBootSec=10min
OnUnitActiveSec=1h

[Install]
WantedBy=timers.target
UNIT

echo "== 7/7 Start"
systemctl daemon-reload
systemctl enable --now ensemble.service ensemble-update.timer
sleep 5
systemctl --no-pager --lines=5 status ensemble.service || true
echo "Done. With Tailscale on, open http://ensemble:${PORT} (or http://${TS_NAME}:${PORT})."
