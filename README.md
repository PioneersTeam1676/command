
# command

this is a very very cool self-hosted team app (more of a tms) for FRC robotics teams (tho it can be customized for FTC also ig). members clock in and sign up for shifts from their phones, and mentors track hours and run events from one admin page.

## what is this for?

i built command for my team (FRC 1676, the Pioneers) to replace the old clunky ahh dashboard app we were using for attendance. it also can kinda replace signupgenius and wtv we were using for our internal merch store. theres also a parents portal so parents can see their kids schedule and signups and stuff.

you run it on your own server or wherever u want, so your roster and attendance stay with you.

### what works right now

-   clock in and out from your phone, even with no signal (it syncs when ur back online). forget to clock out and it does it for you
-   a check-in screen for the shop door or a tv with a code that changes every minute, so nobody clocks in from their couch
-   a team calendar with rsvps and google calendar sync
-   shift sign-ups (pit crew, scouting, outreach booths, wtv) with spot limits, a waitlist, and groups that get first pick. you can also share a public link that shows how many spots are left
-   hours by season. members can ask to fix their own entries, and leads get flagged when something looks off (like a 3am clock-out)
-   who was supposed to show up to something and didn't
-   push notifications + reminders, and it installs as an app on android and iphone
-   roles for members, leads, admins, and parents. parents only see their own kid, and only after the team approves them
-   a leaderboard, outreach tracking, and csv exports
-   a merch store with stock and custom names on stuff (it doesn't take payments, you just mark orders paid and delivered)
-   shared team logins (like the team's socials) stored encrypted, 2fa codes included
-   google sign-in or email + password, and admins approve new accounts
-   an optional read-only mcp server so admins can ask claude code (or some other ai tool) about team data

## self-hosting

you need docker, a domain, and https. caddy with `reverse_proxy 127.0.0.1:3000` is the easy way to get https.

```bash
git clone https://github.com/PioneersTeam1676/command.git && cd command
cp .env.example .env   # make sure to set POSTGRES_PASSWORD and APP_URL
docker compose up -d --build
docker compose logs app

```

grab the setup token from the logs and open `https://your-domain/setup`. migrations run on startup, so updating is just `git pull` and the same `up` command.

google sign-in, email, calendar sync, and shared logins are all optional and explained in `.env.example`. the google oauth redirect uri is `/auth/google/callback`.

by default it pings a registry i run once a day with your team name/number, version, and member count so i can see how many teams use it. no names or attendance. you can turn it off in settings, and the code is in `src/lib/registry/`.

## development

```bash
docker run -d --name command-dev-pg -p 54329:5432 -e POSTGRES_USER=command -e POSTGRES_PASSWORD=command -e POSTGRES_DB=command postgres:17-alpine
export DATABASE_URL=postgres://command:command@localhost:54329/command
export TEST_DATABASE_URL=$DATABASE_URL
npm i && npm run dev

```

`npm run ci` runs typecheck, lint, and tests. run it before opening a pr, and if it's something big open an issue first.

## todo
- [ ] more ais for the mcp

## license

[AGPL-3.0](https://spdx.org/licenses/AGPL-3.0.html) © Alex Radu. if you run a modified version for other people, you have to share your changes.
