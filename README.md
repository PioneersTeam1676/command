# command

a team app for FRC robotics teams. clock in, see what's coming up, sign up for stuff.

## what is this for?

i made this for my team (FRC 1676, the Pioneers) so we could stop tracking attendance and sign-ups across like five different forms and spreadsheets. every team runs its own copy on its own server, so your team's data stays with your team.

### what works right now

- clocking in and out from your phone (it works offline too, and people who forget to clock out get clocked out automatically)
- a check-in display with a rotating code you can put by the shop door
- a calendar with rsvps, plus google calendar import/sync
- shift sign-ups (pit crew, scouting, outreach booths...) with capacity, a waitlist, and groups that get first pick
- push notifications, and it installs as an app on android and iphone
- roles: member, lead, admin, and parent
- hours review, outreach tracking, a season leaderboard, a small merch shop, and csv exports
- google sign-in or email + password
- an optional read-only mcp server so admins can ask an ai (like claude code) about team data

## running it for your team

you'll need docker, a domain, and https (phones won't install the app or allow notifications without it).

```bash
git clone https://github.com/PioneersTeam1676/command.git && cd command
cp .env.example .env
docker compose up -d --build
docker compose logs app
```

grab the setup token from the logs, open `https://your-domain/setup`, and follow the steps. migrations run on their own every time it starts, so upgrading is just `git pull` and the same `docker compose up -d --build`.

> [!TIP]
> put caddy in front of it for https, it gets the certificates for you. just `reverse_proxy 127.0.0.1:3000`.

## env vars

`.env.example` explains all of them, but these are the main ones:

| var | needed? | what it's for |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | yes | the database password, change it from the example |
| `APP_URL` | yes | your public url, like `https://command.example.com` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | for google sign-in | your google oauth app (redirect uri is `/auth/google/callback`) |
| `SMTP_*` | for emails | password resets, confirmations, approval emails |
| `GOOGLE_CALENDAR_MODE` | no | `ics` to read a calendar, `api` to push events to one |
| `LEADERBOARD_ENABLED` | no | set to `false` to hide the leaderboard |

> [!NOTE]
> by default command checks in once a day with a small registry i run, so i can see how many teams use it. it only sends your team name/number, version, and member count, never names or attendance. you can turn it off in settings, and the code is all in `src/lib/registry/`.

## local development

you'll need node and a postgres database. the easiest way to get one:

```bash
docker run -d --name command-dev-pg -p 54329:5432 -e POSTGRES_USER=command -e POSTGRES_PASSWORD=command -e POSTGRES_DB=command postgres:17-alpine
```

then:

```bash
export DATABASE_URL=postgres://command:command@localhost:54329/command
export TEST_DATABASE_URL=$DATABASE_URL
npm i
npm run dev
```

and open [localhost:3000](http://localhost:3000)!

## scripts

| script | what it does |
| --- | --- |
| `npm run dev` | runs it locally on port 3000 |
| `npm run build` | builds it for production |
| `npm run db:migrate` | applies new database migrations |
| `npm run ci` | typecheck, lint, and tests all in one |
| `npm run test:e2e` | playwright browser tests (run `npm run build` first) |

## contributing

prs are welcome! make sure `npm run ci` passes before you open one. if it's something big, open an issue first so we can talk about it.

## license

[AGPL-3.0](LICENSE) © Alex Radu. you can use, change, and share it, but if you run a modified version for other people, you have to share your changes too.
