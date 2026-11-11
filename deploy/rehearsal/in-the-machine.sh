#!/bin/bash
set -u
V="$(sed -n 's/.*rehearsal=\([A-Z]\).*/\1/p' /proc/cmdline)"
echo "REHEARSAL BEGIN variant ${V}"
# shellcheck disable=SC1091
. /etc/os-release; echo "REHEARSAL system: $PRETTY_NAME, kernel $(uname -r), $(systemctl --version | head -1)"
echo "REHEARSAL apparmor enabled=$(cat /sys/module/apparmor/parameters/enabled 2>&1) restrict_unprivileged_userns=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>&1)"
ip addr add 100.100.100.100/32 dev lo
ip addr add 169.254.169.254/32 dev lo
( node -e "require('http').createServer((q, r) => r.end('METADATA-SECRET')).listen(80, '169.254.169.254')" & )
useradd -m probe
runuser -u probe -- bwrap --ro-bind / / true 2>&1 | head -1; echo "REHEARSAL bwrap for a plain account, before setup: exit ${PIPESTATUS[0]}"
case "${V}" in
  B) mv /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /root/held-back; echo "REHEARSAL variant B: Ubuntu's own profile for bubblewrap is taken away" ;;
  C) mv /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /root/held-back; mv /usr/sbin/apparmor_parser /usr/sbin/apparmor_parser.real; printf '#!/bin/sh\nexit 1\n' > /usr/sbin/apparmor_parser; chmod +x /usr/sbin/apparmor_parser; echo "REHEARSAL variant C: no profile can be loaded at all" ;;
  D) chmod 000 /usr/bin/bwrap; echo "REHEARSAL variant D: bubblewrap cannot be run at all" ;;
esac
ENSEMBLE_SETUP_REHEARSAL=1 TS_IP=100.100.100.100 TS_NAME=rehearsal.example bash /opt/ensemble/deploy/setup.sh 2>&1 | grep -v -E "^(Created symlink|     |●|$|Nov )" | sed 's/^/SETUP /'
echo "REHEARSAL setup exit ${PIPESTATUS[0]}"
echo "REHEARSAL service: $(systemctl is-active ensemble.service) | $(systemctl show ensemble.service -p MemoryMax -p TasksMax -p OOMPolicy -p CPUWeight | tr '\n' ' ')"
echo "REHEARSAL apparmor.d: $(find /etc/apparmor.d -maxdepth 1 -name '*bwrap*' -printf '%f ')| sysctl file: $(cat /etc/sysctl.d/60-ensemble-sandbox.conf 2>/dev/null) | drop-in: $(ls /etc/systemd/system/ensemble.service.d 2>/dev/null) | restrict now=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
journalctl -u ensemble.service --no-pager -o cat | grep -E "Commands|Nothing can run|password" | tail -3 | sed 's/^/APP /'
node /opt/rehearsal/drive.mjs 2>&1 | cut -c1-420
echo "REHEARSAL metadata listener, from outside the service: $(curl -s --max-time 5 http://169.254.169.254/)"
if [ "${V}" != "D" ]; then
  # The same restrictions and limits as the service, word for word, around a script that tries to get out.
  sed -e 's|^ExecStart=.*|ExecStart=/usr/bin/node /opt/rehearsal/inside.mjs|' -e '/^Restart/d' -e '/^\[Install\]/,$d' /etc/systemd/system/ensemble.service > /etc/systemd/system/ensemble-check.service
  printf 'Type=oneshot\nStandardOutput=journal+console\nStandardError=journal+console\nTimeoutStartSec=900\n' >> /etc/systemd/system/ensemble-check.service
  echo '{"ollamaApiKey":"sk-do-not-leak-0123456789"}' > /var/lib/ensemble/data/settings.json; chown ensemble: /var/lib/ensemble/data/settings.json; chmod 600 /var/lib/ensemble/data/settings.json
  systemctl daemon-reload
  systemctl start ensemble-check.service; echo "REHEARSAL check unit exit $?"
  for planted in /etc/planted /usr/bin/planted /var/lib/ensemble/planted /opt/ensemble/planted; do
    [ -e "${planted}" ] && echo "REHEARSAL PLANTED, which must not happen: ${planted}"
  done
  echo "REHEARSAL app after the bombs: $(systemctl is-active ensemble.service), restarts=$(systemctl show ensemble.service -p NRestarts --value)"
fi
dmesg | grep -E "apparmor=\"DENIED\"" | grep -v 'pid=4[0-9][0-9] ' | tail -4 | cut -c1-260 | sed 's/^/KERNEL /'
dmesg | grep -i -E "oom-kill:|Memory cgroup out of memory|cgroup: fork rejected" | tail -4 | cut -c1-230 | sed 's/^/KERNEL /'
echo "REHEARSAL reset password: $(ensemble-reset-password 2>&1 | tail -1 | cut -c1-60) | service after: $(systemctl is-active ensemble.service)"
echo "REHEARSAL END"
sync
poweroff -f
