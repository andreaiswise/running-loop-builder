# Loop Builder

A web app that finds running loops of the exact distance you ask for,
starting and ending wherever you are. Each loop exports as a GPX file for
your watch or navigation app. It installs to your phone's home screen or
your desktop like an app.

Try it: [running-loop-builder.vercel.app](https://running-loop-builder.vercel.app)

Password: chasingsplits

## The problem

I'm training for a marathon without a park or track nearby, so every run
is a loop through a neighborhood. Getting one that came out to the right
distance meant drawing it by hand in a mapping app and adjusting until the
mileage worked. My training plan calls for distances like 3.5 and 6.5
miles, and when I traveled I had to start over in a place I didn't know.

## How it works

1. Pick a start: search for a town or landmark, or just tap the map, then
   drag the pin to fine-tune and tap **Start here**. (Street-address
   search turned out to be unreliable, since OpenStreetMap is missing many
   US house numbers, so the pin does the precise part.)
2. Type a distance ("I want a 3.5 mile loop") and choose **Find a loop**
   or **Draw a loop**. Finding a loop works like this: the app lays out candidate loops in every compass
   direction, moves each loop's corners onto residential streets (from
   OpenStreetMap, via the [Overpass API](https://overpass-api.de)), and
   asks [OpenRouteService](https://openrouteservice.org) for a walking
   route through them that favors quiet streets. My first version used
   OpenRouteService's random round trips, which sometimes all headed
   toward county roads when the neighborhoods were the other way; trying
   every direction fixed that. It resizes the promising loops until one
   hits the distance, then scores each on:
   - **Distance:** within a tenth of a mile of what you asked for comes first.
   - **Public roads:** stretches on farm tracks, unmapped paths or steps
     count heavily against a loop. OpenStreetMap often marks private lanes
     as ordinary paths, and an early test loop sent me across a farm.
   - **Busy roads without sidewalks:** running along a state, county or
     through road counts heavily against a loop unless OpenStreetMap shows
     a sidewalk beside it, either drawn as its own path or recorded as a
     tag on the road ("sidewalk=both"). Many roads only have the tag, and
     an earlier version that didn't read it marked a road with real
     sidewalks as unsafe. Map data still misses some sidewalks, so this
     sometimes avoids a road that's fine, which is the safer mistake.
     Anyone can add a missing sidewalk to OpenStreetMap, for example with
     the free StreetComplete app.
   - **Major roads:** each crossing of a highway or major road counts
     against it, using road data from the
     [Overpass API](https://overpass-api.de). Running alongside a road
     doesn't count as crossing it.
   - **No spurs:** when a route runs down a side street to touch a corner
     and comes straight back, including back up the other sidewalk, the
     spur is cut out before scoring. Other stretches you'd run twice count
     against a loop.
   - **No pointless crossings:** OpenStreetMap often maps each sidewalk as
     its own path, so the walking router switches sides of a street
     whenever that's a few feet shorter, and jogs through crosswalks drawn
     a little off the corner. A runner changes streets only where streets
     meet (a trail entrance counts), and picks a side of the street as
     they go. So any short stretch that turns one way and then the other
     is folded into a straight line, or into one clean turn at the corner.
     Without this, navigation apps read every sidestep as "turn left, turn
     right." This runs on every route: generated, edited and drawn.
   - **Turns:** only real street-to-street turns count, not every hop
     between sidewalk segments and crosswalks. Past about two turns a mile,
     each extra turn costs more. The app also tries simpler loop shapes.

   The result shows the turn count and crossings. Any remaining stretch on
   a busy road where the map shows no sidewalk is in red, with a note to
   check for sidewalks, and tracks or paths are in dashed orange.
3. The loop appears on a map with arrows showing which way you'll run.
   Tap the direction under the distance ("Clockwise") to run it the other
   way, for example to get a hill early or late. **Try another** finds a
   different loop from the same start; it says "Finding…" while it works,
   since a search can take several seconds.
   If a loop is close but does something odd, tap **Edit route**, erase
   the part you don't want with your finger, and draw a new path between
   the open ends. Your drawing snaps to real streets. The distance updates
   as you go, and the GPX stays locked until the loop is closed again.
   Each stroke shows as soon as it's snapped; the busy-road and sidewalk
   check runs once, on the whole loop, after it's closed. (Checking every
   stroke as you drew made each one wait several seconds.)
   You can also draw a loop yourself: tap **Draw a loop**, then trace
   from the pin a stretch at a time. Each stroke snaps to streets, and the
   distance shows against your target. **Finish at start** routes back to
   the pin, choosing among a few ways back the one that reuses least of
   what you've drawn, so the loop doesn't run out and back.
   While you edit, the panel steps aside and the tools float on the map,
   so the whole screen is map. Outside editing, swipe the panel down to a
   slim bar whenever you want to see more of the map.
   (An earlier version let you drag points on the route, which rerouted
   the stretches on both sides and often doubled back on itself. Erasing
   and redrawing turned out to be easier to control.)
4. Tap **Save GPX** to take the route to whatever you navigate with. On a
   phone it opens the share sheet, where you can save it to Files or send
   it to an app; on a computer it downloads. GPX is the standard route
   format, so it works with apps like [RunGo](https://rungoapp.com),
   which reads out every turn, [Footpath](https://footpathapp.com),
   komoot and WorkOutDoors, and with Garmin and other GPS watches.

## Tour, About and daily limits

First-time visitors get a six-screen tour of what it does, drawn over a
loop in Boulder, CO that was saved ahead of time, so it costs nothing to
serve. **About**, in the header on every screen, tells the story behind it
with links to the code and to me.

Anyone can make loops, up to 10 a day each. The whole site also stops a
little short of OpenRouteService's free daily quota, so one person, or a
crowd, can't use it up. The counts live in a free Upstash Redis database
that stores only a number per visitor per day, keyed by a scrambled
stand-in for their IP address that changes daily, and every count expires
after two days. The owner's password skips the limits. Without the
database, the site needs the password to make loops, and the tour ends at
an unlock screen.

## Privacy

- The app never asks for your location. You choose a start point on the
  map, and only that point is sent to plan the route.
- The app stores no locations. Start points go to the server in the body
  of a request, not the URL, so they don't end up in server logs, and
  nothing is saved.
- Daily limits store only counts, never routes, places or IP addresses.
- The password is remembered only in your own browser.
- The tour and screenshots use a public spot in Boulder.

## What I decided not to build

**Spoken turn-by-turn directions.** I wanted turns announced in my earbuds
without paying for a navigation app. A website can't do this well on an
iPhone: iOS stops giving websites your location once the screen locks,
which is a deliberate privacy and battery choice. The workarounds were
keeping the screen on in a pocket or depending on an undocumented audio
loophole. I kept the app focused on finding the route and left navigation
to apps built for it, like RunGo.

## What it doesn't do yet

- **Know every sidewalk.** OpenStreetMap misses some sidewalks, so a loop
  can still use a street without one, or avoid one that's fine. Look over
  new routes before running them. Local sidewalk data, starting with the
  Philadelphia region's [DVRPC inventory](https://walk.dvrpc.org/), is the
  next step.
- Offer several loops side by side to compare.
- Filter by hills or show where the climbs are.
- Suggest repeat laps of a shorter loop.

## Run your own copy

You need Node 20+, a free
[OpenRouteService key](https://openrouteservice.org/dev/#/signup), and a free
Vercel account.

```bash
npm test                    # runs offline
npm run dev -- --fake       # site at localhost:3000 with made-up loops, password "test"
npm run dev -- --fake --open  # the same, open to everyone with daily limits
cp .env.example .env        # add your key and a password, then:
npm run dev                 # real routing on your computer
```

To put it online, import the repo into Vercel and add `ORS_API_KEY` and
`SITE_PASSWORD` as environment variables. There's nothing to install and
no build step. To open it to everyone with daily limits, add Upstash Redis
from the Vercel Marketplace (Storage > Upstash > Redis, free plan) and
connect it to the project; Vercel adds its keys for you.

The tour draws on a loop saved in `public/demo/loop-3.5.json`. To remake
the saved loops, add your OpenRouteService key as a repository secret named
`ORS_API_KEY` (Settings > Secrets and variables > Actions), then run
**Make demo loops** from the Actions tab. It takes 15 to 20 minutes and
saves the loops to the repo. You can also run
`ORS_API_KEY=your-key npm run make-demo` on your own computer.

Map imagery comes from OpenStreetMap's tile servers, which are meant for
light use. If your copy gets real traffic, switch `TILES` in
`public/app.js` to a tile provider.

## How it's built

- `public/` is the whole web app in plain HTML, CSS and JavaScript, with
  [Leaflet](https://leafletjs.com) for the map. It's installable as a
  progressive web app.
- `api/` holds small server functions: `loop` (make a loop), `route`
  (snap a drawn stroke to streets), `roads` (check a drawn loop for busy
  roads and sidewalks), `geocode` (address search), `status` (open to
  everyone or password-only) and `unlock` (check the password). They keep
  the routing key off the page, and `src/limits.js` counts each visitor's
  daily use.
- `public/lib/` holds code the server and the page share, for GPX files
  and loop geometry.

## License

MIT. Leaflet is BSD-2-Clause; see `public/vendor/LEAFLET-LICENSE`.
