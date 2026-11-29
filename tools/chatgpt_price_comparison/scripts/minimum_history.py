#!/usr/bin/env python3
"""Auditable minimum-price winner history for ChatGPT App Store observations."""
from __future__ import annotations

import argparse
import copy
import json
import re
import subprocess
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from fractions import Fraction
from pathlib import Path

import plan_identity as plan_ids

FRESH = 36 * 3600
BEIJING = timezone(timedelta(hours=8))
PROJECT_SINCE = '2026-09-24'
PLAN_ORDER = plan_ids.PLAN_ORDER
PLAN = re.compile(r'ChatGPT [^\x00-\x1f\x7f<>]{1,70}\Z')
AMOUNT = re.compile(r'(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?\Z')
CNY = re.compile(r'(?:0|[1-9][0-9]*)\.\d{2}\Z')
ISO = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\Z')
SHA = re.compile(r'[a-f0-9]{64}\Z')
CODE = re.compile(r'[a-z]{2}\Z')
CURRENCY = re.compile(r'[A-Z]{3}\Z')
CAUSES = {
    'initial': '首次可核验记录',
    'fx': '汇率变化',
    'storefront': 'App Store 标价变化',
    'mixed': '标价与汇率均有变化',
    'scope': '比较范围变化',
    'unknown': '原因未能确定',
}
ROOT = Path(__file__).resolve().parents[1]
PRICE_PATH = 'tools/chatgpt_price_comparison/data/prices.json'


def epoch(value: str) -> float:
    if not isinstance(value, str) or not ISO.fullmatch(value):
        raise ValueError('invalid minimum-history timestamp')
    return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()


def canonical(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def decimal_text(value: str) -> str:
    number = Decimal(value)
    return format(number.normalize(), 'f')


def ordered_plans(data: dict) -> list[str]:
    identities = {
        plan_ids.plan_identity(offer['label'])
        for market in data.get('markets', [])
        for offer in market.get('offers', [])
    }
    return sorted(identities, key=plan_ids.plan_order_key)


def min_offer(market: dict, plan: str):
    matches = [
        item for item in market.get('offers', [])
        if plan_ids.plan_identity(item.get('label', '')) == plan
    ]
    offer = matches[0] if len(matches) == 1 else None
    if not offer or not offer.get('amounts'):
        return None
    amount = min(offer['amounts'], key=lambda item: Decimal(item['amount']))
    if amount.get('cny') is None:
        return None
    return decimal_text(amount['amount']), format(Decimal(amount['cny']), '.2f')


def build_snapshot(data: dict) -> dict | None:
    generated = epoch(data['generated_at'])
    fx = data.get('fx')
    if not isinstance(fx, dict) or fx.get('fallback') is not False:
        return None
    fx_age = generated - epoch(fx.get('updated_at'))
    if not -300 <= fx_age <= FRESH:
        return None
    markets = data.get('markets')
    if not isinstance(markets, list) or not markets or any(market.get('status') != 'verified' for market in markets):
        return None
    for market in markets:
        if market.get('offers') and (
            not market.get('last_verified_at')
            or not -300 <= generated - epoch(market['last_verified_at']) <= FRESH
        ):
            return None

    rates = fx.get('rates')
    if not isinstance(rates, dict):
        return None
    required = {'USD', 'CNY', *(market.get('currency') for market in markets if market.get('offers'))}
    if any(not code or code not in rates for code in required):
        return None
    fx_signature = {
        'updated_at': fx['updated_at'],
        'rates': {code: str(rates[code]) for code in sorted(required)},
    }

    # If one storefront simultaneously exposes two known aliases for the same
    # stable identity, do not manufacture a merged minimum.  Price collection
    # may still publish the raw evidence, while minimum history records a gap
    # until the source becomes unambiguous.
    for market in markets:
        identities = [plan_ids.plan_identity(offer.get('label', '')) for offer in market.get('offers', [])]
        if len(identities) != len(set(identities)):
            return None

    plans = []
    for plan in ordered_plans(data):
        rows = []
        for market in markets:
            value = min_offer(market, plan)
            if value is None:
                if any(offer.get('label') == plan for offer in market.get('offers', [])):
                    return None
                continue
            local, cny = value
            rows.append({
                'code': market['code'],
                'name': market['name'],
                'currency': market['currency'],
                'local': local,
                'cny': cny,
            })
        if not rows:
            continue
        rows.sort(key=lambda row: row['code'])
        minimum = min(Decimal(row['cny']) for row in rows)
        winners = [copy.deepcopy(row) for row in rows if Decimal(row['cny']) == minimum]
        plans.append({
            'id': plan,
            'scope': [[row['code'], row['currency']] for row in rows],
            'prices': [[row['code'], row['currency'], row['local']] for row in rows],
            'winners': winners,
        })
    if not plans:
        return None
    return {
        'at': data['generated_at'],
        'revision': data['revision'],
        'fx': fx_signature,
        'plans': plans,
    }


def empty_history() -> dict:
    return {
        'schema': 1,
        'project_since': PROJECT_SINCE,
        'first_observed_at': None,
        'checked_at': None,
        'observations': 0,
        'excluded_versions': 0,
        'pending_gap': False,
        'gaps': [],
        'events': [],
        'checkpoint': None,
    }


def winner_ids(rows: list[dict]) -> list[str]:
    return [row['code'] for row in rows]


def projection(snapshot: dict) -> dict:
    return {
        'fx': snapshot['fx'],
        'plans': [{
            'id': plan['id'],
            'scope': plan['scope'],
            'prices': plan['prices'],
            'winners': [{key: value for key, value in row.items() if key != 'name'} for row in plan['winners']],
        } for plan in snapshot['plans']],
    }


def plan_fx_changed(previous: dict | None, current: dict, old_plan: dict | None, new_plan: dict | None) -> bool | None:
    """Compare only this plan's exact local-currency-to-CNY factors.

    Checkpoints retain their original global FX evidence for auditability.
    Missing legacy rates cannot establish a factor change; they are unknown.
    """
    if previous is None or old_plan is None or new_plan is None:
        return None
    currencies = {currency for plan in (old_plan, new_plan) for _, currency in plan['scope']}
    old_rates, new_rates = previous['fx']['rates'], current['fx']['rates']
    required = currencies | {'CNY'}
    if not required <= old_rates.keys() or not required <= new_rates.keys():
        return None
    # Fraction(Decimal(...)) preserves exact decimal ratios, so a common
    # rescaling of CNY and a local currency does not look like an FX change.
    before = {code: Fraction(Decimal(old_rates[code])) for code in required}
    after = {code: Fraction(Decimal(new_rates[code])) for code in required}
    return any(before['CNY'] / before[code] != after['CNY'] / after[code] for code in currencies)


def cause_for(evidence: dict) -> str:
    if evidence['gap']:
        return 'unknown'
    if evidence['scope_changed']:
        return 'scope'
    if not evidence['prices_changed']:
        return 'fx' if evidence['fx_changed'] is True else 'unknown'
    if evidence['fx_changed'] is False:
        return 'storefront'
    return 'mixed' if evidence['fx_changed'] is True else 'unknown'


def _valid_winners(rows) -> bool:
    if not isinstance(rows, list) or len(rows) > 250:
        return False
    previous = ''
    for row in rows:
        if not isinstance(row, dict) or set(row) != {'code', 'name', 'currency', 'local', 'cny'}:
            return False
        if not CODE.fullmatch(row.get('code', '')) or row['code'] <= previous:
            return False
        if not isinstance(row.get('name'), str) or not row['name'] or len(row['name']) > 80:
            return False
        if not CURRENCY.fullmatch(row.get('currency', '')) or not AMOUNT.fullmatch(row.get('local', '')) or not CNY.fullmatch(row.get('cny', '')):
            return False
        previous = row['code']
    return True


def comparison_for(event: dict, data: dict, source_commit=None) -> dict:
    """Use only the reliable observation that actually produced this event."""
    snapshot = build_snapshot(data)
    if snapshot is None or data['generated_at'] != event['at'] or data['revision'] != event['source_revision']:
        raise ValueError('comparison requires the exact reliable event snapshot')
    plan = next((p for p in snapshot['plans'] if p['id'] == plan_ids.plan_identity(event['plan'])), None)
    if canonical(plan['winners'] if plan else []) != canonical(event['to']):
        raise ValueError('comparison winners do not match the event snapshot')
    markets = {market['code']: market for market in data['markets']}
    before, missing = [], []
    for old in event['from']:
        market = markets.get(old['code'])
        value = min_offer(market, plan_ids.plan_identity(event['plan'])) if market else None
        if value is None:
            missing.append({'code': old['code'], 'name': old['name']})
        else:
            local, cny = value
            before.append({'code': old['code'], 'name': market['name'],
                           'currency': market['currency'], 'local': local, 'cny': cny})
    after = copy.deepcopy(event['to'])
    currencies = {'USD', 'CNY', *(row['currency'] for row in before + after)}
    comparison = {
        'at': event['at'], 'source_revision': event['source_revision'], 'source_commit': source_commit,
        'fx': {'updated_at': data['fx']['updated_at'],
               'rates': {code: data['fx']['rates'][code] for code in sorted(currencies)}},
        'from': before, 'to': after, 'missing': missing,
    }
    validate_comparison(event, comparison)
    return comparison


def validate_comparison(event: dict, comparison: dict) -> None:
    keys = {'at', 'source_revision', 'source_commit', 'fx', 'from', 'to', 'missing'}
    if not isinstance(comparison, dict) or set(comparison) != keys:
        raise ValueError('invalid same-observation comparison')
    if comparison['at'] != event['at'] or comparison['source_revision'] != event['source_revision']:
        raise ValueError('comparison does not reference its event snapshot')
    commit = comparison['source_commit']
    if commit is not None and (not isinstance(commit, str) or not re.fullmatch(r'[a-f0-9]{40}', commit)):
        raise ValueError('invalid comparison source commit')
    if not _valid_winners(comparison['from']) or not _valid_winners(comparison['to']):
        raise ValueError('invalid comparison prices')
    if comparison['to'] and any(row['cny'] != comparison['to'][0]['cny'] for row in comparison['to']):
        raise ValueError('comparison winners are not tied at the minimum')
    if canonical(comparison['to']) != canonical(event['to']):
        raise ValueError('comparison changes event winners')
    missing = comparison['missing']
    if not isinstance(missing, list) or len(missing) > 250:
        raise ValueError('invalid missing comparison prices')
    old_names = {row['code']: row['name'] for row in event['from']}
    if any(not isinstance(row, dict) or set(row) != {'code', 'name'}
           or row.get('code') not in old_names or row.get('name') != old_names[row['code']] for row in missing):
        raise ValueError('invalid missing comparison market')
    present_ids, missing_ids = winner_ids(comparison['from']), winner_ids(missing)
    if missing_ids != sorted(set(missing_ids)) or set(present_ids) & set(missing_ids) or sorted(present_ids + missing_ids) != winner_ids(event['from']):
        raise ValueError('comparison does not cover previous winners')
    fx = comparison['fx']
    if not isinstance(fx, dict) or set(fx) != {'updated_at', 'rates'}:
        raise ValueError('invalid comparison FX')
    if not -300 <= epoch(event['at']) - epoch(fx['updated_at']) <= FRESH:
        raise ValueError('comparison FX is not fresh at its observation')
    rates = fx['rates']
    rows = comparison['from'] + comparison['to']
    required = {'USD', 'CNY', *(row['currency'] for row in rows)}
    if not isinstance(rates, dict) or set(rates) != required:
        raise ValueError('comparison FX currencies do not match its prices')
    if any(not isinstance(rate, str) or len(rate) > 40 or not re.fullmatch(r'[0-9]+(?:\.[0-9]{1,12})?', rate)
           or Decimal(rate) <= 0 for rate in rates.values()) or Decimal(rates['USD']) != 1:
        raise ValueError('invalid comparison FX rates')
    for row in rows:
        cny = Decimal(row['local']) / Decimal(rates[row['currency']]) * Decimal(rates['CNY'])
        if format(cny.quantize(Decimal('.01'), rounding=ROUND_HALF_UP), '.2f') != row['cny']:
            raise ValueError('comparison price does not use its stored FX')


def enrich_history(history: dict, observations: list[tuple[str, dict]]) -> tuple[dict, dict]:
    """Add evidence without changing historical winners, dates, causes or gaps."""
    result = copy.deepcopy(validate_history(history))
    exact, rejected = {}, {}
    for commit, data in observations:
        if not isinstance(commit, str) or not re.fullmatch(r'[a-f0-9]{40}', commit):
            raise ValueError('invalid historical evidence commit')
        if build_snapshot(data) is not None:
            exact.setdefault((data['generated_at'], data['revision']), []).append((commit, data))
        else:
            rejected.setdefault((data['generated_at'], data['revision']), []).append(commit)
    records = []
    for event in result['events']:
        comparison = event.get('comparison')
        reason = None
        if comparison is None:
            candidates = exact.get((event['at'], event['source_revision']), [])
            evidence = [(commit, comparison_for(event, data, commit)) for commit, data in candidates]
            signatures = {canonical({k: v for k, v in item.items() if k != 'source_commit'}) for _, item in evidence}
            if len(signatures) == 1:
                comparison = evidence[0][1]
                event['comparison'] = comparison
            else:
                if evidence:
                    reason = 'conflicting_exact_snapshots'
                else:
                    reason = 'exact_snapshot_unreliable' if rejected.get((event['at'], event['source_revision'])) else 'exact_reliable_snapshot_missing'
        records.append({
            'plan': event['plan'], 'at': event['at'], 'source_revision': event['source_revision'],
            'source_commit': comparison['source_commit'] if comparison else None,
            'candidate_commits': rejected.get((event['at'], event['source_revision']), []),
            'status': ('partial' if comparison['missing'] else 'complete') if comparison else 'missing',
            'reason': 'market_or_plan_absent_at_event' if comparison and comparison['missing'] else reason,
            'missing': comparison['missing'] if comparison else copy.deepcopy(event['from']),
        })
    validate_history(result)
    report = {'total_events': len(records),
              'complete': sum(row['status'] == 'complete' for row in records),
              'partial': sum(row['status'] == 'partial' for row in records),
              'missing': sum(row['status'] == 'missing' for row in records), 'events': records}
    return result, report


def enrich_history_from_git(history: dict, ref='HEAD', project_dir=ROOT):
    repo = project_dir.parents[1]
    if not re.fullmatch(r'[A-Za-z0-9_./-]+', ref) or ref.startswith('-'):
        raise ValueError('invalid Git ref')
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo, text=True, encoding='utf-8', stderr=subprocess.DEVNULL)
    if git('rev-parse', '--is-shallow-repository').strip() != 'false':
        raise ValueError('comparison enrichment requires full Git history')
    wanted = {(event['at'], event['source_revision']) for event in history['events'] if 'comparison' not in event}
    observations, unreadable = [], []
    for sha in git('log', '--first-parent', '--reverse', '--format=%H', ref, '--', PRICE_PATH).splitlines():
        if not git('ls-tree', '--name-only', sha, '--', PRICE_PATH).strip():
            continue
        try:
            data = json.loads(git('show', f'{sha}:{PRICE_PATH}'))
            if (data['generated_at'], data['revision']) in wanted:
                observations.append((sha, data))
        except (ValueError, KeyError, TypeError, subprocess.CalledProcessError):
            unreadable.append(sha)
    result, report = enrich_history(history, observations)
    report['unreadable_commits'] = unreadable
    return result, report


def validate_history(value: dict) -> dict:
    top = {'schema','project_since','first_observed_at','checked_at','observations','excluded_versions','pending_gap','gaps','events','checkpoint'}
    if not isinstance(value, dict) or set(value) != top or value.get('schema') != 1 or value.get('project_since') != PROJECT_SINCE:
        raise ValueError('invalid minimum history')
    for key in ('first_observed_at','checked_at'):
        if value[key] is not None:
            epoch(value[key])
    if not isinstance(value['observations'], int) or value['observations'] < 0 or not isinstance(value['excluded_versions'], int) or value['excluded_versions'] < 0:
        raise ValueError('invalid minimum history counts')
    if not isinstance(value['pending_gap'], bool) or not isinstance(value['gaps'], list) or not isinstance(value['events'], list):
        raise ValueError('invalid minimum history collections')
    if len(value['gaps']) > 20000 or len(value['events']) > 20000:
        raise ValueError('minimum history too large')

    checked = epoch(value['checked_at']) if value['checked_at'] is not None else None
    first = epoch(value['first_observed_at']) if value['first_observed_at'] is not None else None
    if first is not None and (checked is None or first > checked):
        raise ValueError('minimum history first observation exceeds checked time')

    previous_gap = float('-inf')
    for gap in value['gaps']:
        if not isinstance(gap, dict) or set(gap) != {'from','to'}:
            raise ValueError('invalid minimum history gap')
        start, end = epoch(gap['from']), epoch(gap['to'])
        if start >= end or start < previous_gap or checked is None or end > checked:
            raise ValueError('invalid minimum history gap chronology')
        previous_gap = end

    latest = {}
    last_at = float('-inf')
    seen_event_keys = set()
    for event in value['events']:
        keys = {'plan','at','previous_at','kind','cause','from','to','evidence','source_revision'}
        if not isinstance(event, dict) or set(event) not in (keys, keys | {'comparison'}) or not PLAN.fullmatch(event.get('plan','')):
            raise ValueError('invalid minimum history event')
        at = epoch(event['at'])
        if checked is None or at > checked or at < last_at or (event['at'], event['plan']) in seen_event_keys:
            raise ValueError('invalid minimum history event chronology')
        seen_event_keys.add((event['at'], event['plan']))
        if event['previous_at'] is not None and epoch(event['previous_at']) >= at:
            raise ValueError('invalid minimum history previous timestamp')
        if event['kind'] not in ('initial','change') or event['cause'] not in CAUSES or not SHA.fullmatch(event.get('source_revision','')):
            raise ValueError('invalid minimum history event metadata')
        if not _valid_winners(event['from']) or not _valid_winners(event['to']):
            raise ValueError('invalid minimum history winners')
        evidence = event['evidence']
        if not isinstance(evidence, dict) or set(evidence) != {'prices_changed','scope_changed','fx_changed','gap'}:
            raise ValueError('invalid minimum history evidence')
        if any(not isinstance(evidence[k], bool) for k in ('prices_changed','scope_changed','gap')) or evidence['fx_changed'] not in (True, False, None):
            raise ValueError('invalid minimum history evidence values')
        if 'comparison' in event:
            validate_comparison(event, event['comparison'])
        previous = latest.get(event['plan'])
        if event['kind'] == 'initial':
            if previous is not None or event['from'] or not event['to'] or event['cause'] != 'initial' or event['previous_at'] is not None:
                raise ValueError('invalid minimum history initial event')
        else:
            if previous is None or event['previous_at'] is None or winner_ids(previous['to']) != winner_ids(event['from']) or winner_ids(event['from']) == winner_ids(event['to']):
                raise ValueError('invalid minimum history event chain')
            if epoch(event['previous_at']) < epoch(previous['at']):
                raise ValueError('minimum history previous observation predates its event chain')
            if event['cause'] != cause_for(evidence):
                raise ValueError('invalid minimum history cause')
        latest[event['plan']] = event
        last_at = at

    checkpoint = value['checkpoint']
    if checkpoint is not None:
        if not isinstance(checkpoint, dict) or set(checkpoint) != {'at','revision','fx','plans'}:
            raise ValueError('invalid minimum history checkpoint')
        checkpoint_at = epoch(checkpoint['at'])
        if checked is None or checkpoint_at > checked or first is None or first > checkpoint_at:
            raise ValueError('minimum history checkpoint exceeds observation bounds')
        if last_at > checkpoint_at or previous_gap > checkpoint_at:
            raise ValueError('minimum history event or completed gap exceeds checkpoint')
        if not SHA.fullmatch(checkpoint.get('revision','')) or not isinstance(checkpoint['fx'], dict) or set(checkpoint['fx']) != {'updated_at','rates'}:
            raise ValueError('invalid minimum history checkpoint metadata')
        if epoch(checkpoint['fx']['updated_at']) > checkpoint_at + 300:
            raise ValueError('minimum history checkpoint FX timestamp is in the future')
        rates = checkpoint['fx']['rates']
        if not isinstance(rates, dict) or not rates or any(not CURRENCY.fullmatch(k) or not isinstance(v,str) or Decimal(v) <= 0 for k,v in rates.items()):
            raise ValueError('invalid minimum history FX checkpoint')
        ids = set()
        for plan in checkpoint['plans']:
            if not isinstance(plan, dict) or set(plan) != {'id','scope','prices','winners'} or not PLAN.fullmatch(plan.get('id','')) or plan['id'] in ids:
                raise ValueError('invalid minimum history plan checkpoint')
            ids.add(plan['id'])
            if not isinstance(plan['scope'], list) or not isinstance(plan['prices'], list) or not _valid_winners(plan['winners']) or not plan['winners']:
                raise ValueError('invalid minimum history plan projection')
            if len(plan['scope']) != len(plan['prices']) or len(plan['scope']) > 250:
                raise ValueError('invalid minimum history plan scope')
            if any(not isinstance(row,list) or len(row)!=2 or not CODE.fullmatch(row[0]) or not CURRENCY.fullmatch(row[1]) for row in plan['scope']):
                raise ValueError('invalid minimum history scope row')
            if any(not isinstance(row,list) or len(row)!=3 or not CODE.fullmatch(row[0]) or not CURRENCY.fullmatch(row[1]) or not AMOUNT.fullmatch(row[2]) for row in plan['prices']):
                raise ValueError('invalid minimum history price row')
            if plan['scope'] != sorted(plan['scope']) or plan['prices'] != sorted(plan['prices']):
                raise ValueError('unordered minimum history checkpoint')
            if winner_ids(latest.get(plan['id'], {'to': []})['to']) != winner_ids(plan['winners']):
                raise ValueError('minimum history checkpoint does not match event chain')
    if checkpoint is None and (value['events'] or value['gaps']):
        raise ValueError('minimum history events require a checkpoint')
    if (value['observations'] == 0) != (checkpoint is None):
        raise ValueError('invalid minimum history observation state')
    if (checkpoint is None) != (value['first_observed_at'] is None):
        raise ValueError('invalid minimum history first observation')
    if value['events'] and value['events'][0]['at'] != value['first_observed_at']:
        raise ValueError('invalid minimum history first event')
    if checkpoint is not None and not value['pending_gap'] and value['checked_at'] != checkpoint['at']:
        raise ValueError('minimum history checkpoint is not current')
    return value


def skips_beijing_day(previous_at: str, current_at: str) -> bool:
    """A missing calendar observation is evidence loss, not an observed change."""
    previous_day = datetime.fromtimestamp(epoch(previous_at), BEIJING).date()
    current_day = datetime.fromtimestamp(epoch(current_at), BEIJING).date()
    return (current_day - previous_day).days > 1


def advance_history(history: dict | None, data: dict) -> dict:
    result = copy.deepcopy(history) if history is not None else empty_history()
    validate_history(result)
    generated = data['generated_at']
    if result['checked_at'] is not None and epoch(generated) < epoch(result['checked_at']):
        raise ValueError('minimum history cannot roll back')
    current = build_snapshot(data)
    if current is None:
        if result['checked_at'] != generated:
            result['excluded_versions'] += 1
        result['checked_at'] = generated
        result['pending_gap'] = True
        return validate_history(result)

    last = result['checkpoint']
    if last is not None and last['at'] == current['at']:
        if canonical(projection(last)) != canonical(projection(current)):
            raise ValueError('conflicting minimum snapshots at the same timestamp')
        result['checkpoint'] = current
        result['checked_at'] = current['at']
        return validate_history(result)

    has_gap = result['pending_gap'] or (last is not None and skips_beijing_day(last['at'], current['at']))
    if last is not None and has_gap:
        result['gaps'].append({'from': last['at'], 'to': current['at']})
    before = {plan['id']: plan for plan in (last['plans'] if last else [])}
    after = {plan['id']: plan for plan in current['plans']}
    seen = {event['plan'] for event in result['events']}

    for plan_id in sorted(set(before) | set(after), key=lambda value: (PLAN_ORDER.index(value) if value in PLAN_ORDER else len(PLAN_ORDER), value)):
        old_plan, new_plan = before.get(plan_id), after.get(plan_id)
        old_winners = old_plan['winners'] if old_plan else []
        new_winners = new_plan['winners'] if new_plan else []
        if winner_ids(old_winners) == winner_ids(new_winners):
            continue
        initial = plan_id not in seen
        evidence = {
            'prices_changed': bool(old_plan and new_plan and canonical(old_plan['prices']) != canonical(new_plan['prices'])),
            'scope_changed': old_plan is None or new_plan is None or canonical(old_plan['scope']) != canonical(new_plan['scope']),
            'fx_changed': plan_fx_changed(last, current, old_plan, new_plan),
            'gap': has_gap,
        }
        event = {
            'plan': plan_id,
            'at': current['at'],
            'previous_at': None if initial else last['at'],
            'kind': 'initial' if initial else 'change',
            'cause': 'initial' if initial else cause_for(evidence),
            'from': copy.deepcopy(old_winners),
            'to': copy.deepcopy(new_winners),
            'evidence': evidence,
            'source_revision': current['revision'],
        }
        event['comparison'] = comparison_for(event, data)
        result['events'].append(event)
    result['first_observed_at'] = result['first_observed_at'] or current['at']
    result['checked_at'] = current['at']
    result['checkpoint'] = current
    result['observations'] += 1
    result['pending_gap'] = False
    return validate_history(result)


def assert_matches(history: dict, data: dict) -> bool:
    validate_history(history)
    if history['checked_at'] != data['generated_at']:
        raise ValueError('minimum history does not match current prices')
    snapshot = build_snapshot(data)
    if snapshot is None:
        if not history['pending_gap']:
            raise ValueError('unreliable candidate must leave minimum history pending')
    elif history['pending_gap'] or canonical(history['checkpoint']) != canonical(snapshot):
        raise ValueError('minimum history checkpoint does not match current prices')
    return True


def backfill_history(ref='HEAD', project_dir=ROOT):
    repo = project_dir.parents[1]
    if not re.fullmatch(r'[A-Za-z0-9_./-]+', ref) or ref.startswith('-'):
        raise ValueError('invalid Git ref')
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo, text=True, encoding='utf-8', stderr=subprocess.DEVNULL)
    if git('rev-parse','--is-shallow-repository').strip() != 'false':
        raise ValueError('backfill requires full Git history')
    shas = [line for line in git('log','--first-parent','--reverse','--format=%H',ref,'--',PRICE_PATH).splitlines() if line]
    groups, excluded = {}, 0
    gaps_before, gaps_after = set(), set()
    deletion_pending = False
    for sha in shas:
        try:
            # A proven deletion is an auditable missing-publication interval,
            # unlike a missing object/read failure. Do not guess its timestamp.
            entry = git('ls-tree', '--name-only', sha, '--', PRICE_PATH).strip()
            if not entry:
                excluded += 1
                deletion_pending = True
                continue
            data = json.loads(git('show', f'{sha}:{PRICE_PATH}'))
            snapshot = build_snapshot(data)
        except Exception as exc:
            # An unreadable version has no trustworthy observation time or
            # semantics. Skipping it would falsely join two audited snapshots
            # across an unmarked gap and invent a confident change cause.
            raise ValueError('unreadable or invalid Git price snapshot: ' + sha) from exc
        at = data['generated_at']
        if deletion_pending:
            # Restoring identical bytes is not a later price observation. Keep
            # its gap open after this group until a genuinely later snapshot.
            (gaps_after if at in groups else gaps_before).add(at)
            deletion_pending = False
        groups.setdefault(at, []).append((data, snapshot))
    history = empty_history()
    for at in sorted(groups, key=epoch):
        if at in gaps_before:
            history['pending_gap'] = True
        candidates = groups[at]
        reliable = [(data,snapshot) for data,snapshot in candidates if snapshot is not None]
        unreliable_count = len(candidates) - len(reliable)
        if not reliable:
            # advance_history records one excluded observation while preserving
            # the checked-at/gap state; count only the remaining versions here.
            excluded += max(0, unreliable_count - 1)
            history = advance_history(history, candidates[-1][0])
        else:
            excluded += unreliable_count
            signatures = {canonical(projection(snapshot)) for _,snapshot in reliable}
            if len(signatures) != 1:
                excluded += len(reliable)
                history['pending_gap'] = True
            else:
                history = advance_history(history, reliable[-1][0])
        if at in gaps_after:
            history['pending_gap'] = True
    history['excluded_versions'] += excluded
    if deletion_pending:
        history['pending_gap'] = True
    current = json.loads((project_dir/'data/prices.json').read_text(encoding='utf-8'))
    history = advance_history(history, current)
    assert_matches(history, current)
    return history, len(shas)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--backfill', action='store_true')
    parser.add_argument('--ref', default='HEAD')
    parser.add_argument('--output', type=Path, default=ROOT/'data/minimum-history.json')
    args = parser.parse_args()
    if not args.backfill:
        parser.error('--backfill is required')
    history, versions = backfill_history(args.ref)
    args.output.write_text(json.dumps(history, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'versions': versions, 'observations': history['observations'], 'excluded_versions': history['excluded_versions'], 'events': len(history['events'])}, ensure_ascii=False))


if __name__ == '__main__':
    main()
