# Run Ensemble on a private server

This puts the app on a small rented server that only your own devices can reach.

- **Private.** The server accepts nothing from the internet. You reach it over [Tailscale](https://tailscale.com), a private network between your devices, at `http://ensemble:4317`.
- **Separate from your computer.** The team's code and the tests it writes run on the server, not on your laptop.
- **One-way.** Your devices can open the app; the server cannot start connections to your devices.
- **Self-updating.** Every hour it checks the `main` branch and rebuilds if something was merged.

`setup.sh` does all of it on the server's first boot. You paste five lines when you create the server and never open a terminal.

## What you need first

| What | Where | Notes |
| --- | --- | --- |
| Tailscale account, and the app on your phone and laptop | tailscale.com | Free for personal use |
| Tailscale auth key | Tailscale admin console → **Settings** → **Keys** → **Generate auth key** | Leave **Reusable** off. It is used once. |
| GitHub token | GitHub → your picture → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token** | **Only select repositories** → Ensemble. **Repository permissions** → **Contents** → **Read-only**. Nothing else. |
| Ollama key | ollama.com → **Settings** → **Keys** | Make a new one for the server, so it can be revoked on its own. Set a spending limit on the account. |

## Create the server

These steps are for DigitalOcean. Any provider that runs Ubuntu 24.04 and accepts a first-boot script works the same way.

1. **Create** → **Droplets**.
2. **Region**: the one nearest you.
3. **Image**: Ubuntu 24.04 (LTS) x64.
4. **Size**: Basic, Regular, 2 GB memory / 1 CPU. Choose 4 GB / 2 CPUs if the projects you will point it at have large test suites.
5. **Authentication**: Password, long and random. It is only a fallback for the provider's recovery console.
6. **Advanced options** → **Add Initialization scripts** → paste the five lines below with your three values in place of the capitals.
7. **Hostname**: `ensemble`. Then **Create Droplet**.
8. **Networking** → **Firewalls** → **Create Firewall**: delete every inbound rule, keep the outbound rules, and apply it to the droplet. This is a second lock in front of the server's own.

```bash
#!/bin/bash
export TAILSCALE_AUTH_KEY='PASTE-TAILSCALE-KEY'
export GITHUB_TOKEN='PASTE-GITHUB-TOKEN'
export OLLAMA_API_KEY='PASTE-OLLAMA-KEY'
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github.raw" https://api.github.com/repos/0vertrained/Ensemble/contents/deploy/setup.sh | bash
```

Setup takes about five minutes. Then, with Tailscale switched on, open `http://ensemble:4317` on your phone or laptop.

## What is protected, and what is not

- **The app has no sign-in.** Its protection is that only devices on your Tailscale network can reach it. Do not share that network with people you would not hand the app to, and never turn on Tailscale Funnel for this server.
- **Test runs are not sandboxed yet.** The team's tests run as an unprivileged account that cannot change the system or the app's code and cannot read the GitHub token. They can read the Ollama key, because the app holds it and they run under the same account. A spending limit on the Ollama account bounds that. A proper sandbox for test runs is the next piece of safety work.
- **The three values you paste** stay in the provider's record of how the server was created. The app and its tests are blocked from reading that record. Treat the provider account itself as holding them: use a strong password and two-step sign-in there.
- **The GitHub token** can only read the Ensemble repository. When it expires, updates stop until you replace it in `/etc/ensemble/update.env`.

## If it does not come up

Open the droplet's **Recovery Console**, sign in as `root` with the password from step 5, and read `/var/log/ensemble-setup.log`. The last line that starts with `==` is the step it reached.

To remove everything, destroy the droplet and remove the `ensemble` machine in the Tailscale admin console.
