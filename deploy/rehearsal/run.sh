#!/usr/bin/env bash
# Rehearse the server setup on a real Ubuntu 24.04 system, without renting a server.
#
# This builds a small Ubuntu 24.04 system (its own kernel, systemd and AppArmor, with the current updates),
# puts this checkout into it, boots it in an emulator and runs deploy/setup.sh inside as a rehearsal: every
# step from creating the service account on, for real. Then it uses the app the way a browser would, and
# tries to break out of a run under exactly the service's restrictions. Nothing needs the internet once the
# system is built, and nothing leaves the emulator.
#
#   sudo deploy/rehearsal/run.sh            the normal path, and each fallback forced in turn (A B C D)
#   sudo deploy/rehearsal/run.sh A          only the normal path
#
# A  Ubuntu as it comes: the sandbox should work with Ubuntu's own profile for bubblewrap.
# B  That profile taken away: it should work with the plainer profile.
# C  No profile can be loaded: it should work with Ubuntu's restriction on namespaces lifted.
# D  bubblewrap cannot run at all: setup should say so, and the app should refuse to start runs.
#
# Needs root, and on Ubuntu or Debian: apt install qemu-system-x86 mmdebstrap e2fsprogs. Build the app first
# (npm ci && npm run build && npm run build:web). Results are printed and kept in the work folder.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
WORK="${REHEARSAL_WORK:-/var/tmp/ensemble-rehearsal}"
NODE_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")"
VARIANTS=("$@")
[ "${#VARIANTS[@]}" -gt 0 ] || VARIANTS=(A B C D)
[ "$(id -u)" = "0" ] || { echo "Run this as root: it builds a system image."; exit 1; }
[ -f "${REPO}/packages/cli/dist/main.js" ] || { echo "Build the app first: npm ci && npm run build && npm run build:web"; exit 1; }

mkdir -p "${WORK}"
ROOT="${WORK}/rootfs"
if [ ! -d "${ROOT}/boot" ]; then
  echo "== Building Ubuntu 24.04 with its current updates"
  rm -rf "${ROOT}"
  mmdebstrap --variant=minbase \
    --include=systemd,systemd-sysv,udev,apparmor,apparmor-profiles,bubblewrap,util-linux,linux-image-virtual,initramfs-tools,kmod,procps,iproute2,ca-certificates,curl \
    noble "${ROOT}" \
    "deb http://archive.ubuntu.com/ubuntu noble main universe" \
    "deb http://archive.ubuntu.com/ubuntu noble-updates main universe" \
    "deb http://security.ubuntu.com/ubuntu noble-security main universe" > "${WORK}/build.log" 2>&1
fi

echo "== Putting this checkout and Node into it"
rm -rf "${ROOT}/opt/ensemble" "${ROOT}/opt/node" "${ROOT}/opt/rehearsal"
mkdir -p "${ROOT}/opt/ensemble" "${ROOT}/opt/node" "${ROOT}/opt/rehearsal"
tar -C "${REPO}" --exclude=.git --exclude=external --exclude='.sandbox-test-*' -cf - . | tar -C "${ROOT}/opt/ensemble" -xf -
tar -C "${NODE_HOME}" --exclude=include --exclude=share -cf - . | tar -C "${ROOT}/opt/node" -xf -
ln -sf /opt/node/bin/node "${ROOT}/usr/bin/node"
cp "${HERE}/drive.mjs" "${HERE}/inside.mjs" "${ROOT}/opt/rehearsal/"
install -m 0755 "${HERE}/in-the-machine.sh" "${ROOT}/opt/rehearsal/in-the-machine.sh"
chown -R root:root "${ROOT}/opt"
cat > "${ROOT}/etc/systemd/system/rehearsal.service" <<'UNIT'
[Unit]
Description=Rehearse the Ensemble server setup
After=apparmor.service systemd-sysctl.service systemd-journald.service local-fs.target network.target
[Service]
Type=oneshot
ExecStart=/opt/rehearsal/in-the-machine.sh
StandardOutput=journal+console
StandardError=journal+console
TimeoutStartSec=0
[Install]
WantedBy=multi-user.target
UNIT
mkdir -p "${ROOT}/etc/systemd/system/multi-user.target.wants"
ln -sf /etc/systemd/system/rehearsal.service "${ROOT}/etc/systemd/system/multi-user.target.wants/rehearsal.service"
echo "rehearsal" > "${ROOT}/etc/hostname"
echo "/dev/vda / ext4 defaults 0 1" > "${ROOT}/etc/fstab"
KERNELS=("${ROOT}"/boot/vmlinuz-*)
INITRDS=("${ROOT}"/boot/initrd.img-*)
KERNEL="${KERNELS[-1]}"
INITRD="${INITRDS[-1]}"

FAILED=0
for V in "${VARIANTS[@]}"; do
  echo "== Rehearsal ${V}"
  rm -f "${WORK}/disk.ext4" "${WORK}/console-${V}.log"
  mke2fs -q -t ext4 -d "${ROOT}" "${WORK}/disk.ext4" 6G
  # No network card: what runs in there cannot reach anything. Two processors and 2 GB, like a small server.
  timeout 1800 qemu-system-x86_64 -accel tcg,thread=multi -smp 2 -m 2048 -cpu max \
    -kernel "${KERNEL}" -initrd "${INITRD}" \
    -append "root=/dev/vda rw console=ttyS0 loglevel=3 systemd.show_status=0 rehearsal=${V}" \
    -drive "file=${WORK}/disk.ext4,if=virtio,format=raw" -nic none -display none -serial "file:${WORK}/console-${V}.log" -no-reboot || true
  rm -f "${WORK}/disk.ext4"
  tr -d '\r' < "${WORK}/console-${V}.log" | grep -E "REHEARSAL|SETUP (The|WARNING)|INSIDE|DRIVE|KERNEL" | sed -E 's/^\[[ 0-9.]+\] [^ ]+ //' | cut -c1-300
  grep -q "REHEARSAL END" "${WORK}/console-${V}.log" || { echo "Rehearsal ${V} did not reach its end. See ${WORK}/console-${V}.log"; FAILED=1; }
done
exit "${FAILED}"
