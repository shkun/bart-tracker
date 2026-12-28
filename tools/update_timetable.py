#!/usr/bin/env python3
"""Bring public/schedule.js up to date with BART's latest timetable.

Usage: python3 tools/update_timetable.py google_transit.zip
Download the zip from https://www.bart.gov/dev/schedules/google_transit.zip

The new timetable is added to the one the app already has, so the app changes over on the day
the new one starts. Timetables that have ended are left out. If anything looks wrong, the file
stays as it is and this ends with an error that says why. GitHub runs this every week
(.github/workflows/timetable.yml). Needs only the Python standard library.
"""
import collections, copy, datetime, json, re, statistics, sys, zoneinfo

import build_schedule

COLORS = ('YELLOW', 'ORANGE', 'GREEN', 'RED', 'BLUE', 'GREY')

class Rejected(Exception):
    """The new timetable can't be used without someone looking at it."""

def date(text):
    return datetime.datetime.strptime(text, '%Y%m%d').date()
def text(day):
    return day.strftime('%Y%m%d')
def nice(yyyymmdd):
    d = date(yyyymmdd)
    return f'{d:%B} {d.day}, {d.year}'
def shift(yyyymmdd, days):
    return text(date(yyyymmdd) + datetime.timedelta(days))

def load(path=build_schedule.DEST):
    return json.loads(re.search(r'window\.SCHEDULE=(.*);\s*$', path.read_text(), re.S).group(1))

def first_day(data):
    return min(d for s in data['services'] for d in (s['start'], *s['add']))
def last_day(data):
    return max(s['end'] for s in data['services'])

def running(data, day):
    """Services that run on a date, by the same rule as public/trains.js."""
    weekday = date(day).isoweekday() % 7
    return [s for s in data['services']
            if day in s['add'] or (day not in s['drop'] and s['days'][weekday] == '1' and s['start'] <= day <= s['end'])]

def trips_on(data, day):
    return collections.Counter(data['patterns'][p][0] for s in running(data, day) for p, _ in s['trips'])

def content(data, since):
    """What a timetable says from a date on, whatever order it is stored in."""
    return sorted(json.dumps([s['days'], s['start'], s['end'], sorted(s['add']), sorted(s['drop']),
                              sorted([data['patterns'][p], t] for p, t in s['trips'])])
                  for s in data['services'] if s['end'] >= since)

def names(data):
    return {k: v[0] for k, v in data['stations'].items()}

def is_new(held, new):
    return names(held) != names(new) or content(held, first_day(new)) != content(new, first_day(new))

def hops(data):
    """The usual running time between each pair of stations, for each line."""
    trips = collections.Counter(p for s in data['services'] for p, _ in s['trips'])
    times = collections.defaultdict(list)
    for i, (color, _, stops, t) in enumerate(data['patterns']):
        for k in range(1, len(stops)):
            times[color, stops[k - 1], stops[k]] += [t[2 * k] - t[2 * k - 1]] * trips[i]
    return {k: statistics.median(v) for k, v in times.items() if v}

def usual_trips(data):
    """Trips of each line on an ordinary Sunday, Monday and so on."""
    counts = collections.defaultdict(list)
    day, end = first_day(data), last_day(data)
    while day <= end:
        trips = trips_on(data, day)
        for color in COLORS:
            counts[date(day).strftime('%A'), color].append(trips[color])
        day = shift(day, 1)
    return {k: statistics.median(v) for k, v in counts.items()}

def check(held, new):
    """Compare a new timetable with the one in use, and refuse it if the map can't show it or it looks wrong."""
    wrong = []
    for added, what in ((new['stations'].keys() - held['stations'].keys(), 'New station'),
                        (held['stations'].keys() - new['stations'].keys(), 'Missing station')):
        wrong += [f'{what}: {s}' for s in sorted(added)]
    for color in COLORS:
        if held['lines'][color] != new['lines'].get(color):
            wrong.append(f'The {color.lower()} line has different stations')
    if wrong:                                      # the rest can't be compared
        raise Rejected('; '.join(wrong))

    for s, (_, x, y) in held['stations'].items():
        if abs(new['stations'][s][1] - x) > 300 or abs(new['stations'][s][2] - y) > 300:
            wrong.append(f'{s} is in a different place')
    for color, _, stops, t in new['patterns']:
        at = [new['lines'][color].index(s) if s in new['lines'][color] else None for s in stops]
        if None in at or (at != sorted(set(at)) and at != sorted(set(at), reverse=True)):
            wrong.append(f'A {color.lower()} train leaves its line: {" ".join(stops)}')
        if t != sorted(t):
            wrong.append(f'A {color.lower()} train goes back in time: {" ".join(stops)}')
    before = hops(held)
    for (color, a, b), secs in hops(new).items():
        was = before.get((color, a, b))
        if not 30 <= secs <= 1800 or (was and abs(secs - was) > max(120, was / 2)):
            wrong.append(f'{a} to {b} on the {color.lower()} line takes {secs:.0f} seconds'
                         + (f', and took {was:.0f}' if was else ''))
    before = usual_trips(held)
    for (weekday, color), n in usual_trips(new).items():
        was = before[weekday, color]
        if n < was / 2 or n > was * 2:
            wrong.append(f'{n:.0f} {color.lower()} trips on a {weekday}, and there were {was:.0f}')
    if last_day(new) < last_day(held):
        wrong.append(f'It ends on {nice(last_day(new))}, before the one in use ({nice(last_day(held))})')
    if wrong:
        raise Rejected('; '.join(wrong))

def merge(held, new, today):
    """The timetable in use up to the day before the new one starts, then the new one."""
    cut, yesterday = first_day(new), shift(today, -1)     # last night's trains run past midnight
    kept = []
    for s in copy.deepcopy(held['services']):
        s['end'] = min(s['end'], shift(cut, -1))
        s['add'] = [d for d in s['add'] if d < cut]
        s['drop'] = [d for d in s['drop'] if d < cut]
        if s['start'] <= s['end'] and s['end'] >= yesterday:
            kept.append(s)

    out = dict(stations={k: [new['stations'][k][0], *v[1:]] for k, v in held['stations'].items()},
               lines=held['lines'], edges=held['edges'], patterns=[], services=[])
    index = {}
    for data, services in ((held, kept), (new, new['services'])):
        for s in services:
            trips = []
            for p, t in s['trips']:
                key = json.dumps(data['patterns'][p])
                if key not in index:
                    index[key] = len(out['patterns'])
                    out['patterns'].append(data['patterns'][p])
                trips.append([index[key], t])
            out['services'].append({**s, 'trips': trips})

    day = today
    while day <= last_day(out):
        if not trips_on(out, day):
            raise Rejected(f'No trains on {nice(day)}')
        day = shift(day, 1)
    return out

def update(held, new, today):
    """The updated timetable, or None if BART has nothing new."""
    if not is_new(held, new):
        if last_day(held) < today:
            raise Rejected(f'The timetable ended on {nice(last_day(held))} and BART has not posted the next one')
        return None
    check(held, new)
    return merge(held, new, today)

if __name__ == '__main__':
    today = text(datetime.datetime.now(zoneinfo.ZoneInfo('America/Los_Angeles')))
    held = load()
    try:
        new = build_schedule.build(sys.argv[1])
        out = update(held, new, today)
    except Rejected as e:
        sys.exit(f"BART's timetable was not used. {e}.")
    if out is None:
        print(f'Nothing new. The timetable runs to {nice(last_day(held))}.')
    else:
        build_schedule.write(out)
        print(f'New timetable from {nice(first_day(new))} to {nice(last_day(new))}.')
