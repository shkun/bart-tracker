#!/usr/bin/env python3
"""Turn a BART GTFS zip into public/schedule.js.

Usage: python3 tools/build_schedule.py google_transit.zip
Download the current zip from https://www.bart.gov/schedules/developers/gtfs
This starts afresh from one zip, for when stations or lines change. For an ordinary new timetable
use tools/update_timetable.py, which keeps the current one until the new one starts.
Needs only the Python standard library.
"""
import collections, csv, io, json, math, pathlib, sys, zipfile

DEST = pathlib.Path(__file__).resolve().parent.parent / 'public' / 'schedule.js'

LAT0, LON0, R = 37.78, -122.2, 6371008.8          # must match basemap.js
K = math.cos(math.radians(LAT0))
merc = lambda la: math.log(math.tan(math.pi / 4 + math.radians(la) / 2))

def xy(lat, lon):
    return R * K * math.radians(lon - LON0), -R * K * (merc(lat) - merc(LAT0))

COLORS = {'Yellow': 'YELLOW', 'Orange': 'ORANGE', 'Green': 'GREEN', 'Red': 'RED', 'Blue': 'BLUE', 'Grey': 'GREY'}
# Each line is drawn along its longest trip in this direction.
CANON = {'YELLOW': 'S', 'RED': 'S', 'GREEN': 'S', 'BLUE': 'S', 'ORANGE': 'S', 'GREY': 'S'}

def build(path):
    """Read a GTFS zip into the data the app uses."""
    z = zipfile.ZipFile(path)
    def rows(name):
        return csv.DictReader(io.TextIOWrapper(z.open(name), 'utf-8-sig'))
    def secs(t):
        h, m, s = t.split(':')
        return int(h) * 3600 + int(m) * 60 + int(s)

    stops, parent = {}, {}
    for r in rows('stops.txt'):
        if r['location_type'] == '1':
            stops[r['stop_id']] = [r['stop_name'], *map(round, xy(float(r['stop_lat']), float(r['stop_lon'])))]
        parent[r['stop_id']] = r['parent_station'] or r['stop_id']

    routes = {}
    for r in rows('routes.txt'):
        name, _, d = r['route_short_name'].partition('-')
        if name in COLORS and r['route_type'] == '1':
            routes[r['route_id']] = (COLORS[name], d)
        elif r['route_type'] == '1':
            raise ValueError('A line the map does not know: ' + r['route_short_name'])

    trips = {r['trip_id']: r for r in rows('trips.txt') if r['route_id'] in routes}
    times = collections.defaultdict(list)
    for r in rows('stop_times.txt'):
        if r['trip_id'] in trips:
            times[r['trip_id']].append((int(r['stop_sequence']), parent[r['stop_id']], secs(r['arrival_time']), secs(r['departure_time'])))
    shapes = collections.defaultdict(list)
    for r in rows('shapes.txt'):
        shapes[r['shape_id']].append((int(r['shape_pt_sequence']), *xy(float(r['shape_pt_lat']), float(r['shape_pt_lon']))))

    pat_index, patterns = {}, []
    service_trips = collections.defaultdict(list)
    longest = {}
    for tid, rs in times.items():
        rs.sort()
        seq = []                                       # merge the double stop at SFO
        for _, s, a, d in rs:
            if seq and seq[-1][0] == s:
                seq[-1][2] = d
            else:
                seq.append([s, a, d])
        if len(seq) < 2:
            continue
        t, t0 = trips[tid], seq[0][2]
        color, d = routes[t['route_id']]
        seq[0][1] = t0
        key = (color, d, tuple(s[0] for s in seq), tuple(x - t0 for s in seq for x in s[1:]))
        if key not in pat_index:
            pat_index[key] = len(patterns)
            patterns.append([color, d, list(key[2]), list(key[3])])
        service_trips[t['service_id']].append([pat_index[key], t0])
        if d == CANON[color] and len(seq) > len(longest.get(color, ([],))[0]):
            longest[color] = (list(key[2]), t['shape_id'])

    def simplify(p, tol):
        if len(p) < 3:
            return p
        (ax, ay), (bx, by) = p[0], p[-1]
        L = math.hypot(bx - ax, by - ay)
        best, bi = 0, 0
        for i in range(1, len(p) - 1):
            x, y = p[i]
            dist = abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / L if L else math.hypot(x - ax, y - ay)
            if dist > best:
                best, bi = dist, i
        if best <= tol:
            return [p[0], p[-1]]
        return simplify(p[:bi + 1], tol)[:-1] + simplify(p[bi:], tol)

    def split(seq, shape):
        """Cut a shape into one polyline per pair of neighbouring stations, in order."""
        pts = [p[1:] for p in sorted(shape)]
        pos, out = 0, []
        cut = []
        for s in seq:
            _, sx, sy = stops[s]
            best = None
            for i in range(pos, len(pts)):
                d = math.hypot(pts[i][0] - sx, pts[i][1] - sy)
                if best is None or d < best[0]:
                    best = (d, i)
                elif best[0] < 300 and d > best[0] + 400:
                    break
            assert best[0] < 400, (s, best)
            pos = best[1]
            cut.append(pos)
        for a, b in zip(cut, cut[1:]):
            out.append(pts[a:b + 1])
        return out

    edges, node, lines = {}, {}, {}
    for color in ('RED', 'YELLOW', 'ORANGE', 'GREEN', 'BLUE', 'GREY'):
        seq, sid = longest[color]
        for a, b, poly in zip(seq, seq[1:], split(seq, shapes[sid])):
            k = '-'.join(sorted((a, b)))
            if k in edges:
                continue
            poly = list(poly)
            for n, i in ((a, 0), (b, -1)):
                node.setdefault(n, poly[i])
                poly[i] = node[n]
            poly = [[round(x), round(y)] for x, y in simplify(poly, 6)]
            edges[k] = poly if k.startswith(a + '-') else poly[::-1]
        lines[color] = seq
    for s, p in node.items():
        stops[s][1:] = map(round, p)

    services = {}
    for r in rows('calendar.txt'):
        if r['service_id'] in service_trips:
            days = ''.join(r[d] for d in ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'))
            services[r['service_id']] = dict(days=days, start=r['start_date'], end=r['end_date'], add=[], drop=[],
                                             trips=sorted(service_trips[r['service_id']], key=lambda x: x[1]))
    for r in rows('calendar_dates.txt'):
        if r['service_id'] in services:
            services[r['service_id']]['add' if r['exception_type'] == '1' else 'drop'].append(r['date'])

    missing = service_trips.keys() - services.keys()
    if missing:
        raise ValueError('Trips without a calendar: ' + ', '.join(sorted(missing)))

    return dict(stations=stops, lines=lines, edges=edges, patterns=patterns, services=list(services.values()))

def write(out, dest=DEST):
    dest.write_text('// Generated by tools/build_schedule.py from BART GTFS.\nwindow.SCHEDULE=' + json.dumps(out, separators=(',', ':')) + ';\n')

if __name__ == '__main__':
    out = build(sys.argv[1])
    write(out)
    print(len(out['patterns']), 'patterns,', sum(len(s['trips']) for s in out['services']), 'trips,', DEST.stat().st_size // 1024, 'KB')
    for c, s in out['lines'].items():
        print(c, len(s), s[0], s[-1])
    for k, p in out['edges'].items():
        L = sum(math.dist(a, b) for a, b in zip(p, p[1:])); D = math.dist(p[0], p[-1])
        if L > 1.6 * D + 300:
            print('check edge', k, round(L), round(D))
