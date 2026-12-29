# BART train map

A live map of BART trains around the Bay Area.

Looking after this app? [ARCHITECTURE.md](ARCHITECTURE.md) explains how it fits together, the weekly timetable job, and what is set up on Google Cloud.

## Run it

You need [Node.js](https://nodejs.org) 18 or later. There is nothing to install.

    node server.js

Then open http://localhost:5173. Set `PORT` to use another port, and `BART_API_KEY` to use your own BART key instead of BART's public one.

To open the map on a phone, connect the phone to the same Wi-Fi as the computer and run:

    node server.js --phone

It prints the address to open on the phone. If the computer asks whether Node may accept incoming connections, allow it on private networks. Without `--phone`, only the computer itself can open the map.

## Tests

- `npm test` checks the train positions, Ride back and its reminder, Time to leave, the feed and the script that sets it up. It needs nothing installed.
- `npm run test:timetable` checks the timetable update. It needs Python 3.9 or later.
- `npm run test:screen` opens the map in a browser and checks what people see and tap, with recorded departures. The first time, run `npm install` and `npx playwright install chromium`.

GitHub runs all of them on every pull request, and again before it publishes the map. If one fails, the map isn't published.

## How trains are placed

BART does not publish train GPS. It publishes how many minutes away each train is from each station.

1. The page asks for those estimates every 20 seconds.
2. Estimates at neighboring stations that belong to the same train are joined up, using the running time between stations from BART's timetable.
3. Each train moves along its line at the pace that brings it to its next station when BART says it is due, and waits there until BART lists it as gone. It slows down or speeds up as estimates change, but does not stop between stations or run backwards. If it is more than 4 minutes out, it jumps.

On the map a train is a small arrow in its line's color, solid in one direction and white-centered in the other (the legend says which), kept to the right of the line so that trains going opposite ways don't cover each other. Zoomed in, it is drawn at its real length, from the number of cars BART reports.

The Oakland Airport connector has no live data, so it always follows the timetable. If BART's live data can't be reached, or BART stops updating it, every train does, and the panel says so. BART stops after the last train at night, so that train goes off the map within a few minutes.

## Ride back

If your train home is a few minutes away, you can ride the other way first and board it at an earlier stop, before it fills up. Choose your station (or "Use my location"), open "Ride back" and choose your way home. The map takes the next train going the other way, of any line, and tells you the farthest station where you can safely get off. Every other train going the other way before yours is listed too, with the reason if it doesn't work.

You still catch the same train home, so you get home at the same time. If no station is safe, it tells you to stay where you are.

"Safe" means that even if the train out comes as late as BART's whole minutes allow, and your train home as early, you have at least 1 minute to change. "Tight" means that it only works on average. Where the two directions use different platforms, or where that isn't known, the map asks for 2 minutes.

Press "Remind me" as you board, and a message one stop before tells you where to get off. If the change gets too tight on the way, a message gives you a nearer station. There are two messages at most, and the reminder goes away when your train home has left. The map assumes that you boarded the train you picked. The messages arrive the same way as for Time to leave, below.

The `start-this-ride` branch keeps the version from December 27, 2026, which could also follow a ride as you took it and say when to get off.

Browsers share location only with secure pages, so "Use my location" shows at http://localhost:5173 but not on a phone over Wi-Fi. Your location stays in the page.

## Time to leave

Choose your station, open "Time to leave", and choose where you're going and how long your walk to the station is. It shows when to leave for the next direct train you can catch, and above that the last one you'd miss even if you left now. Press "Remind me" and a message tells you when to go. If that train runs late, so does the message. If it's canceled or you can't catch it any more, the reminder moves to the next one. You can also choose a later train, and the reminder then stays with it.

If you haven't left once that train is out of reach, one more message gives you the next one, and that is the last. The reminder goes away when its train has left the station.

If you allow notifications, the messages arrive even with the map closed. Browsers allow this only on secure pages, so it works at http://localhost:5173 but not on a phone over Wi-Fi, and an iPhone needs the public map on its Home Screen. A phone has one reminder of each kind at a time. Run locally, reminders wait inside `server.js`, so leave that running, and the browser too. Without notifications, keep the page open and on the screen. "See an example" shows the message right away.

## How it works, for riders

The "?" button opens a short guide for riders. Its text is in `public/index.html`, so change it there when the map changes. A screen test checks that the button names in it are still the ones on the map.

## The public version

GitHub Pages serves everything in `public/`. Visitors' browsers never contact BART. They read a small feed on Google Cloud Run (`service/`), which asks BART only when someone has the map open, a reminder is waiting or the health check runs, at most once every 20 seconds, and shares the answer with everyone. If the feed is down, the map shows trains from the timetable.

- **Map:** a push to `main` publishes `public/` (`.github/workflows/pages.yml`), with a version added by `tools/stamp.js`. Browsers keep that version, so the map opens without a signal. In the repository's Settings, under Pages, Source must be "GitHub Actions".
- **Feed:** in [Google Cloud Shell](https://shell.cloud.google.com), run `bash service/deploy.sh PROJECT_ID` from this folder. It asks for a BART API key, which it keeps in Secret Manager, and for the email address that gets alerts when the feed fails. Put the address it prints in `public/config.js`. Run it again with `--new-key` to replace the key, or with `--new-email` to change where alerts go.
- **Feed updates:** run `bash service/setup-github.sh PROJECT_ID` once, and GitHub updates the feed after each merge that changes it (`.github/workflows/feed.yml`). It also sets up a budget alert. Without it, run `service/deploy.sh` again after changing `service/`.

## On a phone's Home Screen

In Safari on an iPhone, open the public map, tap Share, then "Add to Home Screen". It opens full screen, with its own icon (`public/icons/`).

## Files

- `server.js`: serves the page and passes on BART's departures, asking BART at most every 15 seconds
- `public/trains.js`: works out train positions
- `public/rideback.js`: works out how far you can ride back
- `public/rideview.js`: shows that
- `public/getoff.js`: works out when to tell you to get off, and follows both trains
- `public/getoffview.js`: shows that reminder
- `public/leave.js`: works out when to leave for a train
- `public/leaveview.js`: shows that, and the reminder
- `public/messages.js`: shows a reminder's message on the page
- `public/pushes.js`: asks the feed to send the messages when the map is closed
- `public/sw.js`: shows them, and keeps the map's files for when there is no signal
- `public/offline.js`: turns that on, and moves on to a new version
- `public/map.js`: draws the map, lines, stations and trains
- `public/app.js`: fetches data and runs the panel
- `public/config.js`: the address of the public feed
- `service/`: the public feed and the scripts that set it up
- `tools/stamp.js`: makes the copy of `public/` that is published
- `public/schedule.js`: stations, line shapes and timetable, built from BART's GTFS
- `public/data/`: streets, parks, water, hills and place names

## Update the timetable

This happens by itself. Every Monday morning GitHub gets BART's latest timetable (`.github/workflows/timetable.yml`). If it is new, GitHub adds it to the one the map has, so that the map changes over on the day the new one starts. It then checks that every line and station is there and that travel times and trip counts look sensible, runs all the tests, publishes the map and updates the feed.

If anything looks wrong, the live map stays as it is, and GitHub opens an issue that says why. A new station or line always ends this way, because the map itself has to change.

`timetable-last-checked.txt` has the date of the last check, updated every week even when nothing is new. That also keeps GitHub from turning the check off, which it does in public repositories after 60 days without a change.

To check right away, open the repository's Actions tab, choose "Check BART's timetable", then "Run workflow". To do it on your own computer, download [BART's zip](https://www.bart.gov/dev/schedules/google_transit.zip) and run (Python 3.9 or later):

    python3 tools/update_timetable.py google_transit.zip

## Credits

- Train and timetable data: BART, under its [Developer License Agreement](https://www.bart.gov/dla). This project is not affiliated with BART.
- Streets, parks, water and places: © OpenStreetMap contributors and Overture Maps Foundation
- Hills: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
- [MapLibre GL JS](https://maplibre.org), [PMTiles](https://protomaps.com/docs/pmtiles), [Barlow](https://github.com/jpt/barlow) typeface (OFL)
