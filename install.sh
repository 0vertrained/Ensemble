#!/bin/sh
# Install Ensemble on this computer.
#
# It builds the app where this file is, puts one command on your path, and then asks the few things the app
# has to be told. It does not use sudo, and it writes nowhere but this folder, the place for the command, and
# the app's own data folder. Run it again after fetching a newer version: it rebuilds, and asks nothing that
# is already set up.
#
#   ./install.sh              build, add the `ensemble` command, then run `ensemble setup`
#   ./install.sh --no-setup   build and add the command, and ask nothing
#   ./install.sh --bin DIR    put the command in DIR instead of ~/.local/bin
#
# For a small private server that only your own devices can reach, use deploy/setup.sh instead.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
bin=${ENSEMBLE_BIN:-$HOME/.local/bin}
ask=yes

while [ $# -gt 0 ]; do
  case "$1" in
    --no-setup) ask=no ;;
    --bin)
      [ $# -ge 2 ] || { echo "install.sh: --bin needs a folder" >&2; exit 2; }
      bin=$2
      shift
      ;;
    -h | --help)
      sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "install.sh: there is no option $1. Try --help." >&2
      exit 2
      ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

# What has to be here before anything is built.
command -v node >/dev/null 2>&1 || fail "Node is not installed. Ensemble needs Node 22 or newer: get it from nodejs.org, or with your system's package manager."
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 22 ] || fail "Ensemble needs Node 22 or newer, and this is Node $(node -p process.versions.node). Get a newer one from nodejs.org."
command -v npm >/dev/null 2>&1 || fail "npm is not installed. It comes with Node: install Node from nodejs.org."
command -v git >/dev/null 2>&1 || say "git is not installed. The app runs without it, but a run on a repository from GitHub cannot start. Install git when you can."
[ -f "$here/package-lock.json" ] || fail "This does not look like Ensemble's folder: $here has no package-lock.json. Run install.sh from the folder it came in."

cd "$here"
say "Installing what the app is built from. This takes a minute."
# Nothing the app is built from needs to run a script of its own to be installed, so none is let to.
npm ci --ignore-scripts --no-audit --no-fund
say "Building the app."
npm run build
npm run build:web

# One command, in a place this account owns.
mkdir -p "$bin"
bin=$(CDPATH='' cd -- "$bin" && pwd)
cat >"$bin/ensemble" <<EOF
#!/bin/sh
# Starts Ensemble from where it was installed. Written by install.sh.
exec node "$here/packages/cli/dist/main.js" "\$@"
EOF
chmod 755 "$bin/ensemble"
say ""
say "The command is at $bin/ensemble"
case ":$PATH:" in
  *":$bin:"*) run=ensemble ;;
  *)
    run=$bin/ensemble
    # The names of the files, to be read by a person: nothing here is to be opened.
    # shellcheck disable=SC2088
    case "${SHELL:-}" in
      */zsh) rc='~/.zshrc' ;;
      */bash) rc='~/.bashrc' ;;
      *) rc="your shell's start file" ;;
    esac
    say "$bin is not on your PATH, so the shell will not find the command by name yet. Add this line to $rc and open a new terminal:"
    say "  export PATH=\"$bin:\$PATH\""
    ;;
esac
say ""

# Asking needs a person. Where there is none, the machine is looked over and nothing is asked.
if [ "$ask" = yes ] && [ -t 0 ] && [ -t 1 ]; then
  "$bin/ensemble" setup --if-needed || true
  [ "$run" = ensemble ] || say "Until $bin is on your PATH, the command is: $run"
else
  "$bin/ensemble" doctor --offline || true
  say ""
  say "Set it up with: $run setup"
fi
