"""Read-only GitHub review attestation, scoped to this repository/event and current head."""
import json
import os
from pathlib import Path
import re
import urllib.request
from common import Invalid, dump


def collect(event, repository, token):
    if repository != 'seantunley/tradeapp':
        raise Invalid('review collector restricted to TradeAPP')
    pr = event.get('pull_request')
    if not pr:
        return {'author':'', 'reviews':[]}
    number = pr.get('number')
    head = pr.get('head', {}).get('sha', '')
    author = pr.get('user', {}).get('login', '')
    sender = event.get('sender', {}).get('login', '')
    if type(number) is not int or number < 1 or not re.fullmatch('[a-f0-9]{40}', head):
        raise Invalid('invalid PR review context')
    latest = {}
    for page in range(1, 101):
        request = urllib.request.Request(f'https://api.github.com/repos/{repository}/pulls/{number}/reviews?per_page=100&page={page}',
            headers={'Authorization':'Bearer '+token, 'Accept':'application/vnd.github+json', 'User-Agent':'TradeAPP-docs'})
        with urllib.request.urlopen(request, timeout=20) as response:
            reviews = json.load(response)
        if not isinstance(reviews, list):
            raise Invalid('invalid review response')
        for review in reviews:
            login = review.get('user', {}).get('login')
            if login == 'seantunley' and login not in (author, sender):
                # COMMENTED does not dismiss approval; CHANGES_REQUESTED/DISMISSED do.
                state = review.get('state')
                if state in ('APPROVED','CHANGES_REQUESTED','DISMISSED'):
                    latest[login] = {'user':{'login':login}, 'state':state, 'commit_id':review.get('commit_id')}
        if len(reviews) < 100:
            break
    else:
        raise Invalid('review pagination exceeded safe bound')
    return {'author':author, 'reviews':[r for r in latest.values() if r['commit_id'] == head]}


if __name__ == '__main__':
    try:
        value=collect(json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text()),
                      os.environ['GITHUB_REPOSITORY'], os.environ.get('GH_TOKEN',''))
        Path(os.environ['DOC_REVIEW_OUTPUT']).write_text(dump(value))
    except Exception:
        raise SystemExit('Review evidence unavailable; exceptions cannot be approved. No response payload emitted.')
