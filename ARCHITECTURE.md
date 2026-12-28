# Architecture

For whoever maintains the BART train map. It covers how the parts fit together, what runs on GitHub and Google Cloud, and what to do when something breaks. The [README](README.md) covers how to run the map and what it does for riders.

## The whole system

The app has three parts, and only the second needs a server:

1. **The map** is a set of static files in `public/`, served by GitHub Pages at https://shkun.github.io/bart-tracker/. There is no framework and no build step: what is in `public/` is what visitors get.
2. **The feed** is a small Node service on Google Cloud Run (`service/`). It gets live departures from BART and shares each answer with every visitor.
3. **The timetable job** is a GitHub Actions workflow that checks BART's timetable every Monday and republishes the map when there is a new one.

```mermaid
flowchart LR
  subgraph BART
    ETD[Live departures API]
    GTFS[Timetable zip]
  end
  subgraph Google Cloud
    SM[Secret Manager: bart-api-key] --> FEED[Cloud Run: bart-feed]
    MON[Cloud Monitoring] -->|health check every 15 min| FEED
  end
  subgraph GitHub
    JOB[Weekly timetable job] --> MAIN[main branch]
    MAIN --> PUB[Tests, then publish] --> PAGES[GitHub Pages]
  end
  ETD -->|at most every 20 s| FEED
  GTFS -->|every Monday| JOB
  PAGES -->|page, map files, timetable| B[Visitor's browser]
  FEED -->|departures| B
  MON -->|email when it fails and recovers| OWNER[Maintainer]
```

There is no database, no user accounts and no visitor tracking. Visitors' choices, such as their station, stay in their browser's `localStorage`.

### Rules to keep

- **Browsers never contact BART.** Requests to BART must not grow with the number of visitors, so everyone shares the feed's one request.
- **The BART key stays out of the repository.** It is only in Secret Manager. The feed's address in `public/config.js` is public and not a secret. The key written in `server.js` is the one BART publishes for everyone.
- **The map works without the feed.** If live data is missing, it shows trains from the timetable and says so.

## The map (`public/`)

`index.html` loads plain scripts in order. Each puts one object on `window`.

| File | What it does |
|---|---|
| `schedule.js` | Generated: stations, line shapes and timetable (`window.SCHEDULE`). Don't edit it by hand. |
| `trains.js` | Works out where every train is. It doesn't touch the page, so Node can test it. |
| `rideback.js` | Works out where you can change to your train home. It doesn't touch the page either. |
| `rideview.js` | Shows the Ride back section. |
| `leave.js` | Works out when to leave for a train, and follows that train. It doesn't touch the page either. |
| `leaveview.js` | Shows the Time to leave section, the reminder that is waiting and the message. |
| `map.js` | Draws the base map, lines, stations, labels and trains (`window.BartMap`). |
| `config.js` | The feed's address (`window.BART_FEED`). |
| `app.js` | Gets departures, runs the animation and handles the panel. |
| `data/` | Streets, water and parks (`bay.pmtiles`), hills (`dem/`) and place names (`places.js`). |
| `vendor/` | Copies of MapLibre GL JS and PMTiles. Updating one means replacing its file. |

### From BART's answer to a moving train

BART doesn't publish train GPS, only whole minutes until each train reaches each station. The rest is worked out in `trains.js`:

1. `app.js` reads the feed every 20 seconds while the page is visible or a Time to leave reminder is waiting. On `https` it reads `BART_FEED`; on `http` it reads `api/etd` from the local `server.js`.
2. `parseEtd` turns the answer into a list of departures for each station.
3. `fromBoards` joins up entries that belong to one train. It subtracts the timetable's running time from each entry, so entries for the same train give about the same start time.
4. `merge` matches these trains with the ones already on the map, so each keeps its identity and glides instead of jumping.
5. On each animation frame, `correct` adjusts a train's pace so that it reaches its next station when BART says. It jumps only when it is more than 4 minutes out.
6. `locate` turns the time into a place between two stations, and `map.js` draws it.

If the last good answer is over 3 minutes old, `timetable` places all trains from the timetable instead.

An answer can be old even when it has just arrived: after the last train, BART keeps repeating its last one. `app.js` therefore checks the time BART wrote on it (`saidAt` in `trains.js`). If that is over a minute old when the feed gets it, the answer counts from BART's time, and repeats of it are ignored. The last train then goes off the map 3 to 4 minutes after BART's last update. The check compares BART's time with the visitor's clock, so a device whose clock is more than about 2 minutes fast shows the timetable.

The Oakland Airport connector always uses the timetable, because BART has no live data for it.

### Drawing

MapLibre draws streets, water and hills. BART's lines, stations and trains go on one canvas (`#live`) above it. Lines and labels are drawn once to a hidden canvas and redrawn only when the map moves, so each frame only copies them and adds the trains.

Coordinates in `schedule.js` are metres from a point in the middle of the Bay. The constants for this are in both `tools/build_schedule.py` (`LAT0`, `LON0`, `R`) and the top of `map.js`, and they must match.

### Ride back

BART's whole minutes make every arrival a window with an earliest and a latest time. `rideback.js` narrows the windows as new answers come in. A change is "safe" if it works even when the train out is as late, and the train home as early, as the windows allow. It needs 1 minute, or 2 where the directions aren't known to share a platform. The stations that share one are listed in `SHARED`; that list comes from Wikipedia and nycsubway.org, not from BART.

### Time to leave

A rider picks a station, a destination and a walking time, and gets a reminder for the next train they can catch. They can also choose a later train. Either way the reminder follows its train as BART's times change.

- **When:** `leave.js` takes the earliest time the train can arrive (from the windows in `rideback.js`), less the walk, less 1 minute. As BART rounds to whole minutes, that leaves 1 to 2 minutes to spare.
- **Which train:** `rideback.js` numbers the trains it follows. After a reload the numbers start again, so the reminder takes the train on the same route that is due within 5 minutes of the time it had.
- **Moving on:** a reminder for the next train (`next`) changes trains in `advance`, until the rider has been told to leave: when its train is gone or can't be caught any more, or when a sooner train becomes late enough to catch. The card says why. A train the rider chose is never swapped.
- **If it is too late:** when the train can't be caught and there is no other to move to, or the rider chose it, the message says so instead of "Leave now".
- **If the train disappears:** once BART has left it out for a minute, it counts as gone. If the reminder can't move on, the rider is told that it may be canceled. In the last minute before it is due, a missing train is taken to have arrived.
- **If live data stops:** the reminder keeps its last known time, and the message says so. This includes BART repeating an old answer, which `app.js` doesn't pass on.
- **How the message arrives:** on the page, and also as a browser notification where that is allowed. The page has to be open. While a reminder is waiting, a page in the background keeps reading the feed every 20 seconds, though browsers may slow that down to about once a minute.

Nothing is sent to the server. Reaching a closed phone needs web push, which isn't built; see [Known gaps](#known-gaps).

### How it works, the riders' guide

The "?" button opens a `<dialog>` whose text is written in `index.html`; `app.js` only opens and closes it. Update the text when what riders see changes, including the "Safe" and "Tight" rules, the 20 seconds between updates and what is saved on the device. Button names in `<b class="ui">` must match the real ones, and a screen test checks that. Nothing checks the rest.

### Saved in the browser

`station`, `tab`, `hiddenLines`, `linesFolded`, `stopFolded`, `departuresTo`, `wayHome`, `wayHomes`, `leave` (destination and walking time for each station) and `reminder` (removed once the train has gone or the rider cancels). Location is used in the page to find the nearest station and is not sent or saved. The chosen station is saved.

## The local server (`server.js`)

For development only; the public site doesn't use it. It serves `public/` and answers `api/etd` in the same shape as the feed, asking BART at most every 15 seconds.

## The feed on Google Cloud

### What it does

`service/index.js` has no dependencies and answers two addresses. `GET /etd` is for the map and gives `{ ageMs, root }`: `root` is BART's answer unchanged and `ageMs` is how old it is. `GET /health` is for the alert, described below.

- It asks BART only when a visitor or the health check asks, and at most once every 20 seconds. Failed tries count, so an outage at BART doesn't cause more requests.
- If BART fails, it keeps giving the last answer for up to 3 minutes, then answers 503 and the map uses the timetable.
- The last answer is only in memory. A new instance starts empty and asks BART again.
- Browsers let only pages from the site in `ALLOW_ORIGIN` read it. That isn't access control: the feed is public, and anyone can open its address directly.

### What is set up

`service/deploy.sh` creates everything, in the project whose ID you give it:

| What | Name | Details |
|---|---|---|
| Cloud Run service | `bart-feed` | Region `us-west1`, open to the public, 0 to 1 instances, 1 CPU, 256 MiB, up to 500 requests at once, 30-second timeout |
| Secret | `bart-api-key` | In Secret Manager. The service gets the latest version as `BART_API_KEY`. |
| Account that runs the feed | `bart-feed-run` | A service account that can read that one secret and has no other role from the script |
| Account that builds the feed | `bart-feed-build` | A service account with the `run.builder` role on the project |
| Container images | `cloud-run-source-deploy` | An Artifact Registry repository that Google creates when it builds from source |
| Uptime check | `BART feed` | In Cloud Monitoring. Opens `/health` every 15 minutes from Oregon, Iowa and Virginia. |
| Alert | `BART feed is failing` | Emails when the check fails twice in a row, and again when it recovers |
| Email address for alerts | `BART feed alerts` | A notification channel. The address is only in Google Cloud, because this repository is public. |
| APIs turned on | | Cloud Run, Cloud Build, Artifact Registry, Secret Manager, Cloud Monitoring, IAM |

There is no Dockerfile. Google Cloud's buildpacks build the container, with the Node version from `service/package.json`.

**Keep it at one instance.** The 20-second limit is kept in memory, so two instances would ask BART twice as often. The limit also caps the cost. Google may briefly run a second instance during a deploy or a traffic spike, which does no harm.

### The alert

`/health` shares the feed's one request to BART. It answers 200 when live departures are coming in, or when BART is closed. Otherwise it answers 503, and `state` says why: BART can't be reached, refuses the key, sends something that can't be read, or, when trains should be running, lists none or hasn't updated its times for 10 minutes.

After the last train BART keeps repeating its last answer, with the old time on it. On December 28, 2026 it still listed a 2:02 AM train at 2:30 AM. `/etd` passes that on as it is, and the map works out that it is old (see "From BART's answer to a moving train").

BART doesn't say whether it is closed, so `trainsExpected` in `service/index.js` has the hours: from 5:30 AM on weekdays, 6:30 on Saturdays and 8:30 on Sundays and holidays, to midnight. That is an hour after the first trains, for slack. If BART changes its hours or the holidays with Sunday service, change it there. On a weekday with Sunday service that it doesn't know, you may get a false email in the early morning.

An email goes out once two of the three places have failed for 15 minutes, which takes two rounds of checks. With Google's own delays, that is about 20 to 40 minutes after the feed fails.

### What this file can't confirm

This section was written on December 28, 2026 from the deploy script and from the feed's public address, which was answering with live departures. Nobody checked the Google Cloud console for it. Check there for:

- the project's ID, owners and billing account (the ID is left out here because this repository is public)
- whether settings were changed by hand after the script ran
- whether there is a budget alert; the script doesn't set one up
- whether the uptime check and alert exist: they were added to the script later, and appear once someone has run it again
- what it costs, and how many old container images are stored

### Change or repair it

**Merging a change to `service/` doesn't deploy it.** Someone with access to the project has to open [Cloud Shell](https://shell.cloud.google.com), get the latest `main` and run:

    bash service/deploy.sh PROJECT_ID

The script is safe to run again. Other things you may need:

- **Change where alerts go:** add `--new-email`.
- **Pause alerts:** in the Cloud console, open Monitoring, then Alerting, and turn off "BART feed is failing". Running the script again doesn't turn it back on.
- **Change the check or the alert itself:** the script only creates them if they are missing. Delete the old one in the console, then run the script.
- **Replace the BART key:** add `--new-key`. The old version stays enabled in Secret Manager until you disable it there.
- **Go back to an earlier version:** check out the last good commit and run the script again.
- **Read the log:** `gcloud run services logs read bart-feed --region=us-west1 --project=PROJECT_ID`
- **Move the map to another address:** run the script with `SITE=https://new.address` in front, or browsers will refuse the feed. The timetable job also has the github.io address in its "Publish the map" step.

## GitHub Actions (`.github/workflows/`)

| Workflow | When it runs | What it does |
|---|---|---|
| `tests.yml`, "Tests" | On every pull request, and before publishing | Runs all three test suites |
| `pages.yml`, "Publish the map" | When `public/` or the workflow itself changes on `main`, or by hand | Runs the tests, then publishes `public/` to GitHub Pages |
| `timetable.yml`, "Check BART's timetable" | Mondays at 9:23 AM Pacific, or by hand | Updates the timetable |

None of them needs a secret that you have to set up; they use the token GitHub gives each run. In Settings, under Pages, Source must be "GitHub Actions".

A failed test stops publishing. It doesn't stop a merge, because `main` has no branch protection. If you add protection, let the timetable job keep pushing to `main`, or it can't save its result.

### The weekly timetable job

1. **Download** BART's timetable from https://www.bart.gov/dev/schedules/google_transit.zip.
2. **Compare** it with `public/schedule.js`, using `tools/update_timetable.py`. If it is new and passes the checks below, it is added to the current one. The current one ends the day before the new one starts, so the map changes over on the right day by itself.
3. **Test** the map with the new timetable, using the same tests as a pull request. This step is skipped when nothing is new.
4. **Save** the date in `timetable-last-checked.txt`, and the timetable if it passed, as a commit to `main` by `github-actions[bot]`. The weekly commit also keeps the job alive: GitHub turns off scheduled jobs in public repositories after 60 days without activity.
5. **Publish** if the live `schedule.js` differs from the one on `main`. Commits made by a workflow's own token don't start other workflows, so the job starts "Publish the map" itself and waits for it. This also repairs a publish that failed the week before.
6. **Report** a failure at any step in an issue called "BART timetable update needs a look", assigned to the repository's owner. If that issue is already open, it adds a comment.

The script refuses a timetable, and the map keeps the one it has, if:

- a station or line was added or removed, or a line's stations changed
- a station moved more than 300 metres
- a train leaves its line or goes back in time
- the time between two stations is under 30 seconds or over 30 minutes, or changed by more than 2 minutes and more than half
- a line has less than half or more than twice its usual trips for a weekday
- it ends before the current one, or some day would have no trains

It also reports a problem if the current timetable has ended and BART hasn't posted another. Until there is one, the map keeps using the usual pattern for each weekday.

The job keeps the line shapes it already has. If BART changes a route's shape without changing its stations, run `tools/build_schedule.py` to pick that up.

## Tests

| Command | What it covers |
|---|---|
| `npm test` | Train positions, Ride back, Time to leave, the feed and its deploy script, with a stand-in for Google Cloud |
| `npm run test:timetable` | The timetable update and its checks |
| `npm run test:screen` | The page in real browsers, with recorded departures from `tools/screen/departures.json` |

No test contacts BART. On GitHub the screen tests also run in Safari's engine.

## When something breaks

| What you see | Where to look |
|---|---|
| An email says "BART feed is failing" | Open the feed's address with `/health` in place of `/etd`. `state` gives the reason. Then do the same as for the next line. |
| The panel says "Live data is unavailable" | Open the address in `public/config.js`. A 503 means BART isn't answering or refuses the key: read the feed's log. No answer at all means a problem with Cloud Run or its billing. If departures do show, look at `time` near the start: if it is minutes old, BART has stopped updating. Otherwise look in the browser's console, where a refused origin appears. |
| An issue called "BART timetable update needs a look" | It gives the reason and links to the run. The live map is still on its old timetable. After fixing the cause, run the job by hand from the Actions tab. |
| A merged change isn't on the site | Look at "Publish the map" in the Actions tab. Browsers may also keep old files for about 10 minutes. |
| A change broke the live map | Revert it with a pull request. Merging that publishes the earlier version. |
| A published timetable is wrong | Revert the bot's commit, and turn off "Check BART's timetable" in the Actions tab until BART corrects its file, or the next run will add it again. |

## Adding a station or line

The timetable job refuses these on purpose, because the map has to change too:

1. Run `python3 tools/build_schedule.py google_transit.zip`. This starts afresh from BART's file and drops the timetable the map has now, so publish it when the new one starts.
2. In `map.js`, update `ORDER`, the side-by-side order of lines that share track. `SHORT` has short station names, and `FIRST` the labels that win when space is short.
3. In `app.js`, update `ENDS`, where each line's trains are headed. The guide in `index.html` uses the Yellow line and its ends as its example.
4. In `rideback.js`, add the station to `SHARED` if both directions use one platform.
5. For a new line, also add its color and name: `COLORS` and `EDGES` in `map.js`, `NAMES` in `app.js`, `COLORS`, `CANON` and the list of lines in `build_schedule.py`, `COLORS` in `update_timetable.py`, and the colors in `style.css`.
6. Run all the tests and look at the map before merging.

## Known gaps

- Time to leave reaches riders only while the map is open. For a closed phone it needs web push: a service worker, a key pair, and a feed that stores the phone's push address with the reminder and wakes itself up to check it. An iPhone also needs the map on its Home Screen.
- The scripts that made `bay.pmtiles`, `dem/` and `places.js` are not in this repository. Updating streets, hills or place names means building those files again from Overture Maps and Terrain Tiles.
- The `start-this-ride` branch keeps an earlier Ride back that could follow a trip as you took it. It is kept on purpose, so don't delete it.
