# Run Ensemble on a private server

This puts the app on a small rented server that only your own devices can reach.

- **Private.** The server accepts nothing from the internet. You reach it over [Tailscale](https://tailscale.com), a private network between your devices, at `http://ensemble:4317`.
- **Separate from your computer.** The team's code and the tests it writes run on the server, not on your laptop.
- **Shut in.** On the server, those tests run in a sandbox: no network, a read-only disk apart from the run's own copy, and no view of the model key, the app's settings or any other run. The app refuses to start a run it cannot isolate.
- **One-way.** Your devices can open the app; the server cannot start connections to your devices. The one exception is one you can choose to make, for Switchyard on your computer: see the section on it below.
- **Self-updating.** Every hour it checks the `main` branch and rebuilds if something was merged. **Settings** → **Version** shows which version is running and since when, so you can see that a change has arrived. An update restarts the app. A run that is going at that moment goes on by itself once the app is back: everything it had finished is kept, and only the replies that were being written are asked for again. A plan that was waiting for you waits again.

`setup.sh` does all of it on the server's first boot. You paste four lines when you create the server and never open a terminal.

To run the app on your own computer instead, see [Installing it](../docs/install.md): one script builds it there and asks what it has to be told.

## What you need first

| What | Where | Notes |
| --- | --- | --- |
| Tailscale account, and the app on your phone and laptop | tailscale.com | Free for personal use |
| Tailscale auth key | Tailscale admin console → **Settings** → **Keys** → **Generate auth key** | Leave **Reusable** off. It is used once. |
| GitHub token | GitHub → your picture → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token** | **Only select repositories** → Ensemble. **Repository permissions** → **Contents** → **Read-only**. Nothing else. |
| Ollama key | ollama.com → **Settings** → **Keys** | Make a new one for the server, so it can be revoked on its own. Do not paste it when you create the server: you enter it in the app afterwards. Set a spending limit on the account. |

## Create the server

These steps are for DigitalOcean. Any provider that runs Ubuntu 24.04 and accepts a first-boot script works the same way.

1. **Create** → **Droplets**.
2. **Region**: the one nearest you.
3. **Image**: Ubuntu 24.04 (LTS) x64.
4. **Size**: Basic, Regular, 2 GB memory / 1 CPU. Choose 4 GB / 2 CPUs if the projects you will point it at have large test suites.
5. **Authentication**: Password, long and random. It is only a fallback for the provider's recovery console.
6. **Advanced options** → **Add Initialization scripts** → paste the four lines below with your two values in place of the capitals. Keep the address on IPv4 and leave IPv6 off; nothing here uses it.
7. **Hostname**: `ensemble`. Then **Create Droplet**.
8. Add DigitalOcean's own firewall. It is not on the droplet's page and not in the form you just filled in: once the droplet exists, open the **Create** menu at the top and choose **Cloud Firewalls** (the same page is under **Networking** → **Firewalls** in the main menu). Give it a name, delete the SSH rule under **Inbound Rules** so that list is empty, leave **Outbound Rules** as they are, pick `ensemble` under **Apply to Droplets**, and create it. This is a second lock in front of the server's own, which setup closes by itself in its first step.

```bash
#!/bin/bash
export TAILSCALE_AUTH_KEY='PASTE-TAILSCALE-KEY'
export GITHUB_TOKEN='PASTE-GITHUB-TOKEN'
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github.raw" https://api.github.com/repos/0vertrained/Ensemble/contents/deploy/setup.sh | bash
```

Only the two phrases in capitals change. Keep the quote marks and leave the last line exactly as it is. Filled in, the two middle lines look like `export TAILSCALE_AUTH_KEY='tskey-auth-…'` and `export GITHUB_TOKEN='github_pat_…'`. The Ollama key does not go here.

The script runs once, when the server is created, and cannot be changed afterwards. If a value was wrong or left as it was, destroy the droplet and create it again, with a new Tailscale key because each one works once.

Setup takes about five minutes. You know it worked when a device named `ensemble` appears in your Tailscale app. Then, with Tailscale switched on:

1. Open `http://ensemble:4317` on your phone or laptop. If the name does not open, the Tailscale app lists the server with an address in numbers: use `http://` followed by that address and `:4317`.
2. **Choose a password.** The app asks the first person who opens it to choose one, so do this straight away. Each browser then signs in once and stays signed in for thirty days.
3. Open **Settings** and paste the Ollama key under **Ollama key**. It is checked with Ollama and saved on the server.
4. Still in Settings, read **Isolation**. It should say that commands run isolated. If it says no run can start, see "If it does not come up" below.
5. **Daily limits** start at $5 and 3,000,000 tokens. Once the key is saved, the page also shows what Ollama says the account has used today and what is left on the plan. Change the limits there if you want.
6. **Stop the server's Tailscale key from expiring.** In the Tailscale admin console, open **Machines**, find `ensemble`, open its **⋯** menu and choose **Disable key expiry**. Tailscale otherwise makes every device sign in again after 180 days, and a server that accepts nothing from the internet would drop off your network that day.
7. Read **Wiki search** in Settings. It says whether the team's wiki is searched by meaning as well as by words. If it names a reason instead, see "If the key cannot make embeddings" below. The app works either way.

## A phone as the team's display

The whole app works on a phone. The monitor is the part made to be left on: one fixed screen that shows the team at work and tells you when the plan needs you, for a phone on a charging stand.

1. On the phone, with Tailscale switched on, open `http://ensemble:4317` in Safari and sign in.
2. Tap **Phone monitor**.
3. **Share** → **Add to Home Screen**. Open it from the new icon. A home-screen app keeps its own sign-in, so it asks for the password once more.
4. For a phone that stays on its stand: **Settings** → **Display & Brightness** → **Auto-Lock** → **Never**; **Accessibility** → **Guided Access** on, then triple-click the side button with the monitor open to keep the phone on it; and **Battery** → **Charging** → the 80% limit, since it never leaves the charger.

The display is dark by default, and the whole screen moves by a few pixels every few minutes, both to spare a screen that never switches off. Tap the clock for the daylight display. Tap the work in the middle of the room to go from the monitor into the app, where a run can be started and read.

Three taps on the chip icon open the controls for pausing, boosting, nudging and writing to one agent; the main guide says what each does. To use **BOOST**, first name the model a boosted agent moves to, under **Settings** → **Phone monitor**. A boosted agent spends from the same daily limits as everything else.

The monitor itself does not buzz when the plan starts waiting: the screen raises the alarm. To have the phone told wherever it is, turn on messages, as described under **Runs that start by themselves, and a message when one needs you** below.

## What is protected, and what is not

- **Two locks.** Only devices on your Tailscale network can reach the app, and the app asks each browser for the password you chose. The password is kept only as a hash, five wrong tries in a row lock sign-in for a while, and changing it signs every other browser out. Until you choose it, anyone on your Tailscale network could, which is why step 2 comes first. Never turn on Tailscale Funnel for this server: the app does not encrypt its own traffic and counts on Tailscale to do it.
- **Test runs are sandboxed.** The tests a model wrote, and a project's install command, cannot read the model key, the app's settings, other runs or the GitHub token, cannot change anything but the run's own copy, and tests cannot reach the network. The sandbox is bubblewrap, the one Flatpak uses. It rests on the Linux kernel and is not a virtual machine, so keep the server for this app alone.
- **Tool servers are sandboxed too.** A tool server you connect by a command runs in the same sandbox, with the network on, a folder of its own and the keys you entered for it. It cannot read the model key, the app's settings or other runs. Its keys are kept in the same file as the model key and are never sent back to a page.
- **Installing a project uses the network.** A project's own install scripts run shut in, but with the network on, and could send out the copy of that project. Point it at projects you would be willing to install on a spare computer.
- **The model key** is entered in the app and kept in one file on the server that only the app's account can read. It travels to the server inside Tailscale's encryption and is never sent back to a page.
- **The two values you paste** stay in the provider's record of how the server was created. One is a Tailscale key that worked once and is now spent. The other is the GitHub token, which can only read the Ensemble repository. The app and its tests are blocked from reading that record.
- **Spending.** Ollama bills per token. The app reads what the account has used today from Ollama itself, and once that reaches the dollar limit it starts no run and stops the ones that are going. That counts spending from anywhere, including a GitHub workflow using the same account. Ollama's figures arrive late, so the token limit is what holds in the meantime. If the figures cannot be read while a dollar limit is set, no run starts.
- **A runaway test cannot take the server down.** The app and everything it runs are held to three quarters of the server's memory and 2,048 processes. When memory runs out the kernel ends the run's command, not the app, and the run records a failed test. A command that fills the disk is ended before the disk is full.
- **Updates are built apart from everything else.** Every hour the server fetches `main`, and an account that can write only its own folder builds it. Root puts the result in place and runs nothing from the repository. A build that fails leaves the app as it was. Whoever can push to `main` still decides what the app does, so keep two-factor sign-in on for that GitHub account.
- **Node is updated with the system.** Its security releases are installed by themselves, like Ubuntu's own, and the app starts again on the new one within the hour.
- **The GitHub token** can only read the Ensemble repository. When it expires, updates stop until you replace it in `/etc/ensemble/update.env`.

## A server set up before December 28, 2026

It builds its updates as root, and nothing updates its Node. To change both, wait until this version has arrived (**Settings** → **Version**). Then open the droplet's **Recovery Console**, sign in as `root`, and run:

```bash
bash /opt/ensemble/deploy/setup.sh updater
```

It takes a few minutes and ends with `Done.` Your runs, settings and password stay as they are.

## If you lose the password

Open the droplet's **Recovery Console**, sign in as `root`, and run `ensemble-reset-password`. It forgets the password and signs every browser out. Then open the app and choose a new one. The saved model key and your runs are kept.

## If the server drops off your network

If the app stops opening months after it worked, and the Tailscale admin console shows `ensemble` as expired, step 6 was skipped. On the **Machines** page, open the server's **⋯** menu and choose **Temporarily extend key**, then choose **Disable key expiry** in the same menu within the half hour. Nothing on the server is lost.

## Another model service, and a backup

Ollama is enough to start. To give the team a stronger model, or a model to fall back on when one does not answer:

1. In **Settings**, under **Other model services**, choose the service (Anthropic, OpenAI, OpenRouter, or another one by its address) and paste its key there. The service is asked whether it takes the key, and the key is saved on the server beside Ollama's. Make a key for this server alone, so it can be revoked by itself. Do not paste it in a chat.
2. Under **Models**, choose which model does what. A model on the new service is written with the service in front, such as `anthropic/claude-sonnet-5-5`; the field offers the names each service lists. A field left empty keeps the model the server was set up with.
3. Under **Backup models**, name the model a call should go to when its own does not answer. A backup on a different service still works when a whole service is down.

The dollar limit under **Daily limits** reads Ollama's account only. Set the token limit with the other service in mind, and set a spending limit in that service's own console.

## Model calls through Switchyard on your computer

[Switchyard](https://github.com/0vertrained/Switchyard) is an LLM gateway. With the team's model calls going through it, every call is counted under the role and artifact it was for and the run it belongs to, with its tokens, cost and latency, and a share of them is kept, redacted, for grading. It can run on your Mac and be reached from this server over Tailscale.

1. **On the Mac,** run the one line in Switchyard's [guide](https://github.com/0vertrained/Switchyard/blob/main/docs/ensemble.md#on-a-mac-for-ensembles-server) in Terminal. It needs Docker Desktop and the Tailscale app, signed in. It asks for an Ollama key of the Mac's own, starts Switchyard, shares its `/v1` with your tailnet at `http://<the Mac's Tailscale address>:8080/v1`, and prints the key this server will use.
2. **Let this server reach the Mac.** Its firewall refuses every connection it would start over Tailscale. The script offers to add the single exception for you, over Tailscale SSH. To add it yourself, sign in as `root` (`ssh root@ensemble` from a device with Tailscale on, or the droplet's **Recovery Console**) and run, with the Mac's address in place:

   ```bash
   ufw insert 1 allow out on tailscale0 to 100.x.y.z port 8080 proto tcp
   ```

   This opens one address and one port, Switchyard's. Calls there need a key, and its admin API needs a token that never leaves the Mac; its dashboards are not shared at all. The key is kept with the other model keys, where runs' commands and tool servers cannot read it, and Switchyard stops it at $5 a day. To close it again: `ufw delete allow out on tailscale0 to 100.x.y.z port 8080 proto tcp`.
3. **In Settings,** under **Other model services**, choose **Switchyard**, give the address and the key the script printed, and save. The service is asked whether it takes the key, so this is also the check that the server reaches the Mac.
4. Under **Models**, put `switchyard/ensemble` in **Model that designs, writes and checks code**. The lighter roles and the aide use it too while their own fields are empty.
5. Under **Backup models**, name the Ollama model the team used before, such as `gemma4:31b`. A Mac sleeps; while it does, the backup answers, and Switchyard is tried again five minutes later. Without a backup, a run would stop the first time the Mac did not answer.

## The web, and tools from other servers

Both are off until you turn them on, and both are in **Settings**.

**The web.** Under **The web**, tick who may use it and press **Turn the web on**. The app tries one search with the Ollama key first, and says so if the key may not search. From then on the aide and the roles you ticked can search the web and read a page. Ollama's service fetches the page, never this server.

**A tool server.** Any server that speaks the Model Context Protocol (MCP) can be connected. Under **Tool servers**:

1. Choose **By a command**, give the server a short name, and paste the command its own instructions give, such as `npx -y @modelcontextprotocol/server-memory`.
2. If it needs a key, write it in the field below the command as `NAME=value`, by the name the server's instructions give. Make that key for this server alone, so it can be revoked by itself. Do not put it in the command, and do not paste it in a chat.
3. Press **Connect and read its tools**. The app starts the program on the server and lists its tools. The first start of an `npx` server downloads it, which can take a minute.
4. The server opens in the list above the form. Tick who may use it, check what each tool may do, and press **Save**.

What to know before you connect one:

- **Nothing that can write to your GitHub yet.** A key that can write, given to a tool server, would let an agent change a repository of yours. The draft pull requests described below need no such server: they go through the app, on your press. Until you have seen what the team does on a fork, give a GitHub server a token that can only read, or leave its writing tools **Off**.
- **A tool that changes something waits for you.** A tool set to **Ask me** stops its agent until you answer on the run's page, where what would be sent is shown. The bell at the top of every screen blinks and the monitor shows who is waiting. With messages turned on, as described below, your phone is told too.
- **The program is shut in.** It runs in the same sandbox as a run's tests, with the network, a folder of its own and the keys you gave it. It cannot read the model key, the app's settings, other runs or the GitHub token. It can send out whatever an agent hands it, so give a server only to the roles that need it.
- **The server's word is not checked.** A tool starts as **Allow** only where its server says it only reads. Read the list before you save it. If the server describes a tool differently later, that tool stops being used until you press **Look again**.
- **`npx` works because Node is installed.** A server whose command needs something else, such as `uvx` or `docker`, needs that on the server first. `setup.sh` does not install it, and it was not part of the rehearsal below.

To try both with a real model without touching this server: on GitHub, open the repository's **Actions** tab, choose **Proof: tools from outside**, and press **Run workflow**. It uses the `OLLAMA_API_KEY` secret the other live runs use. **What to prove** has three choices. **The web and a connected tool** is the one to start with: the job's summary says what the team looked up, which tool it used, what the command it built prints, and how the run ended, and the job passes only when the team used what it was given and what it built says what it found. **A connected tool, without the web** is for a key whose plan has no web search. **That the team says what it cannot do** asks for the web search with the web left off. It passes when the team says so in its requirements, before any code is written, and then leaves the answer out of what it builds: the proof approves the plan, runs the command the team built, and fails it for naming a release line it had no way to look up, or a page in its release note.

One run says little about a model: the first request to be run twice on the same harness passed once and failed once. **Times to make the proof** makes it that many times in one job, up to ten, one run after another. Each time is a whole run with its own budget of model calls, so five times can spend five times as much. The summary ends with how many passed and a line for what each built, and the job passes only when every time does. The job gives all of them 50 minutes together: a time that cannot begin by then is not made, and the count says so.

## Runs that start by themselves, and a message when one needs you

Both are off until you set them up. Do the message first: a run that starts by itself has nobody watching when its plan is ready.

**A message to your phone.** A message goes to one of two places, and from there through Apple's or Google's own notifications: a channel of yours on Discord, or the [ntfy](https://ntfy.sh) app. Choose the one you would rather have on your phone. For either, open the app at its Tailscale address, `http://ensemble:4317`, on the phone or on a computer. Use that address and not `localhost`: a message links back to the address the page was opened at.

To a Discord channel:

1. In Discord, choose a channel that only you read. A small server of your own, made for this, is the simplest: anyone who can read the channel reads these messages.
2. Open that server's settings, go to **Integrations**, and make a new webhook. Choose the channel it posts to, and copy the webhook's URL.
3. In the app, in **Settings**, under **Messages to your phone**, choose **A Discord channel**, paste the address, and press **Turn messages on**. One message is sent to try it. It is in the channel at once, and **Send a test** sends another.
4. If the message is in the channel and your phone stayed quiet, set that channel's notifications in Discord to all messages. These messages mention nobody, so a channel set to mentions only stays silent.

To the ntfy app:

1. On your phone, install the **ntfy** app from the App Store or Google Play.
2. In **Settings**, under **Messages to your phone**, leave **The ntfy app** chosen and press **Turn messages on**. The app makes up a topic name, sends one message to try it, and shows the name.
3. In the ntfy app, add a subscription and enter that name. The message from step 2 is there, and **Send a test** sends another.

What to know:

- **What a message holds.** Which run it is about, why it needs you, and a link to it. Never code, a plan or what an agent wrote. Untick **Name the run** to leave the run's title out too.
- **Nothing is answered from a message.** It tells you, and that is all. A plan is approved in the app, which the message links to, or through the bot described under **Talk to the team on Discord**.
- **On Discord, the webhook's address is the lock.** Anyone who has it can post to the channel. It is kept on this server and never shown again. **Forget the saved address** makes this server forget it; to cut the address off for good, delete the webhook in Discord.
- **On ntfy, the topic's name is the lock.** Anyone who has it can read these messages and send you one. Do not post it anywhere. **New topic name** makes another and cuts the old one off; follow the new one on the phone afterwards.
- **The link opens only on your network.** It is the app's Tailscale address, so tapping a message works while Tailscale is on.
- **A ntfy server of your own.** Under **A ntfy server of your own** you can name a server you run, with its access token. The token is kept on this server and never shown again. It has to be reachable from the internet: the firewall here does not let this server open connections to other devices on your Tailscale network. For an iPhone, ntfy's own guide says such a server has to set `upstream-base-url` to `https://ntfy.sh`, or the phone is not notified.

**A standing order.** **Standing orders**, on the first screen, holds requests that start without your press.

1. Press **Add an order** and give it a name.
2. Choose **At set times**, tick the days, and give the time on a 24-hour clock. The time zone is filled in from your browser.
3. Choose what the team works on, and say what it should do, as on **Start a run**. Choose **The demo** for a first try: it costs nothing.
4. Press **Save the order**. Its card says when it starts next. **Start it now** starts it at once.

To have issues start the work instead, choose **When an issue is labelled**, name a public repository as `owner/name`, and keep or change the label. On GitHub, open an issue on that repository and give it that label: within ten minutes the team starts on a copy of the repository with the issue as its request.

What to know:

- **A run it starts is an ordinary run.** The day's limits apply, and it works on a copy. A small job is done by one agent and read by a reviewer, and is there for you when you look. A larger one waits for you with its plan, and nothing of it is built until you approve that.
- **It writes nothing to GitHub.** No comment, no label, no pull request. A repository of yours is only ever read, the way anyone can read a public one. A private repository cannot be watched.
- **Name whose issues count.** Left empty, only the repository owner's issues are taken. An issue's words become the team's request, so add an account only if you would let that person type into **Start a run**.
- **One at a time.** An order starts nothing while a run it started is still going or waiting for you, so unanswered plans do not pile up. Its card says when that is why it is waiting.
- **The server restarts for updates.** A time that falls in a restart is acted on when the app is back. One that is found more than an hour late is skipped, and the card says so.

## Talk to the team on Discord

A bot of your own on Discord. What you say to it in a direct message is said to the aide, and the answer comes back there. A plan that waits, a tool that asks, and a run the aide put up each arrive with keys to press. The server calls out to Discord, so no port is opened and the firewall stays as it is.

It is separate from the messages to your phone above. Those go one way and carry no work. This goes both ways, and what you say, what the aide answers and the plans you are asked about pass through Discord. Leave it off for work that must not leave the server.

In a browser, at `discord.com/developers/applications`, signed in to Discord:

1. Press **New Application** and give it a name, such as Ensemble.
2. Open **Bot**. Press **Reset Token** and copy the token. Discord shows it once. Leave the three switches under **Privileged Gateway Intents** off: the bot asks for none of them.
3. Open **OAuth2**, and in the **URL Generator** tick **bot**. It needs no permissions. Open the address it makes, choose a server that is yours alone, and authorize. The bot is now in that server, which is what lets you message it.

In the app:

1. Open **Settings** and find **Talk to the team on Discord**.
2. Paste the token and press **Turn the bot on**. The panel says when the line to Discord is up, and shows a code.

In Discord:

1. In your server's list of members, tap the bot and choose **Message**.
2. Send it the code. It answers that it is yours, and the panel in the app says whom it answers.

Then say anything to it. A few words are commands when they are the whole message: `runs`, `new`, `stop` and `help`.

What to know:

- **It answers one account.** The first account to send the code is the one it answers. Messages and presses from anyone else, and anything said in a server's channel, are ignored. Whoever holds that Discord account is you to the bot: **Forget whom it answers** in Settings cuts it off.
- **The code works once.** It lasts ten minutes, and five wrong guesses void it. **New code** makes another.
- **A plan is read before it is approved.** The message carries the tasks and, before the keys, what the team said it cannot do. **Send it back** asks why, and takes your next message as the reason; `cancel` leaves the plan waiting.
- **The aide takes one thing at a time.** While it is still writing an answer, a second message is turned away, and `stop` ends the first. Once its answer has come, what you say next is kept and said to it when it has finished its turn, so nothing has to be typed twice.
- **It can do less than the app.** It talks to the aide, answers a plan, answers a tool and starts a run the aide put up. It changes no setting and opens no pull request, and stopping or continuing a run is done in the app.
- **The token is a key.** Paste it into the app and nowhere else. It is kept in `/var/lib/ensemble/data/settings.json`, which only the service account can read, and is never shown again. **Reset Token** in Discord's pages ends it.
- **With the messages to a phone also on, a plan reaches you twice.** Turn those off, or keep both.
- **It has not been tried against Discord itself.** It was built and tested against a stand-in for Discord that speaks the same protocol. If the panel says the line is down, it says why in Discord's own terms.

## From a terminal

The app can be typed at as well as pressed. The terminal app is a client of this server: it talks to it the way a browser does, asks for the same password, and holds no key of its own.

**On your own computer.** It needs Node 22 or newer; `node --version` says which you have.

1. Open the app at `http://ensemble:4317` and go to **Settings** → **From a terminal**. It shows two lines with the app's address already in them.
2. Paste the first into a terminal. It fetches one file, `ensemble.mjs`.
3. Paste the second. It asks for the owner's password, which is not shown as you type, and opens on a line to type at.

After the first time, `node ensemble.mjs` is enough: it remembers the address and the session. The session, never the password, is kept in `~/.config/ensemble/terminal.json`, which only your account can read. When it says it is older than the app, fetch it again with the first line.

**On the server itself.** Tailscale's SSH was switched on when the server was set up, so from a computer on your Tailscale network `ssh root@ensemble` opens its console. If your Tailscale access rules do not allow that, the droplet's **Recovery Console** does the same. Then:

- On a server set up from now on: `ensemble`.
- On a server set up before this was added: `node /opt/ensemble/packages/cli/dist/term.js --server http://$(tailscale ip -4):4317` the first time, and without `--server` after that.

What you type is said to the aide. `/help` lists the commands: `/runs`, `/watch`, `/plan`, `/approve`, `/start` and the rest. `/quit`, or Ctrl+C on an empty line, leaves. Leaving stops nothing: the runs go on in the app.

What to know:

- **It can do what the app's screens can, and no more.** Every change goes through the server's own checks. Approving a plan, allowing a tool and stopping a run each ask first.
- **It is one line at a time.** There is no start form in it. Ask the aide to put up a run and type `/start`, or use the app.
- **`ensemble` on the server is new.** It is written by `setup.sh` and was not part of the rehearsal below.

## Taking a run's work with you

At the end of a finished run's page, **Save as a patch** saves everything the run changed as one file, on the phone or laptop you are reading on. In your own copy of the project, `git apply` and the file's name make the changes. The page shows the whole command, and in the terminal `/patch` saves the same file. A run that stopped short offers what had landed by then.

**Put it on a branch** is for a run on a folder of the machine the app runs on. The app's service may write nowhere on the server but under `/var/lib/ensemble`, so for a folder anywhere else the page says why it cannot, and offers the patch.

## A draft pull request on GitHub

A run that worked on a repository from GitHub can have its work opened there as a draft pull request. It is off until you turn it on, it writes only to the repositories you list, and it happens only when you press for it on a finished run's page. Nothing is merged.

A repository you list is a fork, or one your account administers. Begin with a fork, and not with a project that matters: this is for finding out how good the team's work is. A repository of your own can be listed as it is, once you have read what is said about its workflows below.

On GitHub's website:

1. For a fork, open the project you want to try the team on and press **Fork**. The copy is made under your own account. Choose a public project that is someone else's: the app reads a public repository only, and GitHub does not fork a repository into the personal account that already owns it. Leave the fork's **Actions** tab as it is: a new fork runs no workflows, and that is what you want while a model's code arrives there. For a repository of your own there is nothing to do in this step.
2. Press your picture, then **Settings**, then **Developer settings** at the foot of the list, then **Personal access tokens**, then **Fine-grained tokens**, and **Generate new token**.
3. Give it a name and a short life, such as 30 days. Under **Repository access** choose **Only select repositories** and pick the fork, or your repository, and nothing else. For one that an organization holds, choose the organization under **Resource owner** first.
4. Under **Permissions**, for the repository, set **Contents** to **Read and write** and **Pull requests** to **Read and write**. Leave **Workflows** at no access: GitHub then refuses any push that changes a workflow, which is a second lock beside the app's own. To read what the checks on a draft said, also set **Checks**, **Commit statuses** and **Actions** to **Read-only**. They let the token read, and nothing more.
5. Generate the token and copy it. GitHub shows it once.

In the app:

1. Open **Settings** and find **Pull requests on GitHub**.
2. Paste the token, and list the repository as `owner/name`.
3. Press **Turn pull requests on**. The app asks GitHub whether the repository is a fork you can write to or one your account administers, and has git ask whether a push would be let in. Nothing is sent to it. What GitHub said is shown under the keys, and a refusal says which thing it was.

Then start a run on it: **Start a run**, a public GitHub repository, `owner/name`. When it finishes with every check passed, the end of its page has **Open a draft pull request**. The key asks first, and names the repository's workflows if it has any. On your yes the run's branch is pushed there as `ensemble/` and the run's id, and one draft is opened from it to the main branch. From the terminal, `/pr` does the same.

Once reviews or checks have come back on the draft:

1. Open the run's page. Under **What came back**, press **Read what came back**. The app asks GitHub for the draft's reviews, its comments and its checks, and writes nothing there.
2. Tick what the team should answer. The failing checks, and what you and anyone you let write to the repository said, are ticked to begin with. Add anything in your own words in the box under them.
3. Press **Answer these in a new run**, then **Yes, start it**. The new run starts from the draft's branch as it was read. If it is too much for one agent, its plan waits for you.
4. When it finishes with every check passed, press **Push to the draft**, then yes. Its commits go onto the same branch, and the draft on GitHub shows them.

From the terminal, `/draft` reads what came back and `/answer` starts the run, with what the app ticks to begin with.

What to know:

- **The token is a key.** Paste it into the app and nowhere else. The app takes a fine-grained token only: a classic one can write to every repository of yours, and is turned down. It is kept in `/var/lib/ensemble/data/settings.json`, which only the service account can read, and is never shown again. **Forget the saved token** removes it here; deleting it on GitHub is what ends it.
- **A repository of your own runs its workflows.** GitHub turns Actions on for a repository unless you turn it off. A branch or a draft that arrives can then start the repository's workflows on code the team wrote, with the secrets you gave them. The key names the workflows before you say yes, and the app does not read what they do. If one of them could do harm that way, turn Actions off in the repository's own settings on GitHub while you try the team, or use a fork.
- **It has to be yours.** A repository that is not a fork is taken only where your account administers it. One that you may write to and somebody else runs is refused: fork it, and list the fork.
- **It has to be public.** The app reads a repository the way anyone can, without signing in, so everyone can read what is pushed to it too. The work of a run on a private project leaves as a patch, or on a branch in a folder of the computer the app runs on.
- **The app opens the draft and pushes the work of runs that answer it, and does nothing more to it.** It does not reply to a comment or resolve a thread. Closing the draft and deleting its branch are done on GitHub.
- **Anyone can comment on a draft in a public repository.** What a passer-by or a bot said is shown with who said it, and is not ticked unless you tick it. Read it before you do: whatever is ticked becomes what the team is asked.
- **Nothing is forced.** If someone pushed to the draft's branch after the app read it, a new run will not start from it, and a finished one will not push: read what came back again, and answer that.
- **Mentions and issue numbers arrive as plain text.** The team's words are written so that GitHub notifies nobody and links to no issue, with an invisible character after each `@` and `#`. Copy a command from the files, not from the pull request.
- **A run that changed a workflow is not pushed.** Its work can still be saved as a patch.
- **It has not been tried against GitHub itself.** It was built and tested against a stand-in for GitHub. Your first press is the first real one, and if GitHub says no, the app shows what it said.

## A project that is not JavaScript

The server is set up with Node and nothing else, which is what a JavaScript or TypeScript project needs. A run on a folder or a repository starts by reading the project: what it is built with, the command that installs it, the command that tests it. A project in a language the server has no tools for is turned away at once, with the name of the program that is missing, and no run is made of it.

To let the team work on such a project, install that language's tools for every account on the server. In the droplet's **Recovery Console**, signed in as `root`, the ones Ubuntu itself has are one line. Take only what you need:

```
apt-get install -y python3-venv          # Python
apt-get install -y golang-go             # Go
apt-get install -y cargo                 # Rust
apt-get install -y default-jdk maven     # Java
```

Nothing has to be restarted. The check-up under **If it does not come up** then lists the languages a run can be made on. Tools you install for one account only, such as Rust through `rustup` in root's home folder, are not found: a run's commands cannot see into a home folder other than the app's own.

A compiler wants more memory than a small server may have. The cap this setup puts on the app and everything it runs ends a build that goes past it, and the run's page then shows the project's first build as failed, with what it printed.

The map of a project's code is made by the app itself, in any language, and needs nothing installed. It is kept in the app's memory while a run on the project goes: less than a megabyte for each megabyte of source, which is a few megabytes for most projects. Reading a very large project into it takes the server's one processor a while before the team begins. On the machine the app is developed on, 99 MB of source took 11 seconds.

None of these lines has been run on a server yet. The reading, the installs and the test runs were tried on the machine the app is developed on.

## If the server is too small for desks

Before a reviewer reads a developer's change, the app copies the run's project to a desk and runs the project's tests there, and a developer can run commands at its own desk. Each desk is a whole copy of the project, with what it installed, and is removed when its task is done. A small project costs nothing to speak of. A project whose installed packages run to gigabytes takes that much disk again for each task being worked on, and the time to copy it.

To run without desks, in the droplet's **Recovery Console**, signed in as `root`:

```
printf 'ENSEMBLE_DESKS=off\n' >> /etc/ensemble/env
systemctl restart ensemble
```

No change is then tried before review and developers run no commands: runs work as they did before there were desks. A run that was going when the app restarts is picked up again.

## If every job should have a plan first

One agent has each job first, and does a small one without a plan. The start form can ask for a plan first on any one run. To have one on every run that does not say otherwise, in the droplet's **Recovery Console**, signed in as `root`:

```
printf 'ENSEMBLE_TEAM=planned\n' >> /etc/ensemble/env
systemctl restart ensemble
```

The team then plans each job, and is sized to it: the harness counts the architect's design, and a small job goes to one developer, who writes the change and its tests, and a reviewer. `ENSEMBLE_TEAM=whole` puts the whole team on every job instead.

A run that was going when the app restarts is picked up again, and keeps the size it was given.

## What you tell each role

**Settings** → **Roles** keeps what you tell each role on every run, on top of what the harness tells it. Each role's is a file on the server, in `/var/lib/ensemble/data/roles/`, one a role: `developer.md`, `reviewer.md` and so on. The app reads them again as each run starts, so a file changed there counts from the next run, with no restart. Change them as the service account, so that the app can still read them:

```
runuser -u ensemble -- nano /var/lib/ensemble/data/roles/developer.md
```

A run keeps what it was given when it began. The sandbox hides that folder from every command a run executes, with the rest of the app's own folder.

## If the key cannot make embeddings

The wiki is always searched by its words. Search by meaning, which also finds a page that says the right thing in other words, needs the model service to make embeddings, and a key that is allowed chat is not always allowed those. **Settings** → **Wiki search** says which you have, and gives the service's own answer when it refused. The same embeddings put a project's code in order when a role of the team searches it, so that search goes by words as well when they cannot be had.

Two things can switch it on:

- **Another embedding model.** Type its name under **Embedding model** and press **Save and try it**. The app asks for one embedding and tells you what came back. The app starts with `embeddinggemma`.
- **A small embedding model on the server itself.** This costs nothing on the model account and is not counted toward the daily limits. It is not part of `setup.sh` and was not part of the rehearsal below, so treat it as untried on this setup. In the droplet's **Recovery Console**, signed in as `root`:

  ```
  curl -fsSL https://ollama.com/install.sh | sh
  ollama pull all-minilm
  printf 'ENSEMBLE_EMBED_HOST=http://127.0.0.1:11434\nENSEMBLE_EMBED_MODEL=all-minilm\n' >> /etc/ensemble/env
  systemctl restart ensemble
  ```

  The embedding server answers this machine only, and is never sent the model key. A run that was going when the app restarts is picked up again.

## If it does not come up

Open the droplet's **Recovery Console**, sign in as `root` with the password from step 5, and read `/var/log/ensemble-setup.log`. The last line that starts with `==` is the step it reached. If that file is not there, the script never started: the GitHub token was wrong or left as the placeholder, and the server is a plain one with its login open to the internet. Destroy the droplet and create it again.

If the app opens but says no run can start, the sandbox could not be made to work on the server, and the app is refusing to run the team's commands without it. Step `6/8` in the same log says what it tried and what bubblewrap answered. Setup tries, in order: bubblewrap as installed, Ubuntu's own permission profile for it, a plainer profile, and last, lifting Ubuntu's restriction on namespaces for the whole server. If none works it puts that restriction back.

If the app opens and something in it is still not right, its own check-up says what the server has and what it lacks. In the same console, as `root`:

```bash
runuser -u ensemble -- setpriv --no-new-privs env -i PATH=/usr/bin:/bin HOME=/var/lib/ensemble ENSEMBLE_SANDBOX=required \
  /usr/bin/node /opt/ensemble/packages/cli/dist/main.js doctor --data /var/lib/ensemble/data \
  --server "http://$(sed -n 's/^ENSEMBLE_LISTEN=//p' /etc/ensemble/env):4317"
```

It runs as the app's own account, the way the app does, and marks each thing `ok`, `note` or `FIX`: Node, git, the sandbox, the languages a run can be made on, the file the settings are kept in, whether the model service answers the key that is saved, and whether the app answers at its address. It changes nothing and prints no key. This command has not been run on a server yet: it was tried on the machine the app is developed on.

## How this setup was checked

`deploy/rehearsal/run.sh` builds an Ubuntu 24.04 system with its current updates, boots it in an emulator and runs `setup.sh` inside it as a rehearsal: everything from creating the service account on, on Ubuntu's own kernel with AppArmor and systemd. It then chooses a password and watches a demo run through the app, tries to break out of a run under exactly the service's restrictions, sets off a memory bomb and a fork bomb, and repeats with each fallback forced.

What a rehearsal cannot cover are the four steps that need the internet: the firewall, joining Tailscale, installing Node, and fetching the code. Those run for the first time on your server.

To remove everything, destroy the droplet and remove the `ensemble` machine in the Tailscale admin console.
