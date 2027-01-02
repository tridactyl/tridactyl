"""Build a synthetic Firefox Places snapshot and launch web-ext with a copy."""

import argparse
import json
import os
import random
import shutil
import sqlite3
import subprocess
import tempfile
import time
from collections import Counter, defaultdict
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit


def history(size):
    rng = random.Random(2203)
    data = json.loads(Path(__file__).with_name('history.json').read_text(encoding='utf8'))
    pages = defaultdict(list)
    ages = {}
    for url, title, hours in data['targets']:
        pages[urlsplit(url).hostname].append((url, title))
        ages[url] = hours * 3600000
    pages['www.google.com'].append(('https://www.google.com/', 'Google'))
    pages['news.ycombinator.com'].extend([
        ('https://news.ycombinator.com/newest', 'New Links | Hacker News'),
        ('https://news.ycombinator.com/ask', 'Ask | Hacker News'),
    ])
    pages['www.bbc.com'].insert(0, ('https://www.bbc.com/news', 'BBC News'))
    templates = defaultdict(list)
    for row in data['sites'][:-1]:
        templates[row[1]].append(row)
    hosts = list(dict.fromkeys([*templates, *pages]))
    hosts.extend(f'site{i}.example.org' for i in range(round(1.35 * size**0.7) - len(hosts)))

    def ranked(items, exponent, count):
        weights = [rank**-exponent for rank in range(1, len(items) + 1)]
        return rng.choices(items, weights, k=max(0, count))

    # Allocate 60% of the URLs to the ten most common hosts.
    counts = Counter({h: max(1, len(pages[h])) for h in hosts})
    top = round(size * 0.6) - sum(counts[h] for h in hosts[:10])
    counts.update(ranked(hosts[:10], 0.8, top))
    counts.update(ranked(hosts[10:], 0.92, size - sum(counts.values())))
    for host in hosts:
        options = templates[host] or [data['sites'][-1]]
        for i in range(len(pages[host]), counts[host]):
            _, _, path, title = rng.choices(options, [o[0] for o in options])[0]
            topic = rng.choice(data['topics'])
            repo, project = rng.choice(data['projects']).split('/')
            if rng.random() < 0.035:
                repo = project = 'tridactyl'
            fields = {
                'topic': topic.capitalize(), 'slug': topic.replace(' ', '-'), 'i': i,
                'site': host.split('.')[0], 'repo': repo, 'project': project,
            }
            pages[host].append(('https://' + host + '/' + path.format(**fields), title.format(**fields)))

    # Distribute repeat visits by rank within each host. Most pages get one visit.
    result = []
    for host in hosts:
        rows = pages[host]
        n = len(rows)
        head = round(n * 0.28 + rng.uniform(-0.5, 0.5))
        if host == 'archive.example.org':
            head = 0
        elif host in templates or host == 'www.nationalrail.co.uk':
            head = max(1, head)
        visits = Counter(range(head))
        if head:
            visits.update(ranked(range(head), data['exponents'].get(host, 0.9), round(n * 44 / 56) - head))
        for rank, (url, title) in enumerate(rows):
            times = {ages[url]} if url in ages else set()
            while len(times) <= visits[rank]:
                age = rng.randrange(350) * 86400000 + rng.randrange(16 * 3600000)
                if age > ages.get(url, 0):
                    times.add(age)
            result.append([url, title, sorted(times, reverse=True)])
    rng.shuffle(result)
    return result[:size]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('size', nargs='?', type=int, default=100000)
    size = parser.parse_args().size
    if size < 1:
        parser.error('Specify a positive URL count')
    if not Path('build/manifest.json').exists():
        parser.error('Run yarn build first')
    firefox = shutil.which(os.getenv('FIREFOX', 'firefox'))
    if not firefox:
        parser.error('Set FIREFOX to the Firefox executable')
    root = Path(os.getenv('XDG_CACHE_HOME') or Path.home() / '.cache').resolve()
    cache = root / 'tridactyl' / 'history-v1' / str(size)
    snapshot = cache / 'places.sqlite'
    fresh_since = max(time.time() - 7 * 86400, Path(firefox).stat().st_mtime)
    if not snapshot.exists() or snapshot.stat().st_mtime < fresh_since:
        print(f'Generating {size:,} URLs in {cache}', flush=True)
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache.parent) as tmp:
            subprocess.run(
                ['node', 'scripts/seedhistory.js', firefox, tmp, str(size)],
                input=json.dumps(history(size)).encode(), check=True,
            )
            with closing(sqlite3.connect(Path(tmp) / 'places.sqlite')) as db:
                count, = db.execute('SELECT count(*) FROM moz_places WHERE visit_count > 0').fetchone()
                if count != size:
                    raise RuntimeError(f'Expected {size} URLs, found {count}')
                with closing(sqlite3.connect(Path(tmp) / 'snapshot')) as dest:
                    db.backup(dest)
            (Path(tmp) / 'snapshot').replace(snapshot)
    # web-ext copies the snapshot into a temporary profile for each session.
    subprocess.run([
        'web-ext', 'run', '-s', 'build', '-f', firefox, '--firefox-profile', str(cache),
        '--pref', f'places.history.expiration.max_pages={size + 100000}',
    ], check=True)


if __name__ == '__main__':
    main()
