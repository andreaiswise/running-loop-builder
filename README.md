# Loop Builder

A web app that finds running loops of the exact distance you ask for,
starting and ending wherever you are. Each loop exports as a GPX file for
your watch or navigation app. It installs to your phone's home screen or
your desktop like an app.

Try it: [running-loop-builder.vercel.app](https://running-loop-builder.vercel.app)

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
   Flip it to change direction, for example to get a hill early or late.
   If a loop is close but does something odd, tap **Edit route**, erase
   the part you don't want with your finger, and draw a new path between
   the open ends. Your drawing snaps to real streets. The distance updates
   as you go, and the GPX stays locked until the loop is closed again.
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
4. Share the GPX file to whatever you navigate with. On a phone it opens
   the share sheet; on a computer it downloads. GPX is the standard route
   format, so it works with apps like [Footpath](https://footpathapp.com),
   komoot and WorkOutDoors, and with Garmin and other GPS watches.

## Demo mode and password

Anyone can open the site and try it: pick any distance from 1 to 26.2
miles and get a loop starting in Boulder, CO. Demo loops are saved ahead of
time for every half mile, so they cost nothing to serve. Starting anywhere else needs a password, which keeps strangers
from using up the free routing quota.

## Privacy

- The app never asks for your location. You choose a start point on the
  map, and only that point is sent to plan the route.
- The app stores no locations. Start points go to the server in the body
  of a request, not the URL, so they don't end up in server logs, and
  nothing is saved.
- The password is remembered only in your own browser.
- The demo and screenshots use a public spot in Boulder.

## What I decided not to build

**Spoken turn-by-turn directions.** I wanted turns announced in my earbuds
without paying for a navigation app. A website can't do this well on an
iPhone: iOS stops giving websites your location once the screen locks,
which is a deliberate privacy and battery choice. The workarounds were
keeping the screen on in a pocket or depending on an undocumented audio
loophole. I kept the app focused on finding the route and left navigation
to apps built for it.

## What it doesn't do yet

- **Check for sidewalks.** OpenStreetMap's walking routes avoid highways
  but can still use streets without sidewalks. Look over new routes before
  running them. Local sidewalk data, starting with the Philadelphia
  region's [DVRPC inventory](https://walk.dvrpc.org/), is the next step.
- Offer several loops to compare.
- Filter by hills, show where the climbs are, or count street crossings.
- Suggest repeat laps of a shorter loop.

## Run your own copy

You need Node 20+, a free
[OpenRouteService key](https://openrouteservice.org/dev/#/signup), and a free
Vercel account.

```bash
npm test                    # runs offline
npm run dev -- --fake       # site at localhost:3000 with made-up loops, password "test"
cp .env.example .env        # add your key and a password, then:
npm run dev                 # real routing on your computer
```

To put it online, import the repo into Vercel and add `ORS_API_KEY` and
`SITE_PASSWORD` as environment variables. There's nothing to install and
no build step.

To make the demo loops, add your OpenRouteService key as a repository
secret named `ORS_API_KEY` (Settings > Secrets and variables > Actions),
then run **Make demo loops** from the Actions tab. It takes 15 to 20
minutes and saves the loops to the repo. You can also run
`ORS_API_KEY=your-key npm run make-demo` on your own computer.

Map imagery comes from OpenStreetMap's tile servers, which are meant for
light use. If your copy gets real traffic, switch `TILES` in
`public/app.js` to a tile provider.

## How it's built

- `public/` is the whole web app in plain HTML, CSS and JavaScript, with
  [Leaflet](https://leafletjs.com) for the map. It's installable as a
  progressive web app.
- `api/` holds three small server functions: `loop` (make a loop),
  `geocode` (address search) and `unlock` (check the password). They keep
  the routing key off the page.
- `public/lib/` holds code the server and the page share, for GPX files
  and loop geometry.

## License

MIT. Leaflet is BSD-2-Clause; see `public/vendor/LEAFLET-LICENSE`.
