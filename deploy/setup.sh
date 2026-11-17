#!/usr/bin/env bash
# Sets up a fresh Ubuntu server to run Ensemble privately.
#
# When it finishes, the server accepts nothing from the internet. The app is
# reachable only from the devices on your Tailscale network, at
# http://ensemble:4317, and the server cannot start connections to those
# devices.
#
# Run once, as root, on first boot. It expects two values in the
# environment (see deploy/README.md for the four lines that supply them):
#   TAILSCALE_AUTH_KEY  joins this server to your Tailscale network
#   GITHUB_TOKEN        read-only access to the Ensemble repository
# The model key is not one of them. You enter it in the app, under Settings,
# once the server is up, so it never sits in the record of how the server
# was created.
set -euo pipefail
exec > >(tee -a /var/log/ensemble-setup.log) 2>&1

# A rehearsal (ENSEMBLE_SETUP_REHEARSAL=1) skips the four steps that need the internet, so everything after
# them can be tried on a machine that already has the packages, Node and the built code, such as a test system
# with no network. It needs TS_IP and TS_NAME given, in place of the ones Tailscale would hand out.
REHEARSAL="${ENSEMBLE_SETUP_REHEARSAL:-0}"
REPO="${ENSEMBLE_REPO:-0vertrained/Ensemble}"
PORT=4317
export DEBIAN_FRONTEND=noninteractive

if [ "${REHEARSAL}" = "1" ]; then
  : "${TS_IP:?a rehearsal needs TS_IP}" "${TS_NAME:?a rehearsal needs TS_NAME}"
  GITHUB_TOKEN="${GITHUB_TOKEN:-rehearsal}"
  echo "== Rehearsal: skipping steps 1 to 4"
else
: "${TAILSCALE_AUTH_KEY:?missing}" "${GITHUB_TOKEN:?missing}"

echo "== 1/8 Close the server to the internet"
apt-get update -y
apt-get install -y git curl ufw unattended-upgrades ca-certificates bubblewrap apparmor apparmor-profiles
ufw default deny incoming
ufw default allow outgoing
ufw --force enable

echo "== 2/8 Join the private network"
curl -fsSL https://tailscale.com/install.sh | sh
# --accept-dns=false keeps the server on its provider's DNS, so the rule below, which stops the server from
# starting connections into your network, does not also cut off its own name lookups.
tailscale up --auth-key="${TAILSCALE_AUTH_KEY}" --hostname=ensemble --ssh --accept-dns=false
ufw allow in on tailscale0
ufw deny out on tailscale0
TS_IP="$(tailscale ip -4 | head -n 1)"
TS_NAME="$(tailscale status --json | python3 -c 'import json, sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"

echo "== 3/8 Install Node"
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

echo "== 4/8 Fetch and build Ensemble"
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
fi

echo "== 5/8 Create the service account and its settings"
id ensemble >/dev/null 2>&1 || useradd --system --home-dir /var/lib/ensemble --create-home --shell /usr/sbin/nologin ensemble
install -d -o ensemble -g ensemble -m 0700 /var/lib/ensemble /var/lib/ensemble/data
install -d -m 0755 /etc/ensemble
(
  umask 077
  # required: the app starts no run whose commands it cannot shut in the sandbox.
  # The two daily limits are starting values; change them in the app, under Settings. The dollar one is
  # checked against what Ollama says the account has used, from this server or anywhere else.
  cat > /etc/ensemble/env <<SETTINGS
ENSEMBLE_LISTEN=${TS_IP}
ENSEMBLE_ALLOW_HOSTS=ensemble:${PORT},${TS_NAME}:${PORT}
ENSEMBLE_SANDBOX=required
ENSEMBLE_DAILY_TOKENS=${ENSEMBLE_DAILY_TOKENS:-3000000}
ENSEMBLE_DAILY_USD=${ENSEMBLE_DAILY_USD:-5}
SETTINGS
  printf 'GITHUB_TOKEN=%s\nENSEMBLE_REPO=%s\n' "${GITHUB_TOKEN}" "${REPO}" > /etc/ensemble/update.env
)

echo "== 6/8 Shut the team's commands in a sandbox"
# The team's tests and a project's install command run inside bubblewrap: no network for tests, the disk
# read-only except the run's own copy, and the app's settings and other runs out of sight. The check below
# is the app's own, run the way the service will run: as its account, unable to gain privileges.
sandbox_check() {
  runuser -u ensemble -- setpriv --no-new-privs env -i PATH=/usr/bin:/bin HOME=/var/lib/ensemble ENSEMBLE_SANDBOX=required \
    /usr/bin/node /opt/ensemble/packages/cli/dist/main.js sandbox
}
sandbox_ok() { sandbox_check >/dev/null 2>&1; }
SANDBOX_HOW="as installed"
if ! sandbox_ok && [ -f /usr/share/apparmor/extra-profiles/bwrap-userns-restrict ]; then
  # Ubuntu 24.04 lets a program create the namespaces a sandbox is made of only if a profile names it. This
  # profile ships with Ubuntu for bubblewrap, and takes privileges away again inside the sandbox.
  install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap-userns-restrict
  apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict || true
  SANDBOX_HOW="with Ubuntu's own profile for bubblewrap"
fi
if ! sandbox_ok; then
  if [ -f /etc/apparmor.d/bwrap-userns-restrict ]; then
    apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict || true
    rm -f /etc/apparmor.d/bwrap-userns-restrict
  fi
  # The plain form of the same permission, as Ubuntu ships for other programs that sandbox themselves.
  cat > /etc/apparmor.d/bwrap <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
PROFILE
  apparmor_parser -r /etc/apparmor.d/bwrap || true
  SANDBOX_HOW="with a profile that lets bubblewrap create namespaces"
fi
if ! sandbox_ok; then
  if [ -f /etc/apparmor.d/bwrap ]; then
    apparmor_parser -R /etc/apparmor.d/bwrap || true
    rm -f /etc/apparmor.d/bwrap
  fi
  # Last resort: lift Ubuntu's restriction for this whole server. Nothing but the app runs here, and the
  # sandbox it buys is worth more than the restriction it gives up.
  echo 'kernel.apparmor_restrict_unprivileged_userns=0' > /etc/sysctl.d/60-ensemble-sandbox.conf
  sysctl -p /etc/sysctl.d/60-ensemble-sandbox.conf || true
  SANDBOX_HOW="with Ubuntu's restriction on namespaces lifted for this server"
fi
if sandbox_ok; then
  echo "The sandbox works ${SANDBOX_HOW}."
else
  # Nothing helped, so nothing stays changed: Ubuntu's restriction goes back on.
  if [ -f /etc/sysctl.d/60-ensemble-sandbox.conf ]; then
    rm -f /etc/sysctl.d/60-ensemble-sandbox.conf
    sysctl -w kernel.apparmor_restrict_unprivileged_userns=1 || true
  fi
  echo "WARNING: the sandbox does not work on this server, so the app will refuse to start runs. It said:"
  sandbox_check || true
fi

echo "== 7/8 Install the service"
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

# The app itself may write only its own folder. What the team runs is shut in further, by the sandbox.
# Settings that hide parts of /proc or /dev are left out on purpose: the sandbox cannot be built under them.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectKernelModules=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/ensemble
# The provider's metadata address can hand out the values this server was created with.
IPAddressDeny=169.254.0.0/16

# One runaway test must not take the server down. These limits cover the app and everything it runs. When
# memory runs out the kernel ends one process, and each command of a run marks itself as the one to end
# first, so the app carries on and the run records a failed command.
MemoryMax=75%
MemorySwapMax=0
TasksMax=2048
CPUWeight=50
OOMPolicy=continue
LimitCORE=0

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

# For an owner who has lost the app's password: run this in the server's console. The next person to open the
# app chooses a new one.
cat > /usr/local/sbin/ensemble-reset-password <<'RESET'
#!/usr/bin/env bash
set -euo pipefail
systemctl stop ensemble.service
runuser -u ensemble -- env -i PATH=/usr/bin:/bin HOME=/var/lib/ensemble \
  /usr/bin/node /opt/ensemble/packages/cli/dist/main.js reset-password --data /var/lib/ensemble/data
systemctl start ensemble.service
RESET
chmod 0700 /usr/local/sbin/ensemble-reset-password

# The terminal app, for someone at this server's console. It talks to the app the way a browser does, at the
# address the app listens on, and asks for the owner's password. It reads that one address from the app's
# settings and nothing else of them.
cat > /usr/local/bin/ensemble <<'TERMINAL'
#!/usr/bin/env bash
set -euo pipefail
listen="$(sed -n 's/^ENSEMBLE_LISTEN=//p' /etc/ensemble/env 2>/dev/null | head -n 1)"
exec /usr/bin/node /opt/ensemble/packages/cli/dist/term.js --server "http://${listen:-127.0.0.1}:4317" "$@"
TERMINAL
chmod 0755 /usr/local/bin/ensemble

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

echo "== 8/8 Start"
systemctl daemon-reload
systemctl enable ensemble.service ensemble-update.timer
systemctl start ensemble-update.timer

# Start the app and wait for it to say, in its own log, that it runs commands isolated.
start_and_check() {
  local since
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  systemctl restart ensemble.service
  for _ in $(seq 1 20); do
    if journalctl -u ensemble.service --since "${since}" --no-pager 2>/dev/null | grep -q "Commands run isolated"; then return 0; fi
    sleep 2
  done
  return 1
}
if start_and_check; then
  echo "The app is up and runs the team's commands in the sandbox."
elif sandbox_ok; then
  # The sandbox works for the account but not inside the service, so one of the service's own restrictions is
  # in its way. The sandbox protects more than they do: drop them and keep the sandbox.
  install -d /etc/systemd/system/ensemble.service.d
  cat > /etc/systemd/system/ensemble.service.d/10-sandbox.conf <<'DROPIN'
[Service]
ProtectSystem=false
ProtectHome=false
PrivateTmp=false
ProtectKernelModules=false
DROPIN
  systemctl daemon-reload
  if start_and_check; then
    echo "The app is up and runs the team's commands in the sandbox, with fewer restrictions on the service itself."
  else
    echo "WARNING: the app is up but cannot use the sandbox, so it will refuse to start runs."
  fi
else
  echo "WARNING: the app is up but cannot use the sandbox, so it will refuse to start runs."
fi
systemctl --no-pager --lines=8 status ensemble.service || true
echo "Done. With Tailscale on, open http://ensemble:${PORT} (or http://${TS_NAME}:${PORT}), choose the app's password, then add the model key under Settings."
