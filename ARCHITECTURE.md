# Architecture

For whoever maintains the BART train map. It covers how the parts fit together, what runs on GitHub and Google Cloud, and what to do when something breaks. The [README](README.md) covers how to run the map and what it does for riders.

## The whole system

The app has three parts, and only the second needs a server:

1. **The map** is a set of static files in `public/`, served by GitHub Pages at https://shkun.github.io/bart-tracker/. There is no framework and no build step. What is in `public/` is what visitors get, except that publishing adds a version to `index.html` and `sw.js` ([Without a signal](#without-a-signal)).
2. **The feed** is a small Node service on Google Cloud Run (`service/`). It gets live departures from BART and shares each answer with every visitor.
3. **The timetable job** is a GitHub Actions workflow that checks BART's timetable every Monday, and republishes the map and updates the feed when there is a new one.

```mermaid
flowchart LR
  subgraph BART
    ETD[Live departures API]
    GTFS[Timetable zip]
  end
  subgraph Google Cloud
    SM[Secret Manager: bart-api-key] --> FEED[Cloud Run: bart-feed]
    MON[Cloud Monitoring] -->|health check every 15 min| FEED
    TASKS[Cloud Tasks: bart-reminders] <-->|waiting reminders| FEED
  end
  subgraph GitHub
    JOB[Weekly timetable job] --> MAIN[main branch]
    MAIN --> PUB[Tests, then publish] --> PAGES[GitHub Pages]
    MAIN --> UPD[Tests, then update the feed]
  end
  UPD --> FEED
  ETD -->|at most every 20 s| FEED
  GTFS -->|every Monday| JOB
  PAGES -->|page, map files, timetable| B[Visitor's browser]
  FEED -->|departures| B
  FEED -->|reminder's message| PUSH[Push service of Apple, Google, Mozilla or Microsoft] --> B
  MON -->|email when it fails and recovers| OWNER[Maintainer]
```

There is no database, no user accounts and no visitor tracking. Visitors' choices, such as their station, stay in their browser's `localStorage`. The one exception is a waiting reminder (Time to leave or Ride back), which the feed holds until it is over.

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
| `getoff.js` | Works out when to tell a rider to get off, and follows both trains. It doesn't touch the page either. |
| `getoffview.js` | Shows the Ride back reminder that is waiting and its message. |
| `leave.js` | Works out when to leave for a train, and follows that train. It doesn't touch the page either. |
| `leaveview.js` | Shows the Time to leave section, the reminder that is waiting and its message. |
| `messages.js` | Shows a reminder's message on the page, and as a notification from the page where the feed doesn't send it. |
| `pushes.js` | Asks the feed to send the message to this device when the map is closed. |
| `sw.js` | A service worker. Shows a message from the feed, with the map open or closed, and keeps the published map's files on the device. |
| `offline.js` | Starts `sw.js` on the published map, and opens a new version once it has arrived. |
| `map.js` | Draws the base map, lines, stations, labels and trains (`window.BartMap`). |
| `config.js` | The feed's address (`window.BART_FEED`). |
| `app.js` | Gets departures, runs the animation and handles the panel. |
| `data/` | Streets, water and parks (`bay.pmtiles`), hills (`dem/`) and place names (`places.js`). |
| `vendor/` | Copies of MapLibre GL JS and PMTiles. Updating one means replacing its file. |

### From BART's answer to a moving train

BART doesn't publish train GPS, only whole minutes until each train reaches each station. The rest is worked out in `trains.js`:

1. `app.js` reads the feed every 20 seconds while the page is visible or a reminder is waiting. On `https` it reads `BART_FEED`; on `http` it reads `api/etd` from the local `server.js`.
2. `parseEtd` turns the answer into a list of departures for each station.
3. `fromBoards` joins up entries that belong to one train. It subtracts the timetable's running time from each entry, so entries for the same train give about the same start time.
4. `merge` matches these trains with the ones already on the map, so each keeps its identity and glides instead of jumping.
5. On each animation frame, `correct` adjusts a train's pace so that it reaches its next station when BART says. It jumps only when it is more than 4 minutes out.
6. `locate` turns the time into a place between two stations, and `map.js` draws it.

If the last good answer is over 3 minutes old, `timetable` places all trains from the timetable instead. The station card then shows a yellow note (`#stale`), because the status line can be out of view on a phone. There is no note when no trains are running.

An answer can be old even when it has just arrived: after the last train, BART keeps repeating its last one. `app.js` therefore checks the time BART wrote on it (`saidAt` in `trains.js`). If that is over a minute old when the feed gets it, the answer counts from BART's time, and repeats of it are ignored. The last train then goes off the map 3 to 4 minutes after BART's last update. The check compares BART's time with the visitor's clock, so a device whose clock is more than about 2 minutes fast shows the timetable.

The Oakland Airport connector always uses the timetable, because BART has no live data for it.

### Drawing

Trains are drawn only as often as they move: `pause` in `map.js` is the time the fastest train needs for a quarter of a pixel, up to a quarter of a second. With the whole system in view that is 4 times a second, and close up on every frame. A change of the lines or a tap is drawn at once.

MapLibre draws streets, water and hills. BART's lines, stations and trains go on one canvas (`#live`) above it. Lines and labels are drawn once to a hidden canvas and redrawn only when the map moves, so each frame only copies them and adds the trains.

While the map moves, `app.js` draws in MapLibre's `render` event (`onMoved` in `map.js`), right after the streets, and skips its own animation frame (`waits`). Drawing in the animation frame alone left the lines one step behind the streets, because it runs before MapLibre moves the map. A screen test drags the map and checks that both move together.

`labels()` in `map.js` gives each station name the best free place beside its station, off the tracks where it can. To stop names jumping from side to side while the map moves, it counts the exact length of track under each place, which changes smoothly, and a name keeps its place unless another is better by more than `STAY`. A name still moves to stay clear of the edge of the screen, straight to the side with room. A screen test counts these moves.

MapLibre asks for each piece of streets or hills only once. If that request failed, the piece stayed empty until the page was reloaded, and if the first one failed there were no streets at all. So `untilItComes` in `map.js` asks for them: a request that fails, or gets nowhere for 15 seconds (longer with each try), is made again after 1 to 30 seconds, and at once when the browser says that it is back online. It stops when MapLibre no longer needs the piece.

Coordinates in `schedule.js` are metres from a point in the middle of the Bay. The constants for this are in both `tools/build_schedule.py` (`LAT0`, `LON0`, `R`) and the top of `map.js`, and they must match.

### Without a signal

The published map opens underground, with trains from the timetable. `tools/stamp.js` makes the copy that is published. It works out a version from the files, adds it to `index.html` and to the address of each script, and gives `sw.js` the list of files with their SHA-256.

- **Saving:** `sw.js` saves all the files (1.5 MB) as one set, or nothing. Each file is checked, because GitHub Pages can still give out old ones for some minutes after a publish. Files that didn't change are taken from the set before.
- **Opening:** the page comes from the device, so it opens at once. A page asks for its scripts with its own version, so it never gets a mix of two.
- **A new version:** the browser finds it when the map opens, or when it comes back into view after an hour. It is shown the next time the map comes into view or is opened again. **So after a merge, the first look can still show the old map. Leave it, come back, and the new one is there.**
- **Streets and hills** (20 MB) aren't saved as a whole, only the parts that were looked at, from the second visit on.
- **If it goes wrong:** open "Publish the map" in the Actions tab, press Run workflow and turn off "Keep the map on people's devices". That publishes `public/` without the version. Browsers then delete what they kept and use the site as before. The next ordinary publish turns it on again, so fix the cause first.
- **On your computer** nothing is kept, so you always see your changes. To try the published kind, run `node tools/stamp.js public /tmp/site` and `MAP_DIR=/tmp/site node server.js`.

### Fingers on the panel

Only the map and the text inside the cards may move under a finger, never the page. MapLibre looks after the map. For the rest, `touch-action` in `style.css` stops a pinch from enlarging the page, and `app.js` puts `fits` on the panel when it has nothing to scroll, so that a swipe there doesn't pull the whole page along on an iPhone. A new part that scrolls needs `touch-action: pan-y` of its own.

On a phone the panel takes up to 46% of the screen (`HALF` in `app.js`, `max-height` in `style.css` and `room` in `map.js` must match). Its bar (`#pull`) is always there and moves it one step at a time (`step` in `app.js`): both sections folded, the station open, and `tall`, which shows everything, up to nearly the whole screen. Where everything already fits, a step up opens the list of trains. With a train's card open, a step down closes it. Tapping the map makes a tall panel small again. The folds are saved, being tall isn't.

### Credits

OpenStreetMap has to be credited on the map. Its [guidelines](https://osmfoundation.org/wiki/Attribution) allow the credits to fold away after 5 seconds or once someone moves the map, if they can still be found. Small screens do that, into the "i" button. Large ones always show them.

### Ride back

BART's whole minutes make every arrival a window with an earliest and a latest time. `rideback.js` narrows the windows as new answers come in. A change is "safe" if it works even when the train out is as late, and the train home as early, as the windows allow. It needs 1 minute, or 2 where the directions aren't known to share a platform. The stations that share one are listed in `SHARED`; that list comes from Wikipedia and nycsubway.org, not from BART.

### The Ride back reminder

"Remind me" in Ride back saves the train back, the train home and where to change. `getoff.js` then follows both trains, as Time to leave does with one.

- **When:** as the train nears the stop before, from the earliest time it can get there, and at least 2 minutes before you get off, because some stops are only a minute apart. It is never before the train can be at the station where the rider boards. So for a ride of one stop it comes while boarding.
- **Which train the rider is on:** nobody knows. The reminder assumes the one they picked.
- **Change of plan:** it moves to a nearer station, never a farther one, if the change no longer works on average, or if a "Safe" change stops being safe for 45 seconds. The train must still be at least a minute from the new station. If there is no such station, the plan stays, and the message says that the train home may leave first and when the next one comes.
- **At most two messages:** a change of plan is told at once, and then "Get off at" one stop before. If the two would be less than 90 seconds apart, they are one. A second change isn't told separately, but the last message always has the right station. Nothing changes after that message.
- **If the train home is gone:** once BART has left it out for a minute, or it has passed the station first, the reminder takes the next one in the same direction. That isn't a message of its own, since the rider gets off at the same place.
- **If the train back is gone:** before it can have been boarded, the rider is told that it may be canceled, and that is the last message. After that, the reminder goes on with the last times and says so.
- **When it ends:** when the train home has left the station where the rider changes.
- **With Time to leave:** each has its own reminder, box and notification. Setting this one ends a Time to leave reminder for the same station that has already said to leave.

### Time to leave

A rider picks a station, a destination and a walking time, and gets a reminder for the next train they can catch. They can also choose a later train. Either way the reminder follows its train as BART's times change.

- **When:** `leave.js` takes the earliest time the train can arrive (from the windows in `rideback.js`), less the walk, less 1 minute. As BART rounds to whole minutes, that leaves 1 to 2 minutes to spare.
- **"You'd miss it":** the latest train that is out of reach even when leaving now (`can` is `no`) is shown without a button. Earlier ones are left out.
- **Which train:** `rideback.js` numbers the trains it follows. After a reload the numbers start again, so the reminder takes the train on the same route that is due within 5 minutes of the time it had.
- **Moving on:** a reminder for the next train (`next`) changes trains in `advance`, until the rider has been told to leave: when its train is gone or can't be caught any more, or when a sooner train becomes late enough to catch. The card says why. A train the rider chose is never swapped.
- **If it is too late:** when the train can't be caught and there is no other to move to, or the rider chose it, the message says so instead of "Leave now".
- **If the train disappears:** once BART has left it out for a minute, it counts as gone. If the reminder can't move on, the rider is told that it may be canceled. In the last minute before it is due, a missing train is taken to have arrived.
- **If live data stops:** the reminder keeps its last known time, and the message says so. This includes BART repeating an old answer, which `app.js` doesn't pass on.
- **At most two messages:** the first is "Leave now". Once the rider can't catch that train by leaving now (at least a minute later), the second gives the next train, unless BART lists none or they pressed "I've left". If the train is canceled in between, the second message says that instead.
- **When it ends:** the reminder goes away when its train has left the station. It never moves to a later train after "Leave now".
- **How the message arrives:** on the page while it is open, and from the feed as a notification where the browser allows it (see [Messages to a closed phone](#messages-to-a-closed-phone)). Without the feed's message, the open page shows a notification itself if it may. While a reminder is waiting, a page in the background keeps reading the feed every 20 seconds, though browsers may slow that down to about once a minute.

### How it works, the riders' guide

The "?" button opens a `<dialog>` whose text is written in `index.html`; `app.js` only opens and closes it. Update the text when what riders see changes, including the "Safe" and "Tight" rules, the 20 seconds between updates and what is saved on the device. Button names in `<b class="ui">` must match the real ones, and a screen test checks that. Nothing checks the rest.

### Saved in the browser

`station`, `tab`, `hiddenLines`, `linesFolded`, `stopFolded`, `departuresTo`, `wayHome`, `wayHomes`, `leave` (destination and walking time for each station) and `reminder` and `pushed` (the reminder, and the number the feed gave it; removed once the train has gone or the rider cancels). Location is used in the page to find the nearest station and is not sent or saved. The chosen station is saved. `rideReminder` and `ridePushed` are the same as `reminder` and `pushed`, for Ride back.

## The local server (`server.js`)

For development only; the public site doesn't use it. It serves `public/` and answers `api/etd` in the same shape as the feed, asking BART at most every 15 seconds. It also sends the reminders' messages, with a key it makes at each start and with the reminders kept in memory, so they are lost when it stops.

## The feed on Google Cloud

### What it does

`service/index.js` has no dependencies. Two of its addresses are about departures; the rest are for [messages](#messages-to-a-closed-phone). `GET /etd` is for the map and gives `{ ageMs, root }`: `root` is BART's answer unchanged and `ageMs` is how old it is. `GET /health` is for the alert, described below.

- It asks BART only when a visitor, a waiting reminder or the health check needs it, and at most once every 20 seconds. Failed tries count, so an outage at BART doesn't cause more requests.
- If BART fails, it keeps giving the last answer for up to 3 minutes, then answers 503 and the map uses the timetable.
- The last answer is only in memory. A new instance starts empty and asks BART again.
- Browsers let only pages from the site in `ALLOW_ORIGIN` read it. That isn't access control: the feed is public, and anyone can open its address directly.

### What is set up

`service/deploy.sh` creates everything, in the project whose ID you give it:

| What | Name | Details |
|---|---|---|
| Cloud Run service | `bart-feed` | Region `us-west1`, open to the public, 0 to 1 instances, 1 CPU, 256 MiB, up to 500 requests at once, 30-second timeout |
| Secret | `bart-api-key` | In Secret Manager. The service gets the latest version as `BART_API_KEY`. |
| Secret | `bart-push-key` | The key that signs the reminders' messages. The script makes it once. With another key, reminders that are waiting are lost, and each phone signs up again with its next reminder. |
| Task queue | `bart-reminders` | In Cloud Tasks, `us-west1`. Holds the reminders that are waiting. |
| Account that runs the feed | `bart-feed-run` | A service account that can read those two secrets and add, list and delete tasks in that queue. It has no other role from the script. |
| Account GitHub uses | `bart-feed-deploy` | Made by `service/setup-github.sh`. It can update Cloud Run code (`run.sourceDeveloper`, `serviceUsageConsumer`) and hand work to the other two accounts. It can't read the secrets or change permissions. |
| Trust in GitHub | Pool `github`, provider `bart-tracker` | Workload identity federation, also from `setup-github.sh`. It lets in only runs of `feed.yml` on the `main` branch of this repository. There is no key. |
| Budget alert | `BART feed` | From `setup-github.sh`. Emails the billing administrators at half and all of the monthly amount you chose. It doesn't stop anything. |
| Account that builds the feed | `bart-feed-build` | A service account with the `run.builder` role on the project |
| Container images | `cloud-run-source-deploy` | An Artifact Registry repository that Google creates when it builds from source |
| Uptime check | `BART feed` | In Cloud Monitoring. Opens `/health` every 15 minutes from Oregon, Iowa and Virginia. |
| Alert | `BART feed is failing` | Emails when the check fails twice in a row, and again when it recovers |
| Email address for alerts | `BART feed alerts` | A notification channel. The address is only in Google Cloud, because this repository is public. |
| APIs turned on | | Cloud Run, Cloud Build, Artifact Registry, Secret Manager, Cloud Tasks, Cloud Monitoring, IAM |

There is no Dockerfile. Google Cloud's buildpacks build the container, with the Node version from `service/package.json`.

**Keep it at one instance.** The 20-second limit is kept in memory, so two instances would ask BART twice as often. The limit also caps the cost. Google may briefly run a second instance during a deploy or a traffic spike, which does no harm.

### Messages to a closed phone

There is still no database. A waiting reminder is one task in Cloud Tasks, which holds the phone's push address (an anonymous one made by its browser), the trip, when it was made and, for Time to leave, the walking time. `service/reminders.js` handles it:

1. The page gets the public key from `GET /push-key`, signs up with the browser's push service, and sends the reminder to `POST /reminders`. It gets back a number that only it knows.
2. The feed schedules a task that calls `POST /remind` halfway to the time to leave, 5 minutes later at most. For Ride back it is every minute, or every 5 minutes while boarding is over 10 minutes away. This also wakes the feed if it is asleep.
3. Each time, the feed looks at the shared departures and applies the map's own rules (`leave.js` or `getoff.js`). It then sends a message, or schedules the next look.
4. After the last message, when the train has left, or when the page asks for `DELETE /reminders/NUMBER`, nothing is scheduled any more and nothing is left.

- **BART requests don't grow with reminders.** They use the same answer as the map, at most one every 20 seconds.
- **Tasks are signed,** so `/remind` ignores anything the feed didn't schedule itself.
- **Messages only go to the push services in `push.js`,** so nobody can use the feed to send requests elsewhere. The words come from the feed, not from the request.
- **Limits:** a phone has one reminder of each kind, and a new one takes the place of the old one. New ones are limited to 10 a minute from one phone, 30 from one network address and 120 from everyone, with 1,000 waiting at once, and trains up to 4 hours ahead. Someone over a limit is told to keep the page open. The counts are only in memory. After a restart the waiting ones are counted again as their tasks come by, within about 5 minutes. A network address is kept for these counts only, and dropped with the next new reminder after a minute.
- **They don't stop everything:** someone with many network addresses can still use up the shared limits. The cap on what is waiting keeps the cost low then.
- **`push.js` follows RFC 8291 and 8292** without a package. The example in RFC 8291 is one of the tests.
- **The feed has its own copy of the timetable,** made by the deploy script from `public/`. It is used only for running times between stations. The timetable job updates the feed when there is a new one.
- **Cost:** Cloud Tasks gives 1 million operations a month free (checked December 2026). A reminder uses a few dozen at most, and canceling one also counts one for each reminder that is waiting.

If the feed was deployed without the key or the queue, `/push-key` answers 404 and the map tells riders to keep the page open.

### The alert

`/health` shares the feed's one request to BART. It answers 200 when live departures are coming in, or when BART is closed, and reminders work. Otherwise it answers 503, and `state` says why: BART can't be reached, refuses the key, sends something that can't be read, or, when trains should be running, lists none or hasn't updated its times for 10 minutes.

For reminders it looks at the task queue, every 5 minutes at most: whether the feed can use it, whether it is running, and whether a reminder has been waiting for over 10 minutes. It also fails when 3 messages or reminders in a row went wrong, for an hour or until one works. A phone that no longer takes messages doesn't count. If the feed was set up without reminders, they aren't checked.

`version` in the answer is worked out from the feed's files (`service/pack.sh`). `bash service/is-current.sh` compares it with your copy.

After the last train BART keeps repeating its last answer, with the old time on it. On December 28, 2026 it still listed a 2:02 AM train at 2:30 AM. `/etd` passes that on as it is, and the map works out that it is old (see "From BART's answer to a moving train").

BART doesn't say whether it is closed, so `trainsExpected` in `service/index.js` has the hours: from 5:30 AM on weekdays, 6:30 on Saturdays and 8:30 on Sundays and holidays, to midnight. That is an hour after the first trains, for slack. If BART changes its hours or the holidays with Sunday service, change it there. On a weekday with Sunday service that it doesn't know, you may get a false email in the early morning.

An email goes out once two of the three places have failed for 15 minutes, which takes two rounds of checks. With Google's own delays, that is about 20 to 40 minutes after the feed fails.

### What this file can't confirm

This section was written on December 28, 2026 from the deploy script and from the feed's public address, which was answering with live departures. Nobody checked the Google Cloud console for it. Check there for:

- the project's ID, owners and billing account (the ID is left out here because this repository is public)
- whether settings were changed by hand after the script ran
- whether there is a budget alert; `service/setup-github.sh` offers to make one
- whether the uptime check and alert exist: they were added to the script later, and appear once someone has run it again
- what it costs, and how many old container images are stored

### Change or repair it

**After a merge GitHub updates the feed by itself,** once `service/setup-github.sh` has been run. "Update the feed" in the Actions tab shows how it went, and can be started by hand. It changes only the code. Keys, accounts and alerts need the whole script: open [Cloud Shell](https://shell.cloud.google.com), get the latest `main` and run

    bash service/deploy.sh PROJECT_ID

To let GitHub do it, run this once in the same place, and add the two values it prints as repository secrets:

    bash service/setup-github.sh PROJECT_ID

The script is safe to run again. Other things you may need:

- **Change where alerts go:** add `--new-email`.
- **Pause alerts:** in the Cloud console, open Monitoring, then Alerting, and turn off "BART feed is failing". Running the script again doesn't turn it back on.
- **Change the check or the alert itself:** the script only creates them if they are missing. Delete the old one in the console, then run the script.
- **Replace the BART key:** add `--new-key`. The old version stays enabled in Secret Manager until you disable it there.
- **Go back to an earlier version:** revert the change with a pull request. In a hurry, pick the revision before it in Cloud Run in the console, under Revisions, Manage traffic. After that, new versions get no visitors until you send traffic to the latest one again.
- **Stop GitHub from updating the feed:** delete the provider `bart-tracker` under IAM, Workload Identity Federation.
- **Read the log:** `gcloud run services logs read bart-feed --region=us-west1 --project=PROJECT_ID`
- **Move the map to another address:** run the script with `SITE=https://new.address` in front, or browsers will refuse the feed. The timetable job also has the github.io address in its "Publish the map" step.

## GitHub Actions (`.github/workflows/`)

| Workflow | When it runs | What it does |
|---|---|---|
| `tests.yml`, "Tests" | On every pull request, and before publishing the map | Runs all three test suites |
| `pages.yml`, "Publish the map" | When `public/` or the workflow itself changes on `main`, or by hand | Runs the tests, then publishes `public/` to GitHub Pages |
| `feed.yml`, "Update the feed" | When `service/` or a rule or timetable file the feed uses changes on `main`, or by hand | Compares versions, runs `npm test`, then updates the feed on Cloud Run |
| `timetable.yml`, "Check BART's timetable" | Mondays at 9:23 AM Pacific, or by hand | Updates the timetable |

`feed.yml` needs the repository secrets `GCP_PROJECT_ID` and `GCP_PROJECT_NUMBER`. They aren't keys, but this repository's logs are public. Without them it gives a warning and does nothing. The others use only the token GitHub gives each run. In Settings, under Pages, Source must be "GitHub Actions".

A failed test stops publishing. It stops a merge only if `main` has a rule for that: in Settings, Rules, Rulesets, a branch ruleset for the default branch with "Require status checks to pass" and the check `tests`. Don't add "Require a pull request before merging", or the timetable job can't save its result. The job pushes straight to `main`, and marks its commit as tested first (the status `tests`), by way of a branch called `timetable-check` that it deletes again.

### The weekly timetable job

1. **Download** BART's timetable from https://www.bart.gov/dev/schedules/google_transit.zip.
2. **Compare** it with `public/schedule.js`, using `tools/update_timetable.py`. If it is new and passes the checks below, it is added to the current one. The current one ends the day before the new one starts, so the map changes over on the right day by itself.
3. **Test** the map with the new timetable, using the same tests as a pull request. This step is skipped when nothing is new.
4. **Save** the date in `timetable-last-checked.txt`, and the timetable if it passed, as a commit to `main` by `github-actions[bot]`. The weekly commit also keeps the job alive: GitHub turns off scheduled jobs in public repositories after 60 days without activity.
5. **Publish** if the live `schedule.js` differs from the one on `main`, and update the feed if it runs another version. Commits made by a workflow's own token don't start other workflows, so the job starts "Publish the map" and "Update the feed" itself and waits for them. This also repairs one that failed the week before.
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
| `npm test` | Train positions, Ride back, Time to leave, the messages of both reminders, the feed and its scripts, with a stand-in for Google Cloud |
| `npm run test:timetable` | The timetable update and its checks |
| `npm run test:screen` | The page in real browsers, with recorded departures from `tools/screen/departures.json`, and the published copy without a signal |

No test contacts BART. On GitHub the screen tests also run in Safari's engine, at an iPhone's size but not its sharpness: GitHub's machines have no graphics chip, and drawing the hills that sharply froze the page now and then.

## When something breaks

| What you see | Where to look |
|---|---|
| An email says "BART feed is failing" | Open the feed's address with `/health` in place of `/etd`. `state` gives the reason. Then do the same as for the next line. |
| The panel says "Live data is unavailable" | Open the address in `public/config.js`. A 503 means BART isn't answering or refuses the key: read the feed's log. No answer at all means a problem with Cloud Run or its billing. If departures do show, look at `time` near the start: if it is minutes old, BART has stopped updating. Otherwise look in the browser's console, where a refused origin appears. |
| Messages don't arrive, with the map closed | Open the feed's address with `/push-key` in place of `/etd`. A 404 means the script hasn't been run since messages were added. Then open `/health`, which says what is wrong with reminders. Otherwise read the feed's log, and look at the `bart-reminders` queue in Cloud Tasks. |
| An issue called "BART timetable update needs a look" | It gives the reason and links to the run. The live map is still on its old timetable. After fixing the cause, run the job by hand from the Actions tab. |
| A merged change isn't on the site | Look at "Publish the map" in the Actions tab. If it is done, leave the map and come back to it: a device shows the version it has first (see [Without a signal](#without-a-signal)). |
| A merged change isn't in the feed | Look at "Update the feed" in the Actions tab. |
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

- Messages can be late or lost: that is up to the phone and its push service. A late one matters more for Ride back, where the rider has about 2 minutes. On an iPhone they need the map on the Home Screen.
- `service/setup-github.sh` and `feed.yml` were written and tested with a stand-in for Google Cloud, before anyone ran them for real.
- Each feed update leaves a container image in Artifact Registry, and nothing deletes old ones.
- The scripts that made `bay.pmtiles`, `dem/` and `places.js` are not in this repository. Updating streets, hills or place names means building those files again from Overture Maps and Terrain Tiles.
- The `start-this-ride` branch keeps an earlier Ride back that could follow a trip as you took it. It is kept on purpose, so don't delete it.
